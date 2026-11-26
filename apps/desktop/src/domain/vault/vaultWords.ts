export const SAVE_FAILED = "Arden could not save it. Try again.";

const ANSWER = {
  missing: "missing",
  noTouchId: "no-touch-id",
  cancelled: "cancelled",
  failed: "failed"
} as const;
type Answer = (typeof ANSWER)[keyof typeof ANSWER];

export function showSavedError(answer: Answer): string | undefined {
  if (answer === ANSWER.cancelled) return undefined;
  if (answer === ANSWER.noTouchId)
    return "Showing it needs Touch ID, and this Mac has none set up.";
  if (answer === ANSWER.missing) return "It is no longer saved.";
  return "Arden could not read it. Try again.";
}
