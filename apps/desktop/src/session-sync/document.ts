import type { FramedChatProjectionEvent } from "@arden-hq/protocol";
import { isRunTerminalEvent, RUNTIME_RUN, type HistoryResponse } from "@arden-hq/protocol/chat";
import { isForegroundRunStatus } from "@arden-hq/protocol/runs";
import { nextReadingRunId } from "@/lib/readingMessage";
import {
  holdsLiveEvent,
  nextAnswerRetry,
  redrawsForRetry,
  type AnswerRetryEvent
} from "@/session-sync/answerRetry";
import type {
  SessionDocumentContent,
  SessionDocumentLimits,
  SessionDocumentSelection
} from "@/session-sync/documentTypes";
import type {
  SessionDocument,
  SessionProjectionResult,
  SessionRunTransition,
  SessionStreamEvent
} from "@/session-sync/stateMachineTypes";
import {
  applyLiveTranscriptEvent,
  liveTranscriptFromHistory,
  withoutDiscarded,
  type LiveTranscriptState
} from "@/stores/live-transcript";
import { UI_ROLE } from "@/stores/message-types";

const defaultLimits: SessionDocumentLimits = {
  maxTransientBytes: 4 * 1_024 * 1_024,
  maxTransientEntries: 1_024
};
const COMPACTION_CLEARED_TYPES: ReadonlySet<FramedChatProjectionEvent["type"]> = new Set([
  "TEXT_MESSAGE_START",
  "TEXT_MESSAGE_CONTENT",
  "TEXT_MESSAGE_END",
  "TEXT_MESSAGE_PHASE",
  "REASONING_MESSAGE_START",
  "REASONING_MESSAGE_CONTENT",
  "REASONING_MESSAGE_END",
  "TOOL_CALL_START"
]);
const SNAPSHOT_SEMANTIC_TYPES: ReadonlySet<FramedChatProjectionEvent["type"]> = new Set([
  "RUN_FINISHED",
  "run_cancelled",
  "RUN_ERROR",
  "thinking",
  "run_activity",
  "approval_needed",
  "approval_resolved",
  "connection_needed",
  "connection_resolved",
  "token_usage",
  "message_ingested",
  "todo_updated"
]);
const TEXT_PART_TYPES: ReadonlySet<FramedChatProjectionEvent["type"]> = new Set([
  "TEXT_MESSAGE_START",
  "TEXT_MESSAGE_CONTENT",
  "TEXT_MESSAGE_END",
  "TEXT_MESSAGE_PHASE"
]);
const REASONING_PART_TYPES: ReadonlySet<FramedChatProjectionEvent["type"]> = new Set([
  "REASONING_MESSAGE_START",
  "REASONING_MESSAGE_CONTENT",
  "REASONING_MESSAGE_END"
]);
const TOOL_EVENT_TYPES: ReadonlySet<FramedChatProjectionEvent["type"]> = new Set([
  "TOOL_CALL_PROGRESS",
  "TOOL_CALL_START",
  "TOOL_CALL_ARGS",
  "TOOL_CALL_OUTPUT_DELTA",
  "TOOL_CALL_WAITING",
  "TOOL_CALL_END",
  "TOOL_CALL_RESULT"
]);
const isAnswerRetryEvent = (event: FramedChatProjectionEvent): event is AnswerRetryEvent =>
  event.type === "final_text_superseded" ||
  event.type === "RUN_STARTED" ||
  event.type === "RUN_FINISHED" ||
  event.type === "run_cancelled" ||
  event.type === "RUN_ERROR" ||
  event.type === "approval_needed" ||
  event.type === "connection_needed";

const validSequence = (seq: number) => Number.isSafeInteger(seq) && seq >= 0;
const validStreamSequence = (seq: number | undefined): seq is number =>
  seq !== undefined && Number.isSafeInteger(seq) && seq > 0;

function sessionRunTransition(event: FramedChatProjectionEvent): SessionRunTransition {
  if (event.type === "RUN_STARTED")
    return { kind: "started", runId: event.run_id, turnId: event.turn_id };
  return isRunTerminalEvent(event)
    ? { kind: "terminal", runId: event.run_id, turnId: event.turn_id }
    : { kind: "unchanged" };
}

export function createSessionStreamEvent({
  sessionId,
  event
}: {
  sessionId: string;
  event: FramedChatProjectionEvent;
}): SessionStreamEvent<FramedChatProjectionEvent> {
  if (event.session_id !== sessionId)
    throw new Error(
      `Session event ${event.type} belongs to ${String(event.session_id)}, expected ${sessionId}`
    );
  if (!validStreamSequence(event.seq))
    throw new Error(`Session event ${event.type} has invalid sequence ${String(event.seq)}`);
  return { sequence: event.seq, payload: event, run: sessionRunTransition(event) };
}

export function selectSessionDocument(
  document: SessionDocument<SessionDocumentContent>
): SessionDocumentSelection {
  const { content } = document;
  return {
    sessionId: content.sessionId,
    history: content.history,
    items: content.live.order.flatMap((id) => {
      const item = content.live.messages.get(id);
      return item ? [item] : [];
    }),
    activeActivityId: content.live.activeActivityId,
    answerRetry: content.answerRetry,
    semanticEvents: content.semanticEvents,
    readingMessage: document.run.kind === "running" && content.readingRunId === document.run.runId,
    run: document.run,
    throughSequence: content.throughSequence
  };
}

export const selectReadingMessage = (selection: SessionDocumentSelection): boolean =>
  selection.readingMessage;

export const canRetainSessionDocument = (
  document: SessionDocument<SessionDocumentContent>
): boolean => !document.content.hasUnresolvedLiveTurnShell;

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
  const {
    checkpoint_seq: checkpoint,
    latest_event_seq: latest,
    active_run: activeRun
  } = history.runtime;
  if (!validSequence(checkpoint) || !validSequence(latest) || checkpoint > latest)
    throw new Error(`Session document has invalid history watermarks ${checkpoint}..${latest}`);

  let document: SessionDocument<SessionDocumentContent> = {
    content: {
      sessionId,
      activeTurnId: activeRun.kind === RUNTIME_RUN.active ? activeRun.run.turn_id : null,
      history,
      live: liveTranscriptFromHistory(history),
      answerRetry: undefined,
      heldRetryEvents: [],
      preRetryTextIds: new Set(),
      compacting: false,
      readingRunId: null,
      semanticEvents: [],
      sessionUpdated: undefined,
      hasUnresolvedLiveTurnShell: false,
      throughSequence: checkpoint,
      limits: {
        maxTransientBytes: limits.maxTransientBytes ?? defaultLimits.maxTransientBytes,
        maxTransientEntries: limits.maxTransientEntries ?? defaultLimits.maxTransientEntries
      }
    },
    run:
      activeRun.kind === RUNTIME_RUN.active && isForegroundRunStatus(activeRun.run.status)
        ? { kind: "running", runId: activeRun.run.run_id, turnId: activeRun.run.turn_id }
        : { kind: "idle" }
  };

  for (const event of activeEvents) {
    if (event.replay !== true)
      throw new Error(`Active Session event ${event.type} must be marked as replay`);
    if (createSessionStreamEvent({ sessionId, event }).sequence > latest)
      throw new Error(`Active Session event sequence ${event.seq} exceeds snapshot ${latest}`);
    const projected = applySessionDocumentEvent(document.content, event);
    if (projected.kind === "failed") throw new Error(projected.message);
    document = { ...document, content: projected.content };
  }
  return { ...document, content: { ...document.content, throughSequence: latest } };
}

function semanticKey(event: FramedChatProjectionEvent): string | undefined {
  if (event.type === "token_usage")
    return event.scope === "tool"
      ? `token_usage:${event.run_id}:tool`
      : `token_usage:${event.run_id}`;
  if (event.type === "thinking" || event.type === "run_activity")
    return `${event.type}:${event.run_id}`;
  if (event.type === "RUN_FINISHED" || event.type === "run_cancelled" || event.type === "RUN_ERROR")
    return `terminal:${event.run_id}`;
  if (event.type === "approval_needed" || event.type === "approval_resolved")
    return `approval:${event.run_id}:${event.tool_id}`;
  if (event.type === "connection_needed" || event.type === "connection_resolved")
    return `connection:${event.run_id}:${event.tool_id}:${event.connection_id}`;
  if (event.type === "todo_updated") return `todo:${event.tool_call_id}`;
  return event.type === "message_ingested" ? `ingested:${event.client_id}` : undefined;
}

function nextSemanticEvents(
  current: ReadonlyArray<FramedChatProjectionEvent>,
  event: FramedChatProjectionEvent
): ReadonlyArray<FramedChatProjectionEvent> {
  if (!SNAPSHOT_SEMANTIC_TYPES.has(event.type)) return current;
  const key = semanticKey(event);
  return key === undefined
    ? [...current.slice(-255), event]
    : [...current.filter((item) => semanticKey(item) !== key), event];
}

function markBeingFixed(
  live: LiveTranscriptState,
  messageIds: ReadonlyArray<string>
): LiveTranscriptState {
  const sentBack = new Set(messageIds);
  let nextMessages: Map<
    string,
    ReturnType<LiveTranscriptState["messages"]["get"]> & object
  > | null = null;
  for (const [id, msg] of live.messages) {
    if (
      msg.role === UI_ROLE.assistant &&
      (sentBack.has(id) || (msg.sourceMessageId !== null && sentBack.has(msg.sourceMessageId)))
    ) {
      nextMessages ??= new Map(live.messages);
      nextMessages.set(id, { ...msg, beingFixed: true });
    }
  }
  return nextMessages === null ? live : { ...live, messages: nextMessages };
}

export function applySessionDocumentEvent(
  content: SessionDocumentContent,
  event: FramedChatProjectionEvent
): SessionProjectionResult<SessionDocumentContent> {
  if (event.session_id !== content.sessionId)
    return {
      kind: "failed",
      message: `Session event ${event.type} belongs to ${String(event.session_id)}, expected ${content.sessionId}`
    };
  if (!validStreamSequence(event.seq))
    return {
      kind: "failed",
      message: `Session event ${event.type} has invalid sequence ${String(event.seq)}`
    };
  if (event.seq <= content.throughSequence) return { kind: "applied", content };

  const activeTurnId = nextActiveTurnId(content.activeTurnId, event);
  if (content.activeTurnId === null) {
    if (TEXT_PART_TYPES.has(event.type) && "message_id" in event)
      return {
        kind: "failed",
        message: `Session text event ${String(event.message_id)} requires an active turn`
      };
    if (REASONING_PART_TYPES.has(event.type) && "message_id" in event)
      return {
        kind: "failed",
        message: `Session reasoning event ${String(event.message_id)} requires an active turn`
      };
    if (TOOL_EVENT_TYPES.has(event.type) && "tool_call_id" in event && "execution" in event) {
      const toolCallId = String(event.tool_call_id);
      const itemId = event.execution === "provider" ? `provider:${toolCallId}` : toolCallId;
      if (
        !content.live.activityItemIndex.has(itemId) &&
        !content.live.pendingToolCalls.has(itemId)
      ) {
        return event.type === "TOOL_CALL_PROGRESS"
          ? { kind: "applied", content: { ...content, throughSequence: event.seq } }
          : {
              kind: "failed",
              message: `Session tool event ${toolCallId} requires an active turn`
            };
      }
    }
  }

  const answerRetry = isAnswerRetryEvent(event)
    ? nextAnswerRetry(content.answerRetry, event, event.seq)
    : content.answerRetry;
  let { preRetryTextIds, heldRetryEvents, live } = content;
  const flushHeld = () => {
    if (!redrawsForRetry(content.answerRetry, answerRetry) || heldRetryEvents.length === 0) return;
    const replaces = answerRetry?.state === "replaced";
    for (const held of heldRetryEvents) live = applyLiveTranscriptEvent(live, held, replaces).state;
    heldRetryEvents = [];
  };

  if (event.type === "final_text_superseded") {
    if (event.state === "retrying") {
      live = markBeingFixed(live, event.message_ids);
      preRetryTextIds = new Set(live.order);
      heldRetryEvents = [];
    } else {
      const discarded = withoutDiscarded(live.messages, live.order, event.message_ids, []);
      if (discarded) live = { ...live, ...discarded };
      flushHeld();
    }
  } else if (holdsLiveEvent(answerRetry, event)) {
    heldRetryEvents = [...heldRetryEvents, event];
  } else {
    flushHeld();
    const isTextPart =
      event.type === "TEXT_MESSAGE_START" ||
      event.type === "TEXT_MESSAGE_CONTENT" ||
      event.type === "TEXT_MESSAGE_END";
    if (isTextPart && answerRetry?.state === "replaced" && event.seq <= answerRetry.sinceSequence)
      preRetryTextIds = new Set(preRetryTextIds).add(event.message_id);
    const replacesAnswer =
      isTextPart &&
      answerRetry?.state === "replaced" &&
      event.seq > answerRetry.sinceSequence &&
      !preRetryTextIds.has(event.message_id);
    live = applyLiveTranscriptEvent(live, event, replacesAnswer).state;
  }

  let compacting = content.compacting;
  if (event.type === "compaction_started") compacting = true;
  else if (
    event.type === "compaction_finished" ||
    COMPACTION_CLEARED_TYPES.has(event.type) ||
    isRunTerminalEvent(event) ||
    event.type === "thinking"
  )
    compacting = false;

  const startedRow = event.type === "RUN_STARTED" ? live.messages.get(event.turn_id) : undefined;
  const hasUnresolvedLiveTurnShell =
    content.hasUnresolvedLiveTurnShell ||
    (startedRow?.role === UI_ROLE.user && startedRow.turnShell === true);

  return {
    kind: "applied",
    content: {
      ...content,
      activeTurnId,
      live,
      answerRetry,
      heldRetryEvents,
      preRetryTextIds,
      compacting,
      readingRunId:
        nextReadingRunId({
          current: content.readingRunId ?? undefined,
          currentRunId:
            content.readingRunId ?? (event.type === "input_taken" ? event.run_id : undefined),
          event
        }) ?? null,
      semanticEvents: nextSemanticEvents(content.semanticEvents, event),
      sessionUpdated: event.type === "session_updated" ? event : content.sessionUpdated,
      hasUnresolvedLiveTurnShell,
      throughSequence: event.seq
    }
  };
}

function nextActiveTurnId(current: string | null, event: FramedChatProjectionEvent): string | null {
  if (event.type === "RUN_STARTED") return event.turn_id;
  if (isRunTerminalEvent(event) && event.turn_id === current) return null;
  return current;
}
