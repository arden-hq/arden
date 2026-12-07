import { getState } from "@/stores";
import { errorRow, statusRow } from "@/stores/ui-message";

export function appendStatus(content: string): void {
  getState().appendLocalMessage(statusRow({ id: crypto.randomUUID(), content }));
}

export function appendError(content: string): void {
  getState().appendLocalMessage(
    errorRow({ id: crypto.randomUUID(), content, detail: null, retryable: true })
  );
}
