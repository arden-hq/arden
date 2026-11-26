import { SERVER_EVENT_TYPE } from "@/lib/protocolValues/events";
import { type SessionDocument, SESSION_RUN_STATE_KIND } from "@/session-sync/stateMachineTypes";
import {
  type SessionDocumentContent,
  type SessionDocumentSelection
} from "@/session-sync/documentTypes";

export function selectSessionDocument(
  document: SessionDocument<SessionDocumentContent>
): SessionDocumentSelection {
  return {
    sessionId: document.content.sessionId,
    history: document.content.history,
    messages: document.content.history.messages,
    liveParts: document.content.liveParts,
    discardedMessageIds: document.content.discardedMessageIds,
    discardedToolCallIds: document.content.discardedToolCallIds,
    answerRetry: document.content.answerRetry,
    semanticEvents: document.content.semanticEvents,
    run: document.run,
    throughSequence: document.content.throughSequence
  };
}

export function selectReadingMessage(selection: SessionDocumentSelection): boolean {
  if (selection.run.kind !== SESSION_RUN_STATE_KIND.running) return false;
  const runId = selection.run.runId;
  return selection.semanticEvents.some(
    (event) => event.type === SERVER_EVENT_TYPE.inputTaken && event.run_id === runId
  );
}
