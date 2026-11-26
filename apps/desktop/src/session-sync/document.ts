import {
  isRunTerminalEvent,
  MESSAGE_CLOSURE,
  RUNTIME_RUN,
  type HistoryResponse
} from "@arden-hq/protocol/chat";
import type { FramedChatProjectionEvent } from "@arden-hq/protocol";
import { isForegroundRunStatus } from "@arden-hq/protocol/runs";
import { nextReadingRunId } from "@/lib/readingMessage";
import {
  LIVE_TOOL_OUTPUT_HEAD_CHARS,
  LIVE_TOOL_OUTPUT_MAX_CHARS
} from "@/domain/activity/toolOutput";
import { codeModeTraceFromData } from "@/stores/code-mode";
import { toolDataOf } from "@/stores/tool-result-event";
import {
  SESSION_PROJECTION_RESULT_KIND,
  SESSION_RUN_STATE_KIND,
  type SessionDocument,
  type SessionProjectionResult,
  type SessionRunTransition,
  type SessionStreamEvent
} from "@/session-sync/stateMachineTypes";
import {
  applyModelResponseReset,
  commitTransient,
  encodedBytes,
  tombstoneBytes,
  upsertSemanticEvent,
  withAnswerRetry
} from "@/session-sync/documentMutation";
import {
  type SessionDocumentContent,
  type SessionDocumentLimits,
  type SessionDocumentSelection
} from "@/session-sync/documentTypes";
import { joinStreamedDelta } from "@/session-sync/streamedDeltas";
import { SERVER_EVENT_TYPE } from "@/lib/protocolValues/events";
import { TOOL_CALL_OUTPUT_STREAM } from "@/lib/protocolValues/chat";
import { ANSWER_RETRY_STATE } from "@/session-sync/answerRetry";

type ToolEvent = Extract<
  FramedChatProjectionEvent,
  { readonly tool_call_id: string; readonly execution: string }
>;
type ToolOutputDeltaEvent = Extract<
  FramedChatProjectionEvent,
  { readonly type: "TOOL_CALL_OUTPUT_DELTA" }
>;
type ToolProgressEvent = Extract<
  FramedChatProjectionEvent,
  { readonly type: "TOOL_CALL_PROGRESS" }
>;
type ToolResultEvent = Extract<FramedChatProjectionEvent, { readonly type: "TOOL_CALL_RESULT" }>;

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

function sameTool(candidate: FramedChatProjectionEvent, target: ToolEvent): boolean {
  return (
    "tool_call_id" in candidate &&
    "execution" in candidate &&
    candidate.tool_call_id === target.tool_call_id &&
    candidate.execution === target.execution
  );
}

function hasToolEvent(
  events: ReadonlyArray<FramedChatProjectionEvent>,
  target: ToolEvent
): boolean {
  return events.some((candidate) => sameTool(candidate, target));
}

function appendTranscriptEvent(
  content: SessionDocumentContent,
  event: FramedChatProjectionEvent,
  revive: { readonly reviveMessageId?: string; readonly reviveToolCallId?: string }
): SessionProjectionResult<SessionDocumentContent> {
  const { events, byteDelta } = coalesceTranscriptEvent(content.events, event);
  const discardedMessageIds =
    revive.reviveMessageId === undefined
      ? content.discardedMessageIds
      : content.discardedMessageIds.filter((id) => id !== revive.reviveMessageId);
  const discardedToolCallIds =
    revive.reviveToolCallId === undefined
      ? content.discardedToolCallIds
      : content.discardedToolCallIds.filter((id) => id !== revive.reviveToolCallId);
  const revivedBytes =
    (revive.reviveMessageId === undefined
      ? 0
      : (content.discardedMessageIds.length - discardedMessageIds.length) *
        tombstoneBytes(revive.reviveMessageId)) +
    (revive.reviveToolCallId === undefined
      ? 0
      : (content.discardedToolCallIds.length - discardedToolCallIds.length) *
        tombstoneBytes(revive.reviveToolCallId));
  return commitTransient(
    content,
    event.seq,
    events,
    discardedMessageIds,
    discardedToolCallIds,
    content.transientBytes + byteDelta - revivedBytes
  );
}

function coalesceTranscriptEvent(
  current: ReadonlyArray<FramedChatProjectionEvent>,
  event: FramedChatProjectionEvent
): { readonly events: ReadonlyArray<FramedChatProjectionEvent>; readonly byteDelta: number } {
  const last = current.at(-1);

  if (
    event.type === SERVER_EVENT_TYPE.TEXT_MESSAGE_CONTENT ||
    event.type === SERVER_EVENT_TYPE.REASONING_MESSAGE_CONTENT ||
    event.type === SERVER_EVENT_TYPE.TOOL_CALL_ARGS
  ) {
    const joined =
      last === undefined
        ? undefined
        : joinStreamedDelta(last, event, { matchReplay: false, advanceSeq: true });
    if (joined !== undefined) {
      return {
        events: [...current.slice(0, -1), joined],
        byteDelta: encodedBytes(joined) - encodedBytes(last)
      };
    }
    return { events: [...current, event], byteDelta: encodedBytes(event) };
  }

  if (
    (event.type === SERVER_EVENT_TYPE.TEXT_MESSAGE_END &&
      event.closure.kind === MESSAGE_CLOSURE.complete &&
      last?.type === SERVER_EVENT_TYPE.TEXT_MESSAGE_CONTENT &&
      last.message_id === event.message_id) ||
    (event.type === SERVER_EVENT_TYPE.REASONING_MESSAGE_END &&
      event.closure.kind === MESSAGE_CLOSURE.complete &&
      last?.type === SERVER_EVENT_TYPE.REASONING_MESSAGE_CONTENT &&
      last.message_id === event.message_id)
  ) {
    return {
      events: [...current.slice(0, -1), event],
      byteDelta: encodedBytes(event) - encodedBytes(last)
    };
  }

  if (event.type === SERVER_EVENT_TYPE.TEXT_MESSAGE_PHASE) {
    return replaceMatching(
      current,
      (candidate) =>
        candidate.type === SERVER_EVENT_TYPE.TEXT_MESSAGE_PHASE &&
        candidate.message_id === event.message_id,
      event
    );
  }

  if (event.type === SERVER_EVENT_TYPE.TOOL_CALL_OUTPUT_DELTA) {
    const existing = current.find(
      (candidate): candidate is ToolOutputDeltaEvent =>
        candidate.type === SERVER_EVENT_TYPE.TOOL_CALL_OUTPUT_DELTA && sameTool(candidate, event)
    );
    const merged = existing === undefined ? event : coalesceToolOutputDelta(existing, event);
    return replaceMatching(
      current,
      (candidate) =>
        candidate.type === SERVER_EVENT_TYPE.TOOL_CALL_OUTPUT_DELTA && sameTool(candidate, event),
      merged
    );
  }

  if (event.type === SERVER_EVENT_TYPE.TOOL_CALL_PROGRESS) {
    const sparse = isSparseCodeModeProgress(event);
    return replaceMatching(
      current,
      (candidate) =>
        candidate.type === SERVER_EVENT_TYPE.TOOL_CALL_PROGRESS &&
        sameTool(candidate, event) &&
        (!sparse || isSparseCodeModeProgress(candidate)),
      event
    );
  }

  if (event.type === SERVER_EVENT_TYPE.TOOL_CALL_RESULT) {
    const existing = current.find(
      (candidate): candidate is ToolResultEvent =>
        candidate.type === SERVER_EVENT_TYPE.TOOL_CALL_RESULT && sameTool(candidate, event)
    );
    const merged: ToolResultEvent =
      existing === undefined
        ? event
        : {
            ...event,
            ...(Array.isArray(existing.source_refs) || Array.isArray(event.source_refs)
              ? {
                  source_refs: [
                    ...(Array.isArray(existing.source_refs) ? existing.source_refs : []),
                    ...(Array.isArray(event.source_refs) ? event.source_refs : [])
                  ]
                }
              : {})
          };
    return replaceMatching(
      current,
      (candidate) =>
        (candidate.type === SERVER_EVENT_TYPE.TOOL_CALL_RESULT ||
          candidate.type === SERVER_EVENT_TYPE.TOOL_CALL_OUTPUT_DELTA) &&
        sameTool(candidate, event),
      merged
    );
  }

  return { events: [...current, event], byteDelta: encodedBytes(event) };
}

function replaceMatching(
  current: ReadonlyArray<FramedChatProjectionEvent>,
  matches: (candidate: FramedChatProjectionEvent) => boolean,
  replacement: FramedChatProjectionEvent
): { readonly events: ReadonlyArray<FramedChatProjectionEvent>; readonly byteDelta: number } {
  const next: FramedChatProjectionEvent[] = [];
  let removedBytes = 0;
  for (const candidate of current) {
    if (matches(candidate)) removedBytes += encodedBytes(candidate);
    else next.push(candidate);
  }
  next.push(replacement);
  return { events: next, byteDelta: encodedBytes(replacement) - removedBytes };
}

function coalesceToolOutputDelta(
  existing: ToolOutputDeltaEvent,
  next: ToolOutputDeltaEvent
): ToolOutputDeltaEvent {
  const current =
    existing.stream === TOOL_CALL_OUTPUT_STREAM.stderr
      ? `\n[stderr]\n${existing.delta}`
      : existing.delta;
  const addition =
    next.stream === TOOL_CALL_OUTPUT_STREAM.stderr ? `\n[stderr]\n${next.delta}` : next.delta;
  const combined = current + addition;
  const delta =
    combined.length <= LIVE_TOOL_OUTPUT_MAX_CHARS
      ? combined
      : combined.slice(0, LIVE_TOOL_OUTPUT_HEAD_CHARS) +
        combined.slice(-(LIVE_TOOL_OUTPUT_MAX_CHARS - LIVE_TOOL_OUTPUT_HEAD_CHARS + 1));
  return { ...next, stream: TOOL_CALL_OUTPUT_STREAM.stdout, delta };
}

function isSparseCodeModeProgress(event: ToolProgressEvent): boolean {
  const trace = codeModeTraceFromData(toolDataOf(event.data));
  return (
    trace !== undefined && trace.phases.length + trace.tools.length + trace.agents.length === 0
  );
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
