import { getState } from "@/stores";

export function appendStatus(content: string): void {
  getState().appendLocalMessage({
    id: crypto.randomUUID(),
    role: "status",
    content
  });
}

export function appendError(content: string): void {
  getState().appendLocalMessage({
    id: crypto.randomUUID(),
    role: "error",
    content
  });
}
