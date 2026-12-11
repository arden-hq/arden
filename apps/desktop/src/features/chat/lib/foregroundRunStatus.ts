import { UI_ROLE } from "@/stores/message-types";
import type { State, UiMessage } from "@/stores";
import { approvalsAwaitingDecision } from "@/stores/decision-receipts";

export function selectForegroundApprovalCount(state: State): number {
  if (!state.running || !state.currentRunId) return 0;
  return approvalsAwaitingDecision(state.pendingApprovals, state.decisionReceipts).filter(
    (approval) => {
      if (approval.sessionId && approval.sessionId !== state.currentSessionId) return false;
      return approval.runId === state.currentRunId;
    }
  ).length;
}

export function selectForegroundThinking(state: State): boolean {
  if (!state.running || state.currentTurnId === null) return false;
  for (let index = state.order.length - 1; index >= 0; index -= 1) {
    const message = state.messages.get(state.order[index] ?? "");
    if (message === undefined || message.turnId !== state.currentTurnId) return false;
    if (message.role === UI_ROLE.assistant && message.content.trim().length === 0) continue;
    if (message.role === UI_ROLE.reasoning) {
      return message.turn !== null && message.turn.endedAt === null;
    }
    return false;
  }
  return false;
}

export function selectForegroundConnectionLabel(state: State): string | null {
  if (!state.running || !state.currentRunId) return null;
  return (
    state.pendingConnections.find((connection) => connection.runId === state.currentRunId)?.label ??
    null
  );
}

export function isAnsweringMessage(message: UiMessage | undefined): boolean {
  return (
    message?.role === UI_ROLE.assistant &&
    message.content.trim().length > 0 &&
    message.assistantPhase !== "commentary" &&
    (message.turn?.endedAt == null || message.assistantPhase === "final_answer")
  );
}
