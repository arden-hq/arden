import type { FramedChatProjectionEvent } from "@arden-hq/protocol";
import { chatDecoders } from "@arden-hq/protocol/chat";
import { createSessionDocument, createSessionStreamEvent } from "@/session-sync/document";
import { type SessionDocumentContent } from "@/session-sync/documentTypes";
import type { SessionSyncTransportFrame } from "@/session-sync/runtimeTypes";

type SessionSyncProtocolFrame = SessionSyncTransportFrame<
  SessionDocumentContent,
  FramedChatProjectionEvent
>;

export type SessionSyncProtocolResult =
  | { readonly kind: "frame"; readonly frame: SessionSyncProtocolFrame }
  | {
      readonly kind: "ignored";
      readonly reason: "keepalive";
      readonly latestSequence: number;
    };

export function decodeSessionSyncProtocolFrame({
  sessionId,
  raw
}: {
  sessionId: string;
  raw: unknown;
}): SessionSyncProtocolResult {
  const event = chatDecoders.event(raw);

  switch (event.type) {
    case "stream_snapshot": {
      validateControlIdentity({
        expectedSessionId: sessionId,
        actualSessionId: event.session_id,
        sequence: event.seq,
        type: event.type
      });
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
              history: snapshot.history,
              activeEvents: snapshot.active_events
            })
          }
        }
      };
    }
    case "stream_live":
      validateControlIdentity({
        expectedSessionId: sessionId,
        actualSessionId: event.session_id,
        sequence: event.seq,
        type: event.type
      });
      if (event.caught_up_through !== event.seq) {
        throw new Error(`Invalid ${event.type} catch-up boundary for Session ${sessionId}`);
      }
      return {
        kind: "frame",
        frame: { type: "live", caughtUpThrough: event.caught_up_through }
      };
    case "stream_overflow":
      validateControlIdentity({
        expectedSessionId: sessionId,
        actualSessionId: event.session_id,
        sequence: event.seq,
        type: event.type
      });
      if (event.cursor !== event.seq) {
        throw new Error(`Invalid ${event.type} cursor for Session ${sessionId}`);
      }
      return {
        kind: "frame",
        frame: { type: "overflow", reason: event.reason, cursor: event.cursor }
      };
    case "transcript_changed":
      const sequence = validateControlIdentity({
        expectedSessionId: sessionId,
        actualSessionId: event.session_id,
        sequence: event.seq,
        type: event.type
      });
      return { kind: "frame", frame: { type: "invalidate", sequence } };
    case "stream_keepalive":
      validateControlIdentity({
        expectedSessionId: sessionId,
        actualSessionId: event.session_id,
        sequence: event.seq,
        type: event.type
      });
      if (event.latest_seq !== event.seq) {
        throw new Error(`Invalid ${event.type} cursor for Session ${sessionId}`);
      }
      return {
        kind: "ignored",
        reason: "keepalive",
        latestSequence: event.latest_seq
      };
    case "RUN_STARTED":
    case "session_updated":
    case "RUN_FINISHED":
    case "run_cancelled":
    case "RUN_ERROR":
    case "token_usage":
    case "thinking":
    case "input_taken":
    case "run_activity":
    case "stream_retry":
    case "TEXT_MESSAGE_START":
    case "TEXT_MESSAGE_CONTENT":
    case "TEXT_MESSAGE_END":
    case "TEXT_MESSAGE_PHASE":
    case "TOOL_CALL_START":
    case "TOOL_CALL_ARGS":
    case "TOOL_CALL_OUTPUT_DELTA":
    case "TOOL_CALL_PROGRESS":
    case "TOOL_CALL_WAITING":
    case "TOOL_CALL_END":
    case "TOOL_CALL_RESULT":
    case "REASONING_MESSAGE_START":
    case "REASONING_MESSAGE_CONTENT":
    case "REASONING_MESSAGE_END":
    case "model_response_reset":
    case "final_text_superseded":
    case "approval_needed":
    case "approval_resolved":
    case "connection_needed":
    case "connection_resolved":
    case "message_ingested":
    case "compaction_started":
    case "compaction_finished":
    case "focus_updated":
    case "focus_cleared":
    case "todo_updated":
      return projectionResult(sessionId, event);
    case "stream_reset":
    case "automation_progress":
    case "automation_finished":
    case "record_told":
    case "session_created":
    case "session_activity":
    case "session_blocking_work":
    case "navigation_requested":
    case "mcp_server_changed":
    case "entity_changed":
    case "task_visibility_changed":
    case "chat_input_committed":
    case "work_changed":
    case "question_changed":
    case "task_work_changed":
    case "task_proposal_changed":
    case "focus_choice_changed":
      throw new Error(`Unexpected ${event.type} event on Session ${sessionId} stream`);
  }
}

function projectionResult(
  sessionId: string,
  event: FramedChatProjectionEvent
): SessionSyncProtocolResult {
  return {
    kind: "frame",
    frame: {
      type: "event",
      event: createSessionStreamEvent({ sessionId, event })
    }
  };
}

function validateControlIdentity({
  expectedSessionId,
  actualSessionId,
  sequence,
  type
}: {
  expectedSessionId: string;
  actualSessionId: string | undefined;
  sequence: number | undefined;
  type: string;
}): number {
  if (actualSessionId !== expectedSessionId) {
    throw new Error(`${type} belongs to ${String(actualSessionId)}, expected ${expectedSessionId}`);
  }
  if (!validCursor(sequence)) {
    throw new Error(`${type} has invalid sequence ${String(sequence)}`);
  }
  return sequence;
}

function validCursor(value: number | undefined): value is number {
  return value !== undefined && Number.isSafeInteger(value) && value >= 0;
}
