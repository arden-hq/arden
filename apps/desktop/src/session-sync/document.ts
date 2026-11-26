import { nextReadingRunId } from "@/lib/readingMessage";
import type { ServerEvent } from "@arden-hq/protocol";
import type { HistoryResponse } from "@arden-hq/protocol/chat";
import {
  type SessionDocument,
  type SessionProjectionResult,
  SESSION_PROJECTION_RESULT_KIND
} from "@/session-sync/stateMachineTypes";
import { isForegroundRunStatus } from "@arden-hq/protocol/runs";
import { appendLiveToolOutput } from "@/domain/activity/toolOutput";
import { nextCodeModeTrace } from "@/stores/code-mode";
import { encodedBytes, stringBytes } from "@/session-sync/documentRetention";
import {
  applyModelResponseReset,
  upsertSemanticEvent,
  withAnswerRetry
} from "@/session-sync/documentMutation";
import {
  createSessionStreamEvent,
  validSequence,
  validStreamSequence
} from "@/session-sync/documentStream";
import {
  type SessionDocumentContent,
  type SessionDocumentLimits
} from "@/session-sync/documentTypes";
import {
  hasToolPart,
  upsertReasoningPart,
  upsertTextPart,
  upsertToolPart
} from "@/session-sync/documentParts";
import { SERVER_EVENT_TYPE } from "@/lib/protocolValues/events";
import { ANSWER_RETRY_STATE } from "@/session-sync/answerRetry";

export { selectSessionDocument } from "@/session-sync/documentSelectors";
export { createSessionStreamEvent } from "@/session-sync/documentStream";

const defaultLimits = {
  maxTransientBytes: 4 * 1_024 * 1_024,
  maxTransientEntries: 1_024
} satisfies SessionDocumentLimits;

export function createSessionDocument({
  history,
  activeEvents,
  limits = {}
}: {
  history: HistoryResponse;
  activeEvents: ReadonlyArray<ServerEvent>;
  limits?: Partial<SessionDocumentLimits>;
}): SessionDocument<SessionDocumentContent> {
  const sessionId = history.runtime.session_id;
  if (sessionId === null) throw new Error("Session document history is missing its session ID");
  const normalizedLimits = normalizeLimits(limits);
  const checkpoint = history.runtime.checkpoint_seq;
  const latest = history.runtime.latest_event_seq;
  if (!validSequence(checkpoint) || !validSequence(latest) || checkpoint > latest) {
    throw new Error(`Session document has invalid history watermarks ${checkpoint}..${latest}`);
  }

  let document: SessionDocument<SessionDocumentContent> = {
    content: {
      sessionId,
      activeTurnId: history.runtime.active_run?.turn_id ?? null,
      history,
      liveParts: [],
      semanticEvents: [],
      discardedMessageIds: [],
      discardedToolCallIds: [],
      answerRetry: undefined,
      throughSequence: checkpoint,
      transientBytes: 0,
      limits: normalizedLimits
    },
    run:
      history.runtime.active_run !== null &&
      isForegroundRunStatus(history.runtime.active_run.status)
        ? {
            kind: "running",
            runId: history.runtime.active_run.run_id,
            turnId: history.runtime.active_run.turn_id
          }
        : { kind: "idle" }
  };

  for (const event of activeEvents) {
    if (event.replay !== true) {
      throw new Error(`Active Session event ${event.type} must be marked as replay`);
    }
    const streamEvent = createSessionStreamEvent({ sessionId, event });
    if (streamEvent.sequence > latest) {
      throw new Error(
        `Active Session event sequence ${streamEvent.sequence} exceeds snapshot ${latest}`
      );
    }
    const projected = applySessionDocumentEvent(document.content, event);
    if (projected.kind === SESSION_PROJECTION_RESULT_KIND.failed)
      throw new Error(projected.message);
    document = { ...document, content: projected.content };
  }

  return {
    ...document,
    content: { ...document.content, throughSequence: latest }
  };
}

export function applySessionDocumentEvent(
  content: SessionDocumentContent,
  event: ServerEvent
): SessionProjectionResult<SessionDocumentContent> {
  if (event.session_id !== content.sessionId) {
    return {
      kind: "failed",
      message: `Session event ${event.type} belongs to ${String(event.session_id)}, expected ${content.sessionId}`
    };
  }
  if (!validStreamSequence(event.seq)) {
    return {
      kind: "failed",
      message: `Session event ${event.type} has invalid sequence ${String(event.seq)}`
    };
  }
  if (event.seq <= content.throughSequence) return { kind: "applied", content };

  const semanticEvents = content.semanticEvents.filter(
    (candidate) =>
      candidate.type !== SERVER_EVENT_TYPE.inputTaken ||
      nextReadingRunId({ current: candidate.run_id, currentRunId: candidate.run_id, event }) ===
        candidate.run_id
  );
  if (semanticEvents.length !== content.semanticEvents.length) {
    const removedBytes = content.semanticEvents
      .filter((candidate) => !semanticEvents.includes(candidate))
      .reduce((bytes, candidate) => bytes + encodedBytes(candidate), 0);
    content = {
      ...content,
      semanticEvents,
      transientBytes: content.transientBytes - removedBytes
    };
  }

  switch (event.type) {
    case SERVER_EVENT_TYPE.TEXT_MESSAGE_START:
      return upsertTextPart(
        content,
        { seq: event.seq, timestamp: event.timestamp },
        event.message_id,
        (part) => ({
          ...part,
          status: "streaming"
        })
      );
    case SERVER_EVENT_TYPE.TEXT_MESSAGE_CONTENT:
      return upsertTextPart(
        content,
        { seq: event.seq, timestamp: event.timestamp },
        event.message_id,
        (part) => ({
          ...part,
          content: part.content + event.delta
        }),
        stringBytes(event.delta)
      );
    case SERVER_EVENT_TYPE.TEXT_MESSAGE_END:
      return upsertTextPart(
        content,
        { seq: event.seq, timestamp: event.timestamp },
        event.message_id,
        (part) => ({
          ...part,
          content: event.content ?? part.content,
          firstVisibleSequence: event.content_start_seq ?? part.firstVisibleSequence,
          status: "complete",
          endedAt: event.timestamp ?? 0
        })
      );
    case SERVER_EVENT_TYPE.TEXT_MESSAGE_PHASE:
      return upsertTextPart(
        content,
        { seq: event.seq, timestamp: event.timestamp },
        event.message_id,
        (part) => ({
          ...part,
          phase: event.phase
        }),
        (part) => stringBytes(event.phase) - stringBytes(part.phase ?? "")
      );
    case SERVER_EVENT_TYPE.REASONING_MESSAGE_START:
      return upsertReasoningPart(content, event.seq, event.message_id, (part) => ({
        ...part,
        status: "streaming"
      }));
    case SERVER_EVENT_TYPE.REASONING_MESSAGE_CONTENT:
      return upsertReasoningPart(
        content,
        event.seq,
        event.message_id,
        (part) => ({
          ...part,
          content: part.content + event.delta
        }),
        stringBytes(event.delta)
      );
    case SERVER_EVENT_TYPE.REASONING_MESSAGE_END:
      return upsertReasoningPart(content, event.seq, event.message_id, (part) => ({
        ...part,
        content: event.content ?? part.content,
        firstVisibleSequence: event.content_start_seq ?? part.firstVisibleSequence,
        status: "complete"
      }));
    case SERVER_EVENT_TYPE.TOOL_CALL_START:
      return upsertToolPart(content, event.seq, event, (part) => ({
        ...part,
        name: event.tool_call_name,
        displayName: event.display_name,
        displayTitle: event.display_title,
        semanticKind: event.kind,
        startEvent: event,
        status: "running"
      }));
    case SERVER_EVENT_TYPE.TOOL_CALL_ARGS:
      return upsertToolPart(
        content,
        event.seq,
        event,
        (part) => ({
          ...part,
          arguments: part.arguments + event.delta
        }),
        stringBytes(event.delta)
      );
    case SERVER_EVENT_TYPE.TOOL_CALL_OUTPUT_DELTA: {
      let appended: ReturnType<typeof appendLiveToolOutput> | undefined;
      return upsertToolPart(
        content,
        event.seq,
        event,
        (part) => {
          appended = appendLiveToolOutput(part.liveOutput, event.delta, event.stream);
          return {
            ...part,
            liveOutput: appended.output,
            liveOutputTruncated: part.liveOutputTruncated || appended.truncated
          };
        },
        (previous) => {
          if (appended === undefined) return 0;
          return appended.truncated
            ? stringBytes(appended.output) - stringBytes(previous.liveOutput)
            : stringBytes(appended.output.slice(previous.liveOutput.length));
        }
      );
    }
    case SERVER_EVENT_TYPE.TOOL_CALL_PROGRESS: {
      if (content.activeTurnId === null && !hasToolPart(content, event)) {
        return { kind: "applied", content: { ...content, throughSequence: event.seq } };
      }
      return upsertToolPart(
        content,
        event.seq,
        event,
        (part) => ({
          ...part,
          progress: event.message,
          progressEvent: event,
          codeModeTrace: nextCodeModeTrace(part.codeModeTrace, event.data)
        }),
        undefined
      );
    }
    case SERVER_EVENT_TYPE.TOOL_CALL_WAITING:
    case SERVER_EVENT_TYPE.TOOL_CALL_END:
      return upsertToolPart(content, event.seq, event, (part) => ({
        ...part,
        status: event.type === SERVER_EVENT_TYPE.TOOL_CALL_END ? "ended" : "waiting"
      }));
    case SERVER_EVENT_TYPE.TOOL_CALL_RESULT:
      return upsertToolPart(content, event.seq, event, (part) => ({
        ...part,
        name: event.name,
        displayName: event.display_name ?? part.displayName,
        semanticKind: event.kind ?? part.semanticKind,
        liveOutput: "",
        liveOutputTruncated: false,
        result: {
          ...event,
          ...(Array.isArray(part.result?.source_refs) || Array.isArray(event.source_refs)
            ? {
                source_refs: [
                  ...(Array.isArray(part.result?.source_refs) ? part.result.source_refs : []),
                  ...(Array.isArray(event.source_refs) ? event.source_refs : [])
                ]
              }
            : {})
        },
        status: "result"
      }));
    case SERVER_EVENT_TYPE.modelResponseReset:
      return applyModelResponseReset(content, event.seq, event.message_ids, event.tool_call_ids);
    case SERVER_EVENT_TYPE.finalTextSuperseded:
      return withAnswerRetry(
        event.state === ANSWER_RETRY_STATE.retrying
          ? { kind: "applied", content: { ...content, throughSequence: event.seq } }
          : applyModelResponseReset(content, event.seq, event.message_ids, []),
        content.answerRetry,
        event
      );
    case SERVER_EVENT_TYPE.RUN_STARTED: {
      const projected = withAnswerRetry(
        upsertSemanticEvent(content, event.seq, event),
        content.answerRetry,
        event
      );
      return projected.kind === SESSION_PROJECTION_RESULT_KIND.failed
        ? projected
        : {
            kind: "applied",
            content: { ...projected.content, activeTurnId: event.turn_id }
          };
    }
    case SERVER_EVENT_TYPE.RUN_FINISHED:
    case SERVER_EVENT_TYPE.runCancelled:
    case SERVER_EVENT_TYPE.RUN_ERROR:
      return withAnswerRetry(
        upsertSemanticEvent(content, event.seq, event),
        content.answerRetry,
        event
      );
    case SERVER_EVENT_TYPE.approvalNeeded:
    case SERVER_EVENT_TYPE.connectionNeeded:
      return withAnswerRetry(
        upsertSemanticEvent(content, event.seq, event),
        content.answerRetry,
        event
      );
    case SERVER_EVENT_TYPE.sessionUpdated:
    case SERVER_EVENT_TYPE.tokenUsage:
    case SERVER_EVENT_TYPE.thinking:
    case SERVER_EVENT_TYPE.runActivity:
    case SERVER_EVENT_TYPE.approvalResolved:
    case SERVER_EVENT_TYPE.connectionResolved:
    case SERVER_EVENT_TYPE.messageIngested:
    case SERVER_EVENT_TYPE.compactionStarted:
    case SERVER_EVENT_TYPE.compactionFinished:
    case SERVER_EVENT_TYPE.focusUpdated:
    case SERVER_EVENT_TYPE.focusCleared:
    case SERVER_EVENT_TYPE.todoUpdated:
      return upsertSemanticEvent(content, event.seq, event);
    case SERVER_EVENT_TYPE.inputTaken:
      return nextReadingRunId({ current: undefined, currentRunId: event.run_id, event }) ===
        undefined
        ? { kind: "applied", content: { ...content, throughSequence: event.seq } }
        : upsertSemanticEvent(content, event.seq, event);
    case SERVER_EVENT_TYPE.streamRetry:
    case SERVER_EVENT_TYPE.transcriptChanged:
    case SERVER_EVENT_TYPE.streamReset:
    case SERVER_EVENT_TYPE.streamKeepalive:
    case SERVER_EVENT_TYPE.streamSnapshot:
    case SERVER_EVENT_TYPE.streamLive:
    case SERVER_EVENT_TYPE.streamOverflow:
    case SERVER_EVENT_TYPE.automationProgress:
    case SERVER_EVENT_TYPE.automationFinished:
    case SERVER_EVENT_TYPE.recordTold:
    case SERVER_EVENT_TYPE.sessionCreated:
    case SERVER_EVENT_TYPE.sessionActivity:
    case SERVER_EVENT_TYPE.chatInputCommitted:
    case SERVER_EVENT_TYPE.sessionBlockingWork:
    case SERVER_EVENT_TYPE.navigationRequested:
    case SERVER_EVENT_TYPE.mcpServerChanged:
    case SERVER_EVENT_TYPE.entityChanged:
    case SERVER_EVENT_TYPE.taskVisibilityChanged:
    case SERVER_EVENT_TYPE.workChanged:
    case SERVER_EVENT_TYPE.questionChanged:
    case SERVER_EVENT_TYPE.taskWorkChanged:
    case SERVER_EVENT_TYPE.taskProposalChanged:
    case SERVER_EVENT_TYPE.focusChoiceChanged:
      return { kind: "applied", content: { ...content, throughSequence: event.seq } };
    default: {
      const unhandled: never = event;
      return unhandled;
    }
  }
}

function normalizeLimits(limits: Partial<SessionDocumentLimits>): SessionDocumentLimits {
  const normalized = { ...defaultLimits, ...limits };
  if (!Number.isSafeInteger(normalized.maxTransientBytes) || normalized.maxTransientBytes < 1) {
    throw new Error("maxTransientBytes must be a positive safe integer");
  }
  if (!Number.isSafeInteger(normalized.maxTransientEntries) || normalized.maxTransientEntries < 1) {
    throw new Error("maxTransientEntries must be a positive safe integer");
  }
  return normalized;
}
