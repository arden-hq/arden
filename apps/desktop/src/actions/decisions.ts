import { getState } from "@/stores";
import {
  withDecision,
  type DecisionAttempt,
  type DecisionPhase,
  DECISION_PHASE
} from "@/stores/decision-receipts";

export function tellDecision(phase: DecisionPhase, attempt: DecisionAttempt): void {
  const state = getState();
  switch (phase) {
    case DECISION_PHASE.start:
      return state.startDecision(attempt);
    case DECISION_PHASE.answered:
      return state.answerDecision(attempt);
    case DECISION_PHASE.failed:
      return state.failDecision(attempt);
  }
}

export function answerHere<T>(attempt: DecisionAttempt, post: () => Promise<T>): Promise<T> {
  return withDecision((phase) => tellDecision(phase, attempt), post);
}
