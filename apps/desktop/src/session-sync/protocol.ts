import type { FramedChatProjectionEvent } from "@arden-hq/protocol";
import { chatDecoders } from "@arden-hq/protocol/chat";
import { createSessionDocument, createSessionStreamEvent } from "@/session-sync/document";
import type { SessionDocumentContent } from "@/session-sync/documentTypes";
import type { SessionSyncTransportFrame } from "@/session-sync/runtimeTypes";

type SessionSyncProtocolFrame = SessionSyncTransportFrame<
  SessionDocumentContent,
  FramedChatProjectionEvent
>;

export type SessionSyncProtocolResult =
  | { readonly kind: "frame"; readonly frame: SessionSyncProtocolFrame }
  | { readonly kind: "ignored"; readonly reason: "keepalive"; readonly latestSequence: number };

const STREAM_PROJECTION_TYPES: ReadonlySet<string> = new Set([
  "RUN_STARTED",
  "session_updated",
  "RUN_FINISHED",
  "run_cancelled",
  "RUN_ERROR",
  "token_usage",
  "thinking",
  "input_taken",
  "run_activity",
  "stream_retry",
  "TEXT_MESSAGE_START",
  "TEXT_MESSAGE_CONTENT",
  "TEXT_MESSAGE_END",
  "TEXT_MESSAGE_PHASE",
  "TOOL_CALL_START",
  "TOOL_CALL_ARGS",
  "TOOL_CALL_OUTPUT_DELTA",
  "TOOL_CALL_PROGRESS",
  "TOOL_CALL_WAITING",
  "TOOL_CALL_END",
  "TOOL_CALL_RESULT",
  "REASONING_MESSAGE_START",
  "REASONING_MESSAGE_CONTENT",
  "REASONING_MESSAGE_END",
  "model_response_reset",
  "final_text_superseded",
  "approval_needed",
  "approval_resolved",
  "connection_needed",
  "connection_resolved",
  "message_ingested",
  "compaction_started",
  "compaction_finished",
  "focus_updated",
  "focus_cleared",
  "todo_updated"
]);

const validCursor = (value: number | undefined): value is number =>
  value !== undefined && Number.isSafeInteger(value) && value >= 0;

function controlSeq(
  sessionId: string,
  event: {
    readonly session_id?: string | undefined;
    readonly seq?: number | undefined;
    readonly type: string;
  }
): number {
  if (event.session_id !== sessionId) {
    throw new Error(`${event.type} belongs to ${String(event.session_id)}, expected ${sessionId}`);
  }
  if (!validCursor(event.seq)) {
    throw new Error(`${event.type} has invalid sequence ${String(event.seq)}`);
  }
  return event.seq;
}

function isProjectionEvent(
  event: ReturnType<typeof chatDecoders.event>
): event is FramedChatProjectionEvent {
  return STREAM_PROJECTION_TYPES.has(event.type);
}

export function decodeSessionSyncProtocolFrame({
  sessionId,
  raw
}: {
  sessionId: string;
  raw: unknown;
}): SessionSyncProtocolResult {
  const event = chatDecoders.event(raw);

  if (event.type === "stream_snapshot") {
    controlSeq(sessionId, event);
    const { snapshot } = event;
    if (
      snapshot.version !== 1 ||
      !validCursor(snapshot.applied_seq) ||
      snapshot.applied_seq !== event.seq ||
      snapshot.history.runtime.session_id !== sessionId ||
      snapshot.history.runtime.latest_event_seq !== snapshot.applied_seq
    ) {
      throw new Error(`Invalid ${event.type} snapshot for Session ${sessionId}`);
    }
    return {
      kind: "frame",
      frame: {
        type: "snapshot",
        snapshot: {
          sequence: snapshot.applied_seq,
          document: createSessionDocument({
            history: snapshot.history as import("@arden-hq/protocol/chat").HistoryResponse,
            activeEvents: snapshot.active_events
          })
        }
      }
    };
  }
  if (event.type === "stream_live") {
    controlSeq(sessionId, event);
    if (event.caught_up_through !== event.seq) {
      throw new Error(`Invalid ${event.type} catch-up boundary for Session ${sessionId}`);
    }
    return { kind: "frame", frame: { type: "live", caughtUpThrough: event.caught_up_through } };
  }
  if (event.type === "stream_overflow") {
    controlSeq(sessionId, event);
    if (event.cursor !== event.seq) {
      throw new Error(`Invalid ${event.type} cursor for Session ${sessionId}`);
    }
    return {
      kind: "frame",
      frame: { type: "overflow", reason: event.reason, cursor: event.cursor }
    };
  }
  if (event.type === "transcript_changed") {
    return { kind: "frame", frame: { type: "invalidate", sequence: controlSeq(sessionId, event) } };
  }
  if (event.type === "stream_keepalive") {
    controlSeq(sessionId, event);
    if (event.latest_seq !== event.seq) {
      throw new Error(`Invalid ${event.type} cursor for Session ${sessionId}`);
    }
    return { kind: "ignored", reason: "keepalive", latestSequence: event.latest_seq };
  }
  if (isProjectionEvent(event)) {
    return {
      kind: "frame",
      frame: { type: "event", event: createSessionStreamEvent({ sessionId, event }) }
    };
  }
  throw new Error(`Unexpected ${event.type} event on Session ${sessionId} stream`);
}
