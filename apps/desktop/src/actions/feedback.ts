const FEEDBACK_EVENT = "arden:feedback";

export function openFeedback(): void {
  window.dispatchEvent(new Event(FEEDBACK_EVENT));
}
