import type { FramedChatProjectionEvent } from "@arden-hq/protocol";
import type { SessionProjectionResult } from "@/session-sync/stateMachineTypes";
import {
  livePartOverhead,
  measureLivePart,
  retainedBytesOf,
  stringBytes,
  revivedBytesOf
} from "@/session-sync/documentRetention";
import { commitTransient } from "@/session-sync/documentMutation";
import {
  type SessionDocumentContent,
  type SessionLivePart,
  type SessionReasoningPart,
  type SessionTextPart,
  type SessionToolPart,
  SESSION_LIVE_PART_KIND
} from "@/session-sync/documentTypes";
function missingActiveTurn(
  part: SessionLivePart["kind"],
  id: string
): SessionProjectionResult<SessionDocumentContent> {
  return {
    kind: "failed",
    message: `Cannot project ${part} part ${id} without an active physical turn`
  };
}

export function upsertTextPart(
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
        existing?.kind === SESSION_LIVE_PART_KIND.text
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
      ? (part) => (part.kind === SESSION_LIVE_PART_KIND.text ? retainedByteDelta(part) : 0)
      : retainedByteDelta
  );
}

export function upsertReasoningPart(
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
        existing?.kind === SESSION_LIVE_PART_KIND.reasoning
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

const toolPartKey = (
  event: Extract<
    FramedChatProjectionEvent,
    { readonly tool_call_id: string; readonly execution: string }
  >
): string => `tool:${event.execution}:${event.tool_call_id}`;

export const hasToolPart = (
  content: SessionDocumentContent,
  event: Extract<
    FramedChatProjectionEvent,
    { readonly tool_call_id: string; readonly execution: string }
  >
): boolean => content.liveParts.some((part) => part.key === toolPartKey(event));

export function upsertToolPart(
  content: SessionDocumentContent,
  sequence: number,
  event: Extract<
    FramedChatProjectionEvent,
    { readonly tool_call_id: string; readonly execution: string }
  >,
  update: (part: SessionToolPart) => SessionToolPart,
  retainedByteDelta?: number | ((part: SessionToolPart) => number)
): SessionProjectionResult<SessionDocumentContent> {
  const key = toolPartKey(event);
  const existing = content.liveParts.find((part) => part.key === key);
  const turnId =
    existing?.kind === SESSION_LIVE_PART_KIND.tool ? existing.turnId : content.activeTurnId;
  if (turnId === null) return missingActiveTurn("tool", event.tool_call_id);
  const execution = event.execution;
  return upsertPart(
    content,
    sequence,
    key,
    (existing) =>
      update(
        existing?.kind === SESSION_LIVE_PART_KIND.tool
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
      ? (part) => (part.kind === SESSION_LIVE_PART_KIND.tool ? retainedByteDelta(part) : 0)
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
    ...(updated.kind === SESSION_LIVE_PART_KIND.tool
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
    revivedBytesOf(content.discardedMessageIds, discardedMessageIds, revive.reviveMessageId) +
    revivedBytesOf(content.discardedToolCallIds, discardedToolCallIds, revive.reviveToolCallId);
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
