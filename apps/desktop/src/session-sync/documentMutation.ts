import {
  type SessionProjectionResult,
  SESSION_PROJECTION_RESULT_KIND
} from "@/session-sync/stateMachineTypes";
import {
  type SessionDocumentContent,
  type SessionLivePart,
  type SessionSemanticEvent,
  SESSION_LIVE_PART_KIND
} from "@/session-sync/documentTypes";
import {
  nextAnswerRetry,
  type AnswerRetry,
  type AnswerRetryEvent
} from "@/session-sync/answerRetry";
import { encodedBytes, semanticEventKey, tombstoneBytes } from "@/session-sync/documentRetention";

export function applyModelResponseReset(
  content: SessionDocumentContent,
  sequence: number,
  messageIds: ReadonlyArray<string>,
  toolCallIds: ReadonlyArray<string>
): SessionProjectionResult<SessionDocumentContent> {
  const discardedMessages = new Set([...content.discardedMessageIds, ...messageIds]);
  const discardedTools = new Set([...content.discardedToolCallIds, ...toolCallIds]);
  const liveParts = content.liveParts.filter((part) => {
    switch (part.kind) {
      case SESSION_LIVE_PART_KIND.text:
      case SESSION_LIVE_PART_KIND.reasoning:
        return !discardedMessages.has(part.messageId);
      case SESSION_LIVE_PART_KIND.tool:
        return !discardedTools.has(part.toolCallId);
    }
  });
  const removedPartBytes = content.liveParts
    .filter((part) => !liveParts.includes(part))
    .reduce((total, part) => total + part.retainedBytes, 0);
  const addedMessageBytes = [...discardedMessages]
    .filter((id) => !content.discardedMessageIds.includes(id))
    .reduce((total, id) => total + tombstoneBytes(id), 0);
  const addedToolBytes = [...discardedTools]
    .filter((id) => !content.discardedToolCallIds.includes(id))
    .reduce((total, id) => total + tombstoneBytes(id), 0);
  return commitTransient(
    content,
    sequence,
    liveParts,
    content.semanticEvents,
    [...discardedMessages],
    [...discardedTools],
    content.transientBytes - removedPartBytes + addedMessageBytes + addedToolBytes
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
  event: SessionSemanticEvent
): SessionProjectionResult<SessionDocumentContent> {
  const key = semanticEventKey(event);
  const index = content.semanticEvents.findIndex(
    (candidate) => semanticEventKey(candidate) === key
  );
  const previous = content.semanticEvents[index];
  const semanticEvents = [
    ...content.semanticEvents.filter((_, candidate) => candidate !== index),
    event
  ];
  return commitTransient(
    content,
    sequence,
    content.liveParts,
    semanticEvents,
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
  liveParts: ReadonlyArray<SessionLivePart>,
  semanticEvents: ReadonlyArray<SessionSemanticEvent>,
  discardedMessageIds: ReadonlyArray<string>,
  discardedToolCallIds: ReadonlyArray<string>,
  transientBytes: number
): SessionProjectionResult<SessionDocumentContent> {
  const entries =
    liveParts.length +
    semanticEvents.length +
    discardedMessageIds.length +
    discardedToolCallIds.length;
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
      liveParts,
      semanticEvents,
      discardedMessageIds,
      discardedToolCallIds,
      throughSequence: sequence,
      transientBytes
    }
  };
}
