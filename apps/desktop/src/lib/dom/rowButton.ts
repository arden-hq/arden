import type { KeyboardEvent } from "react";

export function activatesRow(event: KeyboardEvent<HTMLElement>): boolean {
  return event.target === event.currentTarget && (event.key === "Enter" || event.key === " ");
}
