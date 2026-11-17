/** What a Vault dialog or card says when the main process could not save what was typed. */
export const SAVE_FAILED = "Arden could not save it. Try again.";

/** Why the eye in a Vault dialog did not show the saved key or password; nothing for a cancel. */
export function showSavedError(
  answer: "missing" | "no-touch-id" | "cancelled" | "failed"
): string | undefined {
  if (answer === "cancelled") return undefined;
  if (answer === "no-touch-id") return "Showing it needs Touch ID, and this Mac has none set up.";
  if (answer === "missing") return "It is no longer saved.";
  return "Arden could not read it. Try again.";
}
