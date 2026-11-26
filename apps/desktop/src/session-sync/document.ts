import { isRunTerminalEvent, RUNTIME_RUN, type HistoryResponse } from "@arden-hq/protocol/chat";
import type { FramedChatProjectionEvent } from "@arden-hq/protocol";
import { isForegroundRunStatus } from "@arden-hq/protocol/runs";
import { nextReadingRunId } from "@/lib/readingMessage";
import {
  SESSION_PROJECTION_RESULT_KIND,
  SESSION_RUN_STATE_KIND,
  type SessionDocument,
  type SessionProjectionResult,
  type SessionRunTransition,
  type SessionStreamEvent
} from "@/session-sync/stateMachineTypes";
import {
  appendTranscriptEvent,
  applyModelResponseReset,
  encodedBytes,
  hasToolEvent,
  upsertSemanticEvent,
  withAnswerRetry
} from "@/session-sync/documentMutation";
import {
  type SessionDocumentContent,
  type SessionDocumentLimits,
  type SessionDocumentSelection
} from "@/session-sync/documentTypes";
import { SERVER_EVENT_TYPE } from "@/lib/protocolValues/events";
import { ANSWER_RETRY_STATE } from "@/session-sync/answerRetry";

const defaultLimits = {
  maxTransientBytes: 4 * 1_024 * 1_024,
  maxTransientEntries: 1_024
} satisfies SessionDocumentLimits;

function validSequence(sequence: number): boolean {
  return Number.isSafeInteger(sequence) && sequence >= 0;
}

function validStreamSequence(sequence: number | undefined): sequence is number {
  return sequence !== undefined && Number.isSafeInteger(sequence) && sequence > 0;
}

export function createSessionStreamEvent({
  sessionId,
  event
}: {
  sessionId: string;
  event: FramedChatProjectionEvent;
}): SessionStreamEvent<FramedChatProjectionEvent> {
  if (event.session_id !== sessionId) {
    throw new Error(
      `Session event ${event.type} belongs to ${String(event.session_id)}, expected ${sessionId}`
    );
  }
  if (!validStreamSequence(event.seq)) {
    throw new Error(`Session event ${event.type} has invalid sequence ${String(event.seq)}`);
  }
  return { sequence: event.seq, payload: event, run: sessionRunTransition(event) };
}

function sessionRunTransition(event: FramedChatProjectionEvent): SessionRunTransition {
  if (event.type === SERVER_EVENT_TYPE.RUN_STARTED)
    return { kind: "started", runId: event.run_id, turnId: event.turn_id };
  if (isRunTerminalEvent(event))
    return { kind: "terminal", runId: event.run_id, turnId: event.turn_id };
  return { kind: "unchanged" };
}

export function selectSessionDocument(
  document: SessionDocument<SessionDocumentContent>
): SessionDocumentSelection {
  return {
    sessionId: document.content.sessionId,
    history: document.content.history,
    messages: document.content.history.messages,
    events: document.content.events,
    discardedMessageIds: document.content.discardedMessageIds,
    discardedToolCallIds: document.content.discardedToolCallIds,
    answerRetry: document.content.answerRetry,
    run: document.run,
    throughSequence: document.content.throughSequence
  };
}

export function selectReadingMessage(selection: SessionDocumentSelection): boolean {
  if (selection.run.kind !== SESSION_RUN_STATE_KIND.running) return false;
  const runId = selection.run.runId;
  return selection.events.some(
    (event) => event.type === SERVER_EVENT_TYPE.inputTaken && event.run_id === runId
  );
}

export function createSessionDocument({
  history,
  activeEvents,
  limits = {}
}: {
  history: HistoryResponse;
  activeEvents: ReadonlyArray<FramedChatProjectionEvent>;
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
      activeTurnId:
        history.runtime.active_run.kind === RUNTIME_RUN.active
          ? history.runtime.active_run.run.turn_id
          : null,
      history,
      events: [],
      discardedMessageIds: [],
      discardedToolCallIds: [],
      answerRetry: undefined,
      throughSequence: checkpoint,
      transientBytes: 0,
      limits: normalizedLimits
    },
    run:
      history.runtime.active_run.kind === RUNTIME_RUN.active &&
      isForegroundRunStatus(history.runtime.active_run.run.status)
        ? {
            kind: "running",
            runId: history.runtime.active_run.run.run_id,
            turnId: history.runtime.active_run.run.turn_id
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
  event: FramedChatProjectionEvent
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

  content = evictSupersededInputTaken(content, event);

  switch (event.type) {
    case SERVER_EVENT_TYPE.TEXT_MESSAGE_START:
    case SERVER_EVENT_TYPE.TEXT_MESSAGE_CONTENT:
    case SERVER_EVENT_TYPE.TEXT_MESSAGE_END:
    case SERVER_EVENT_TYPE.TEXT_MESSAGE_PHASE:
      if (content.activeTurnId === null) return missingActiveTurn("text", event.message_id);
      return appendTranscriptEvent(content, event, { reviveMessageId: event.message_id });
    case SERVER_EVENT_TYPE.REASONING_MESSAGE_START:
    case SERVER_EVENT_TYPE.REASONING_MESSAGE_CONTENT:
    case SERVER_EVENT_TYPE.REASONING_MESSAGE_END:
      if (content.activeTurnId === null) return missingActiveTurn("reasoning", event.message_id);
      return appendTranscriptEvent(content, event, { reviveMessageId: event.message_id });
    case SERVER_EVENT_TYPE.TOOL_CALL_PROGRESS:
      if (content.activeTurnId === null && !hasToolEvent(content.events, event)) {
        return { kind: "applied", content: { ...content, throughSequence: event.seq } };
      }
      return appendTranscriptEvent(content, event, { reviveToolCallId: event.tool_call_id });
    case SERVER_EVENT_TYPE.TOOL_CALL_START:
    case SERVER_EVENT_TYPE.TOOL_CALL_ARGS:
    case SERVER_EVENT_TYPE.TOOL_CALL_OUTPUT_DELTA:
    case SERVER_EVENT_TYPE.TOOL_CALL_WAITING:
    case SERVER_EVENT_TYPE.TOOL_CALL_END:
    case SERVER_EVENT_TYPE.TOOL_CALL_RESULT:
      if (content.activeTurnId === null && !hasToolEvent(content.events, event)) {
        return missingActiveTurn("tool", event.tool_call_id);
      }
      return appendTranscriptEvent(content, event, { reviveToolCallId: event.tool_call_id });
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
      return { kind: "applied", content: { ...content, throughSequence: event.seq } };
    default: {
      const unhandled: never = event;
      return unhandled;
    }
  }
}

function evictSupersededInputTaken(
  content: SessionDocumentContent,
  event: FramedChatProjectionEvent
): SessionDocumentContent {
  let removedBytes = 0;
  const events = content.events.filter((candidate) => {
    if (
      candidate.type === SERVER_EVENT_TYPE.inputTaken &&
      nextReadingRunId({ current: candidate.run_id, currentRunId: candidate.run_id, event }) !==
        candidate.run_id
    ) {
      removedBytes += encodedBytes(candidate);
      return false;
    }
    return true;
  });
  return removedBytes === 0
    ? content
    : { ...content, events, transientBytes: content.transientBytes - removedBytes };
}

function missingActiveTurn(
  part: "text" | "reasoning" | "tool",
  id: string
): SessionProjectionResult<SessionDocumentContent> {
  return {
    kind: "failed",
    message: `Cannot project ${part} part ${id} without an active physical turn`
  };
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
