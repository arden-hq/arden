import { UI_ROLE } from "@/stores/types";
import { getState } from "@/stores";

export function appendStatus(content: string): void {
  getState().appendLocalMessage({
    id: crypto.randomUUID(),
    role: UI_ROLE.status,
    content
  });
}

export function appendError(content: string): void {
  getState().appendLocalMessage({
    id: crypto.randomUUID(),
    role: UI_ROLE.error,
    content
  });
}
