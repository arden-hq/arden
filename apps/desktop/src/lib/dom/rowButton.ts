import type { KeyboardEvent } from "react";

const PRESS_KEYS: readonly string[] = ["Enter", " "];

export function activatesRow(
  event: KeyboardEvent<HTMLElement>,
  keys: readonly string[] = PRESS_KEYS
): boolean {
  return event.target === event.currentTarget && keys.includes(event.key);
}

export function pressableRow(
  onKeyDown: ((event: KeyboardEvent<HTMLElement>) => void) | undefined,
  keys: readonly string[] = PRESS_KEYS
): {
  role: "button";
  tabIndex: 0;
  onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
} {
  return {
    role: "button",
    tabIndex: 0,
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      if (activatesRow(event, keys)) {
        event.preventDefault();
        event.currentTarget.click();
        return;
      }
      onKeyDown?.(event);
    }
  };
}
