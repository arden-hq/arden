import { MESSAGE_CLOSURE } from "@arden-hq/protocol/chat";
import type { FramedChatProjectionEvent } from "@arden-hq/protocol";
import {
  LIVE_TOOL_OUTPUT_HEAD_CHARS,
  LIVE_TOOL_OUTPUT_MAX_CHARS
} from "@/domain/activity/toolOutput";
import { codeModeTraceFromData } from "@/stores/code-mode";
import { toolDataOf } from "@/stores/tool-result-event";
import { SERVER_EVENT_TYPE } from "@/lib/protocolValues/events";
import { TOOL_CALL_OUTPUT_STREAM } from "@/lib/protocolValues/chat";
import {
  type SessionProjectionResult,
  SESSION_PROJECTION_RESULT_KIND
} from "@/session-sync/stateMachineTypes";
import { type SessionDocumentContent } from "@/session-sync/documentTypes";
import { joinStreamedDelta } from "@/session-sync/streamedDeltas";
import {
  nextAnswerRetry,
  type AnswerRetry,
  type AnswerRetryEvent
} from "@/session-sync/answerRetry";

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

const utf8 = new TextEncoder();
const TOMBSTONE_OVERHEAD = 16;

export function encodedBytes(value: unknown): number {
  return utf8.encode(JSON.stringify(value)).byteLength;
}

function tombstoneBytes(id: string): number {
  return TOMBSTONE_OVERHEAD + utf8.encode(id).byteLength;
}

export function semanticEventKey(event: FramedChatProjectionEvent): string | undefined {
  switch (event.type) {
    case SERVER_EVENT_TYPE.RUN_STARTED:
      return `run:${event.run_id}:start`;
    case SERVER_EVENT_TYPE.RUN_FINISHED:
    case SERVER_EVENT_TYPE.runCancelled:
    case SERVER_EVENT_TYPE.RUN_ERROR:
      return `run:${event.run_id}:terminal`;
    case SERVER_EVENT_TYPE.sessionUpdated:
      return `session:${event.session_id}`;
    case SERVER_EVENT_TYPE.tokenUsage:
      return ["usage", event.run_id, event.scope].join(":");
    case SERVER_EVENT_TYPE.runActivity:
      return `activity:${event.run_id}`;
    case SERVER_EVENT_TYPE.thinking:
      return `thinking:${event.run_id ?? "session"}`;
    case SERVER_EVENT_TYPE.inputTaken:
      return `input-taken:${event.run_id}`;
    case SERVER_EVENT_TYPE.approvalNeeded:
    case SERVER_EVENT_TYPE.approvalResolved:
      return `approval:${event.tool_id}`;
    case SERVER_EVENT_TYPE.connectionNeeded:
    case SERVER_EVENT_TYPE.connectionResolved:
      return `connection:${event.tool_id}:${event.connection_id}`;
    case SERVER_EVENT_TYPE.messageIngested:
      return `message:${event.client_id}`;
    case SERVER_EVENT_TYPE.compactionStarted:
    case SERVER_EVENT_TYPE.compactionFinished:
      return `compaction:${event.run_id}`;
    case SERVER_EVENT_TYPE.focusUpdated:
    case SERVER_EVENT_TYPE.focusCleared:
      return `focus:${event.session_id}`;
    case SERVER_EVENT_TYPE.todoUpdated:
      return `todo:${event.tool_call_id || event.run_id}`;
    case SERVER_EVENT_TYPE.TEXT_MESSAGE_START:
    case SERVER_EVENT_TYPE.TEXT_MESSAGE_CONTENT:
    case SERVER_EVENT_TYPE.TEXT_MESSAGE_END:
    case SERVER_EVENT_TYPE.TEXT_MESSAGE_PHASE:
    case SERVER_EVENT_TYPE.REASONING_MESSAGE_START:
    case SERVER_EVENT_TYPE.REASONING_MESSAGE_CONTENT:
    case SERVER_EVENT_TYPE.REASONING_MESSAGE_END:
    case SERVER_EVENT_TYPE.TOOL_CALL_START:
    case SERVER_EVENT_TYPE.TOOL_CALL_ARGS:
    case SERVER_EVENT_TYPE.TOOL_CALL_OUTPUT_DELTA:
    case SERVER_EVENT_TYPE.TOOL_CALL_PROGRESS:
    case SERVER_EVENT_TYPE.TOOL_CALL_WAITING:
    case SERVER_EVENT_TYPE.TOOL_CALL_END:
    case SERVER_EVENT_TYPE.TOOL_CALL_RESULT:
    case SERVER_EVENT_TYPE.modelResponseReset:
    case SERVER_EVENT_TYPE.finalTextSuperseded:
    case SERVER_EVENT_TYPE.streamRetry:
    case SERVER_EVENT_TYPE.transcriptChanged:
      return undefined;
  }
}

function isDiscardedEvent(
  event: FramedChatProjectionEvent,
  discardedMessages: ReadonlySet<string>,
  discardedTools: ReadonlySet<string>
): boolean {
  switch (event.type) {
    case SERVER_EVENT_TYPE.TEXT_MESSAGE_START:
    case SERVER_EVENT_TYPE.TEXT_MESSAGE_CONTENT:
    case SERVER_EVENT_TYPE.TEXT_MESSAGE_END:
    case SERVER_EVENT_TYPE.TEXT_MESSAGE_PHASE:
    case SERVER_EVENT_TYPE.REASONING_MESSAGE_START:
    case SERVER_EVENT_TYPE.REASONING_MESSAGE_CONTENT:
    case SERVER_EVENT_TYPE.REASONING_MESSAGE_END:
      return discardedMessages.has(event.message_id);
    case SERVER_EVENT_TYPE.TOOL_CALL_START:
    case SERVER_EVENT_TYPE.TOOL_CALL_ARGS:
    case SERVER_EVENT_TYPE.TOOL_CALL_OUTPUT_DELTA:
    case SERVER_EVENT_TYPE.TOOL_CALL_PROGRESS:
    case SERVER_EVENT_TYPE.TOOL_CALL_WAITING:
    case SERVER_EVENT_TYPE.TOOL_CALL_END:
    case SERVER_EVENT_TYPE.TOOL_CALL_RESULT:
      return discardedTools.has(event.tool_call_id);
    case SERVER_EVENT_TYPE.RUN_STARTED:
    case SERVER_EVENT_TYPE.RUN_FINISHED:
    case SERVER_EVENT_TYPE.runCancelled:
    case SERVER_EVENT_TYPE.RUN_ERROR:
    case SERVER_EVENT_TYPE.sessionUpdated:
    case SERVER_EVENT_TYPE.tokenUsage:
    case SERVER_EVENT_TYPE.runActivity:
    case SERVER_EVENT_TYPE.thinking:
    case SERVER_EVENT_TYPE.inputTaken:
    case SERVER_EVENT_TYPE.approvalNeeded:
    case SERVER_EVENT_TYPE.approvalResolved:
    case SERVER_EVENT_TYPE.connectionNeeded:
    case SERVER_EVENT_TYPE.connectionResolved:
    case SERVER_EVENT_TYPE.messageIngested:
    case SERVER_EVENT_TYPE.compactionStarted:
    case SERVER_EVENT_TYPE.compactionFinished:
    case SERVER_EVENT_TYPE.focusUpdated:
    case SERVER_EVENT_TYPE.focusCleared:
    case SERVER_EVENT_TYPE.todoUpdated:
    case SERVER_EVENT_TYPE.modelResponseReset:
    case SERVER_EVENT_TYPE.finalTextSuperseded:
    case SERVER_EVENT_TYPE.streamRetry:
    case SERVER_EVENT_TYPE.transcriptChanged:
      return false;
  }
}

export function applyModelResponseReset(
  content: SessionDocumentContent,
  sequence: number,
  messageIds: ReadonlyArray<string>,
  toolCallIds: ReadonlyArray<string>
): SessionProjectionResult<SessionDocumentContent> {
  const discardedMessages = new Set([...content.discardedMessageIds, ...messageIds]);
  const discardedTools = new Set([...content.discardedToolCallIds, ...toolCallIds]);
  const events: FramedChatProjectionEvent[] = [];
  let removedBytes = 0;
  for (const event of content.events) {
    if (isDiscardedEvent(event, discardedMessages, discardedTools)) {
      removedBytes += encodedBytes(event);
    } else {
      events.push(event);
    }
  }
  const addedMessageBytes = [...discardedMessages]
    .filter((id) => !content.discardedMessageIds.includes(id))
    .reduce((total, id) => total + tombstoneBytes(id), 0);
  const addedToolBytes = [...discardedTools]
    .filter((id) => !content.discardedToolCallIds.includes(id))
    .reduce((total, id) => total + tombstoneBytes(id), 0);
  return commitTransient(
    content,
    sequence,
    events,
    [...discardedMessages],
    [...discardedTools],
    content.transientBytes - removedBytes + addedMessageBytes + addedToolBytes
  );
}

export function withAnswerRetry(
  result: SessionProjectionResult<SessionDocumentContent>,
  current: AnswerRetry | undefined,
  event: AnswerRetryEvent
): SessionProjectionResult<SessionDocumentContent> {
  return result.kind === SESSION_PROJECTION_RESULT_KIND.failed
    ? result
    : {
        kind: "applied",
        content: {
          ...result.content,
          answerRetry: nextAnswerRetry(current, event, result.content.throughSequence)
        }
      };
}

export function upsertSemanticEvent(
  content: SessionDocumentContent,
  sequence: number,
  event: FramedChatProjectionEvent
): SessionProjectionResult<SessionDocumentContent> {
  const key = semanticEventKey(event);
  const index =
    key === undefined
      ? -1
      : content.events.findIndex((candidate) => semanticEventKey(candidate) === key);
  const previous = index >= 0 ? content.events[index] : undefined;
  const events =
    index < 0
      ? [...content.events, event]
      : [...content.events.filter((_, candidate) => candidate !== index), event];
  return commitTransient(
    content,
    sequence,
    events,
    content.discardedMessageIds,
    content.discardedToolCallIds,
    content.transientBytes -
      (previous === undefined ? 0 : encodedBytes(previous)) +
      encodedBytes(event)
  );
}

function commitTransient(
  content: SessionDocumentContent,
  sequence: number,
  events: ReadonlyArray<FramedChatProjectionEvent>,
  discardedMessageIds: ReadonlyArray<string>,
  discardedToolCallIds: ReadonlyArray<string>,
  transientBytes: number
): SessionProjectionResult<SessionDocumentContent> {
  const entries = events.length + discardedMessageIds.length + discardedToolCallIds.length;
  if (entries > content.limits.maxTransientEntries) {
    return {
      kind: "failed",
      message: `Session document exceeded ${content.limits.maxTransientEntries} transient entries`
    };
  }
  if (transientBytes > content.limits.maxTransientBytes) {
    return {
      kind: "failed",
      message: `Session document exceeded ${content.limits.maxTransientBytes} transient bytes`
    };
  }
  return {
    kind: "applied",
    content: {
      ...content,
      events,
      discardedMessageIds,
      discardedToolCallIds,
      throughSequence: sequence,
      transientBytes
    }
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

export function hasToolEvent(
  events: ReadonlyArray<FramedChatProjectionEvent>,
  target: ToolEvent
): boolean {
  return events.some((candidate) => sameTool(candidate, target));
}

export function appendTranscriptEvent(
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

function sameCoalescableDelta(
  candidate: FramedChatProjectionEvent,
  event: Extract<
    FramedChatProjectionEvent,
    { readonly type: "TEXT_MESSAGE_CONTENT" | "REASONING_MESSAGE_CONTENT" | "TOOL_CALL_ARGS" }
  >
): boolean {
  if (candidate.type !== event.type) return false;
  if (event.type === SERVER_EVENT_TYPE.TOOL_CALL_ARGS) return sameTool(candidate, event);
  return "message_id" in candidate && candidate.message_id === event.message_id;
}

function coalesceTranscriptEvent(
  current: ReadonlyArray<FramedChatProjectionEvent>,
  event: FramedChatProjectionEvent
): { readonly events: ReadonlyArray<FramedChatProjectionEvent>; readonly byteDelta: number } {
  if (
    event.type === SERVER_EVENT_TYPE.TEXT_MESSAGE_CONTENT ||
    event.type === SERVER_EVENT_TYPE.REASONING_MESSAGE_CONTENT ||
    event.type === SERVER_EVENT_TYPE.TOOL_CALL_ARGS
  ) {
    const index = current.findLastIndex((candidate) => sameCoalescableDelta(candidate, event));
    const existing = index >= 0 ? current[index] : undefined;
    const joined =
      existing === undefined
        ? undefined
        : joinStreamedDelta(existing, event, { matchReplay: false, advanceSeq: true });
    if (existing !== undefined && joined !== undefined) {
      return {
        events: current.with(index, joined),
        byteDelta: encodedBytes(joined) - encodedBytes(existing)
      };
    }
    return { events: [...current, event], byteDelta: encodedBytes(event) };
  }

  if (
    event.type === SERVER_EVENT_TYPE.TEXT_MESSAGE_END &&
    event.closure.kind === MESSAGE_CLOSURE.complete
  ) {
    return replaceMatching(
      current,
      (candidate) =>
        candidate.type === SERVER_EVENT_TYPE.TEXT_MESSAGE_CONTENT &&
        candidate.message_id === event.message_id,
      event
    );
  }

  if (
    event.type === SERVER_EVENT_TYPE.REASONING_MESSAGE_END &&
    event.closure.kind === MESSAGE_CLOSURE.complete
  ) {
    return replaceMatching(
      current,
      (candidate) =>
        candidate.type === SERVER_EVENT_TYPE.REASONING_MESSAGE_CONTENT &&
        candidate.message_id === event.message_id,
      event
    );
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
