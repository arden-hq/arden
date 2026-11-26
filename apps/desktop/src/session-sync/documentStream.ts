import type { FramedChatProjectionEvent } from "@arden-hq/protocol";
import { isRunTerminalEvent } from "@arden-hq/protocol/chat";
import type { SessionRunTransition, SessionStreamEvent } from "@/session-sync/stateMachineTypes";
import { SERVER_EVENT_TYPE } from "@/lib/protocolValues/events";

export function validSequence(sequence: number): boolean {
  return Number.isSafeInteger(sequence) && sequence >= 0;
}

export function validStreamSequence(sequence: number | undefined): sequence is number {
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
