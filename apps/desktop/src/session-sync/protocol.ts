import type { ValueTable } from "@/lib/valueTable";
import type { FramedChatProjectionEvent } from "@arden-hq/protocol";
import { chatDecoders } from "@arden-hq/protocol/chat";
import { createSessionDocument, createSessionStreamEvent } from "@/session-sync/document";
import { type SessionDocumentContent } from "@/session-sync/documentTypes";
import type { SessionSyncTransportFrame } from "@/session-sync/runtimeTypes";
import { SERVER_EVENT_TYPE } from "@/lib/protocolValues/events";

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

export const SESSION_SYNC_PROTOCOL_RESULT_KIND: ValueTable<SessionSyncProtocolResult["kind"]> = {
  frame: "frame",
  ignored: "ignored"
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
    case SERVER_EVENT_TYPE.streamSnapshot: {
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
    case SERVER_EVENT_TYPE.streamLive:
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
    case SERVER_EVENT_TYPE.streamOverflow:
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
    case SERVER_EVENT_TYPE.transcriptChanged:
      const sequence = validateControlIdentity({
        expectedSessionId: sessionId,
        actualSessionId: event.session_id,
        sequence: event.seq,
        type: event.type
      });
      return { kind: "frame", frame: { type: "invalidate", sequence } };
    case SERVER_EVENT_TYPE.streamKeepalive:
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
    case SERVER_EVENT_TYPE.RUN_STARTED:
    case SERVER_EVENT_TYPE.sessionUpdated:
    case SERVER_EVENT_TYPE.RUN_FINISHED:
    case SERVER_EVENT_TYPE.runCancelled:
    case SERVER_EVENT_TYPE.RUN_ERROR:
    case SERVER_EVENT_TYPE.tokenUsage:
    case SERVER_EVENT_TYPE.thinking:
    case SERVER_EVENT_TYPE.inputTaken:
    case SERVER_EVENT_TYPE.runActivity:
    case SERVER_EVENT_TYPE.streamRetry:
    case SERVER_EVENT_TYPE.TEXT_MESSAGE_START:
    case SERVER_EVENT_TYPE.TEXT_MESSAGE_CONTENT:
    case SERVER_EVENT_TYPE.TEXT_MESSAGE_END:
    case SERVER_EVENT_TYPE.TEXT_MESSAGE_PHASE:
    case SERVER_EVENT_TYPE.TOOL_CALL_START:
    case SERVER_EVENT_TYPE.TOOL_CALL_ARGS:
    case SERVER_EVENT_TYPE.TOOL_CALL_OUTPUT_DELTA:
    case SERVER_EVENT_TYPE.TOOL_CALL_PROGRESS:
    case SERVER_EVENT_TYPE.TOOL_CALL_WAITING:
    case SERVER_EVENT_TYPE.TOOL_CALL_END:
    case SERVER_EVENT_TYPE.TOOL_CALL_RESULT:
    case SERVER_EVENT_TYPE.REASONING_MESSAGE_START:
    case SERVER_EVENT_TYPE.REASONING_MESSAGE_CONTENT:
    case SERVER_EVENT_TYPE.REASONING_MESSAGE_END:
    case SERVER_EVENT_TYPE.modelResponseReset:
    case SERVER_EVENT_TYPE.finalTextSuperseded:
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
      return projectionResult(sessionId, event);
    case SERVER_EVENT_TYPE.streamReset:
    case SERVER_EVENT_TYPE.automationProgress:
    case SERVER_EVENT_TYPE.automationFinished:
    case SERVER_EVENT_TYPE.recordTold:
    case SERVER_EVENT_TYPE.sessionCreated:
    case SERVER_EVENT_TYPE.sessionActivity:
    case SERVER_EVENT_TYPE.sessionBlockingWork:
    case SERVER_EVENT_TYPE.navigationRequested:
    case SERVER_EVENT_TYPE.mcpServerChanged:
    case SERVER_EVENT_TYPE.entityChanged:
    case SERVER_EVENT_TYPE.taskVisibilityChanged:
    case SERVER_EVENT_TYPE.chatInputCommitted:
    case SERVER_EVENT_TYPE.workChanged:
    case SERVER_EVENT_TYPE.questionChanged:
    case SERVER_EVENT_TYPE.taskWorkChanged:
    case SERVER_EVENT_TYPE.taskProposalChanged:
    case SERVER_EVENT_TYPE.focusChoiceChanged:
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
