import { nextReadingRunId } from "@/lib/readingMessage";
import type { ChatProjectionEvent, ServerEvent } from "@arden-hq/protocol";
import type { HistoryMessage, HistoryResponse } from "@arden-hq/protocol/chat";
import type {
  SessionDocument,
  SessionProjectionResult,
  SessionRunState
} from "@/session-sync/stateMachine";
import { isForegroundRunStatus } from "@arden-hq/protocol/runs";
import { appendLiveToolOutput } from "@/domain/activity/toolOutput";
import { nextCodeModeTrace, type CodeModeTrace } from "@/stores/code-mode";
import {
  encodedBytes,
  livePartOverhead,
  measureLivePart,
  retainedBytesOf,
  stringBytes,
  tombstoneBytes
} from "@/session-sync/documentRetention";
import type { AnswerRetry } from "@/session-sync/answerRetry";
import {
  applyModelResponseReset,
  commitTransient,
  upsertSemanticEvent,
  withAnswerRetry
} from "@/session-sync/documentMutation";
import {
  createSessionStreamEvent,
  validSequence,
  validStreamSequence
} from "@/session-sync/documentStream";

export { selectSessionDocument } from "@/session-sync/documentSelectors";
export { createSessionStreamEvent } from "@/session-sync/documentStream";

type ToolResultEvent = Extract<ServerEvent, { readonly type: "TOOL_CALL_RESULT" }>;
type ToolStartEvent = Extract<ServerEvent, { readonly type: "TOOL_CALL_START" }>;
type ToolProgressEvent = Extract<ServerEvent, { readonly type: "TOOL_CALL_PROGRESS" }>;
type ToolExecution = "runtime" | "provider";
type TranscriptEvent = Extract<
  ChatProjectionEvent,
  {
    readonly type:
      | "TEXT_MESSAGE_START"
      | "TEXT_MESSAGE_CONTENT"
      | "TEXT_MESSAGE_END"
      | "TEXT_MESSAGE_PHASE"
      | "REASONING_MESSAGE_START"
      | "REASONING_MESSAGE_CONTENT"
      | "REASONING_MESSAGE_END"
      | `TOOL_CALL_${string}`
      | "model_response_reset"
      | "final_text_superseded";
  }
>;
type SessionControlEvent = Extract<
  ChatProjectionEvent,
  {
    readonly type: "transcript_changed" | "stream_retry";
  }
>;
export type SessionSemanticEvent = Exclude<
  ChatProjectionEvent,
  TranscriptEvent | SessionControlEvent
>;

interface LivePartBase {
  readonly key: string;
  readonly turnId: string;
  readonly firstSequence: number;
  readonly lastSequence: number;
  readonly retainedBytes: number;
}

interface SessionTextPart extends LivePartBase {
  readonly kind: "text";
  readonly messageId: string;
  readonly content: string;
  readonly firstVisibleSequence: number | undefined;
  readonly startedAt: number;
  readonly endedAt: number | undefined;
  readonly phase: "commentary" | "final_answer" | undefined;
  readonly status: "streaming" | "complete";
}

interface SessionReasoningPart extends LivePartBase {
  readonly kind: "reasoning";
  readonly messageId: string;
  readonly content: string;
  readonly firstVisibleSequence: number | undefined;
  readonly status: "streaming" | "complete";
}

interface SessionToolPart extends LivePartBase {
  readonly kind: "tool";
  readonly toolCallId: string;
  readonly execution: ToolExecution;
  readonly name: string | undefined;
  readonly displayName: string | undefined;
  readonly displayTitle: string | undefined;
  readonly semanticKind: string | undefined;
  readonly arguments: string;
  readonly liveOutput: string;
  readonly liveOutputTruncated: boolean;
  readonly progress: string | undefined;
  readonly startEvent: ToolStartEvent | undefined;
  readonly progressEvent: ToolProgressEvent | undefined;
  readonly codeModeTrace: CodeModeTrace | undefined;
  readonly result: ToolResultEvent | undefined;
  readonly status: "running" | "waiting" | "ended" | "result";
}

export type SessionLivePart = SessionTextPart | SessionReasoningPart | SessionToolPart;

export interface SessionDocumentLimits {
  readonly maxTransientBytes: number;
  readonly maxTransientEntries: number;
}

export interface SessionDocumentContent {
  readonly sessionId: string;
  readonly activeTurnId: string | null;
  readonly history: HistoryResponse;
  readonly liveParts: ReadonlyArray<SessionLivePart>;
  readonly semanticEvents: ReadonlyArray<SessionSemanticEvent>;
  readonly discardedMessageIds: ReadonlyArray<string>;
  readonly discardedToolCallIds: ReadonlyArray<string>;
  readonly answerRetry: AnswerRetry | undefined;
  readonly throughSequence: number;
  readonly transientBytes: number;
  readonly limits: SessionDocumentLimits;
}

export interface SessionDocumentSelection {
  readonly sessionId: string;
  readonly history: HistoryResponse;
  readonly messages: ReadonlyArray<HistoryMessage>;
  readonly liveParts: ReadonlyArray<SessionLivePart>;
  readonly discardedMessageIds: ReadonlyArray<string>;
  readonly discardedToolCallIds: ReadonlyArray<string>;
  readonly answerRetry: AnswerRetry | undefined;
  readonly semanticEvents: ReadonlyArray<SessionSemanticEvent>;
  readonly run: SessionRunState;
  readonly throughSequence: number;
}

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
    if (projected.kind === "failed") throw new Error(projected.message);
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
      candidate.type !== "input_taken" ||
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
    case "TEXT_MESSAGE_START":
      return upsertTextPart(
        content,
        { seq: event.seq, timestamp: event.timestamp },
        event.message_id,
        (part) => ({
          ...part,
          status: "streaming"
        })
      );
    case "TEXT_MESSAGE_CONTENT":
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
    case "TEXT_MESSAGE_END":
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
    case "TEXT_MESSAGE_PHASE":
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
    case "REASONING_MESSAGE_START":
      return upsertReasoningPart(content, event.seq, event.message_id, (part) => ({
        ...part,
        status: "streaming"
      }));
    case "REASONING_MESSAGE_CONTENT":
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
    case "REASONING_MESSAGE_END":
      return upsertReasoningPart(content, event.seq, event.message_id, (part) => ({
        ...part,
        content: event.content ?? part.content,
        firstVisibleSequence: event.content_start_seq ?? part.firstVisibleSequence,
        status: "complete"
      }));
    case "TOOL_CALL_START":
      return upsertToolPart(content, event.seq, event, (part) => ({
        ...part,
        name: event.tool_call_name,
        displayName: event.display_name,
        displayTitle: event.display_title,
        semanticKind: event.kind,
        startEvent: event,
        status: "running"
      }));
    case "TOOL_CALL_ARGS":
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
    case "TOOL_CALL_OUTPUT_DELTA": {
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
    case "TOOL_CALL_PROGRESS": {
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
    case "TOOL_CALL_WAITING":
    case "TOOL_CALL_END":
      return upsertToolPart(content, event.seq, event, (part) => ({
        ...part,
        status: event.type === "TOOL_CALL_END" ? "ended" : "waiting"
      }));
    case "TOOL_CALL_RESULT":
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
    case "model_response_reset":
      return applyModelResponseReset(content, event.seq, event.message_ids, event.tool_call_ids);
    case "final_text_superseded":
      return withAnswerRetry(
        event.state === "retrying"
          ? { kind: "applied", content: { ...content, throughSequence: event.seq } }
          : applyModelResponseReset(content, event.seq, event.message_ids, []),
        content.answerRetry,
        event
      );
    case "RUN_STARTED": {
      const projected = withAnswerRetry(
        upsertSemanticEvent(content, event.seq, event),
        content.answerRetry,
        event
      );
      return projected.kind === "failed"
        ? projected
        : {
            kind: "applied",
            content: { ...projected.content, activeTurnId: event.turn_id }
          };
    }
    case "RUN_FINISHED":
    case "run_cancelled":
    case "RUN_ERROR":
      return withAnswerRetry(
        upsertSemanticEvent(content, event.seq, event),
        content.answerRetry,
        event
      );
    case "approval_needed":
    case "connection_needed":
      return withAnswerRetry(
        upsertSemanticEvent(content, event.seq, event),
        content.answerRetry,
        event
      );
    case "session_updated":
    case "token_usage":
    case "thinking":
    case "run_activity":
    case "approval_resolved":
    case "connection_resolved":
    case "message_ingested":
    case "compaction_started":
    case "compaction_finished":
    case "focus_updated":
    case "focus_cleared":
    case "todo_updated":
      return upsertSemanticEvent(content, event.seq, event);
    case "input_taken":
      return nextReadingRunId({ current: undefined, currentRunId: event.run_id, event }) ===
        undefined
        ? { kind: "applied", content: { ...content, throughSequence: event.seq } }
        : upsertSemanticEvent(content, event.seq, event);
    case "stream_retry":
    case "transcript_changed":
    case "stream_reset":
    case "stream_keepalive":
    case "stream_snapshot":
    case "stream_live":
    case "stream_overflow":
    case "automation_progress":
    case "automation_finished":
    case "record_told":
    case "session_created":
    case "session_activity":
    case "chat_input_committed":
    case "session_blocking_work":
    case "navigation_requested":
    case "mcp_server_changed":
    case "entity_changed":
    case "task_visibility_changed":
    case "work_changed":
    case "question_changed":
    case "task_work_changed":
    case "task_proposal_changed":
    case "focus_choice_changed":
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

function missingActiveTurn(
  part: SessionLivePart["kind"],
  id: string
): SessionProjectionResult<SessionDocumentContent> {
  return {
    kind: "failed",
    message: `Cannot project ${part} part ${id} without an active physical turn`
  };
}

function upsertTextPart(
  content: SessionDocumentContent,
  event: { readonly seq: number; readonly timestamp: number | undefined },
  messageId: string,
  update: (part: SessionTextPart) => SessionTextPart,
  retainedByteDelta?: number | ((part: SessionTextPart) => number)
): SessionProjectionResult<SessionDocumentContent> {
  const turnId = content.activeTurnId;
  if (turnId === null) return missingActiveTurn("text", messageId);
  const sequence = event.seq;
  const key = `text:${messageId}`;
  return upsertPart(
    content,
    sequence,
    key,
    (existing) =>
      update(
        existing?.kind === "text"
          ? existing
          : {
              kind: "text",
              key,
              turnId,
              messageId,
              content: "",
              firstVisibleSequence: undefined,
              phase: undefined,
              startedAt: event.timestamp ?? 0,
              endedAt: undefined,
              status: "streaming",
              firstSequence: sequence,
              lastSequence: sequence,
              retainedBytes: livePartOverhead + stringBytes(key) + stringBytes(messageId)
            }
      ),
    { reviveMessageId: messageId },
    typeof retainedByteDelta === "function"
      ? (part) => (part.kind === "text" ? retainedByteDelta(part) : 0)
      : retainedByteDelta
  );
}

function upsertReasoningPart(
  content: SessionDocumentContent,
  sequence: number,
  messageId: string,
  update: (part: SessionReasoningPart) => SessionReasoningPart,
  retainedByteDelta?: number
): SessionProjectionResult<SessionDocumentContent> {
  const turnId = content.activeTurnId;
  if (turnId === null) return missingActiveTurn("reasoning", messageId);
  const key = `reasoning:${messageId}`;
  return upsertPart(
    content,
    sequence,
    key,
    (existing) =>
      update(
        existing?.kind === "reasoning"
          ? existing
          : {
              kind: "reasoning",
              key,
              turnId,
              messageId,
              content: "",
              firstVisibleSequence: undefined,
              status: "streaming",
              firstSequence: sequence,
              lastSequence: sequence,
              retainedBytes: livePartOverhead + stringBytes(key) + stringBytes(messageId)
            }
      ),
    { reviveMessageId: messageId },
    retainedByteDelta
  );
}

const toolPartKey = (event: Extract<ServerEvent, { readonly tool_call_id: string }>): string =>
  `tool:${event.execution ?? "runtime"}:${event.tool_call_id}`;

const hasToolPart = (
  content: SessionDocumentContent,
  event: Extract<ServerEvent, { readonly tool_call_id: string }>
): boolean => content.liveParts.some((part) => part.key === toolPartKey(event));

function upsertToolPart(
  content: SessionDocumentContent,
  sequence: number,
  event: Extract<ServerEvent, { readonly tool_call_id: string }>,
  update: (part: SessionToolPart) => SessionToolPart,
  retainedByteDelta?: number | ((part: SessionToolPart) => number)
): SessionProjectionResult<SessionDocumentContent> {
  const key = toolPartKey(event);
  const existing = content.liveParts.find((part) => part.key === key);
  const turnId = existing?.kind === "tool" ? existing.turnId : content.activeTurnId;
  if (turnId === null) return missingActiveTurn("tool", event.tool_call_id);
  const execution = event.execution ?? "runtime";
  return upsertPart(
    content,
    sequence,
    key,
    (existing) =>
      update(
        existing?.kind === "tool"
          ? existing
          : {
              kind: "tool",
              key,
              turnId,
              toolCallId: event.tool_call_id,
              execution,
              name: undefined,
              displayName: undefined,
              displayTitle: undefined,
              semanticKind: undefined,
              arguments: "",
              liveOutput: "",
              liveOutputTruncated: false,
              progress: undefined,
              startEvent: undefined,
              progressEvent: undefined,
              codeModeTrace: undefined,
              result: undefined,
              status: "running",
              firstSequence: sequence,
              lastSequence: sequence,
              retainedBytes:
                livePartOverhead +
                stringBytes(key) +
                stringBytes(event.tool_call_id) +
                stringBytes(execution)
            }
      ),
    { reviveToolCallId: event.tool_call_id },
    typeof retainedByteDelta === "function"
      ? (part) => (part.kind === "tool" ? retainedByteDelta(part) : 0)
      : retainedByteDelta
  );
}

function upsertPart(
  content: SessionDocumentContent,
  sequence: number,
  key: string,
  update: (part: SessionLivePart | undefined) => SessionLivePart,
  revive: { reviveMessageId?: string; reviveToolCallId?: string },
  retainedByteDelta?: number | ((part: SessionLivePart) => number)
): SessionProjectionResult<SessionDocumentContent> {
  const index = content.liveParts.findIndex((part) => part.key === key);
  const previous = content.liveParts[index];
  const updated = update(previous);
  const byteDelta =
    previous === undefined ? undefined : retainedBytesOf(previous, retainedByteDelta);
  const nextPart = {
    ...updated,
    ...(updated.kind === "tool"
      ? {}
      : {
          firstVisibleSequence:
            updated.firstVisibleSequence ??
            (updated.content.trim().length > 0 ? sequence : undefined)
        }),
    lastSequence: sequence,
    retainedBytes:
      byteDelta === undefined ? measureLivePart(updated) : updated.retainedBytes + byteDelta
  };
  const liveParts =
    index < 0
      ? [...content.liveParts, nextPart]
      : content.liveParts.map((part, candidate) => (candidate === index ? nextPart : part));
  const discardedMessageIds =
    revive.reviveMessageId === undefined
      ? content.discardedMessageIds
      : content.discardedMessageIds.filter((id) => id !== revive.reviveMessageId);
  const discardedToolCallIds =
    revive.reviveToolCallId === undefined
      ? content.discardedToolCallIds
      : content.discardedToolCallIds.filter((id) => id !== revive.reviveToolCallId);
  const revivedBytes =
    (content.discardedMessageIds.length - discardedMessageIds.length) *
      tombstoneBytes(revive.reviveMessageId ?? "") +
    (content.discardedToolCallIds.length - discardedToolCallIds.length) *
      tombstoneBytes(revive.reviveToolCallId ?? "");
  const transientBytes =
    content.transientBytes - (previous?.retainedBytes ?? 0) + nextPart.retainedBytes - revivedBytes;
  return commitTransient(
    content,
    sequence,
    liveParts,
    content.semanticEvents,
    discardedMessageIds,
    discardedToolCallIds,
    transientBytes
  );
}
