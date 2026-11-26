import type { KeyboardEvent } from "react";
import { KEY } from "@/lib/dom/keys";

export function radioGroupKeyDown(
  e: KeyboardEvent<HTMLElement>,
  value: string,
  onChange: (v: string) => void
): void {
  if (!["ArrowDown", "ArrowUp", "ArrowRight", "ArrowLeft", "Home", "End"].includes(e.key)) return;
  const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]'));
  if (items.length === 0) return;
  e.preventDefault();
  const current = items.indexOf(e.target as HTMLElement);
  const idx = current === -1 ? 0 : current;
  let next = idx;
  if (["ArrowDown", "ArrowRight"].includes(e.key)) next = (idx + 1) % items.length;
  else if (["ArrowUp", "ArrowLeft"].includes(e.key)) next = (idx - 1 + items.length) % items.length;
  else if (e.key === KEY.home) next = 0;
  else if (e.key === KEY.end) next = items.length - 1;
  const target = items[next];
  if (target === undefined) return;
  target.focus();
  const v = target.getAttribute("data-value");
  if (v && v !== value) onChange(v);
}
