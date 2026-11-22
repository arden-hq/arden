import { getState } from "@/stores";
import { withDecision, type DecisionAttempt, type DecisionPhase } from "@/stores/decision-receipts";

export function tellDecision(phase: DecisionPhase, attempt: DecisionAttempt): void {
  const state = getState();
  switch (phase) {
    case "start":
      return state.startDecision(attempt);
    case "answered":
      return state.answerDecision(attempt);
    case "failed":
      return state.failDecision(attempt);
  }
}

export function answerHere<T>(attempt: DecisionAttempt, post: () => Promise<T>): Promise<T> {
  return withDecision((phase) => tellDecision(phase, attempt), post);
}
