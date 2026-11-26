import type { FramedChatProjectionEvent } from "@arden-hq/protocol";
import { SERVER_EVENT_TYPE } from "@/lib/protocolValues/events";
import {
  type SessionProjectionResult,
  SESSION_PROJECTION_RESULT_KIND
} from "@/session-sync/stateMachineTypes";
import { type SessionDocumentContent } from "@/session-sync/documentTypes";
import {
  nextAnswerRetry,
  type AnswerRetry,
  type AnswerRetryEvent
} from "@/session-sync/answerRetry";

const utf8 = new TextEncoder();
const TOMBSTONE_OVERHEAD = 16;

export function encodedBytes(value: unknown): number {
  return utf8.encode(JSON.stringify(value)).byteLength;
}

export function tombstoneBytes(id: string): number {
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

export function commitTransient(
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
