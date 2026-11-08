import { useState, type KeyboardEvent, type MouseEvent } from "react";
import type { ContextMenuPosition } from "@/components/ui/ContextMenu";

export function isMenuKey(event: Pick<KeyboardEvent, "key" | "shiftKey">): boolean {
  return event.key === "ContextMenu" || (event.shiftKey && event.key === "F10");
}

export function menuAtRow(trigger: HTMLElement): ContextMenuPosition {
  const rect = trigger.getBoundingClientRect();
  return { x: rect.left + 12, y: rect.bottom - 4, trigger, source: "keyboard" };
}

export function menuAtPointer(
  event: MouseEvent<HTMLElement>,
  trigger: HTMLElement = event.currentTarget
): ContextMenuPosition {
  return { x: event.clientX, y: event.clientY, trigger, source: "pointer" };
}

export function rowMenuTriggers(open: (at: ContextMenuPosition) => void): {
  onContextMenu: (event: MouseEvent<HTMLElement>) => void;
  onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
} {
  return {
    onContextMenu: (event: MouseEvent<HTMLElement>) => {
      event.preventDefault();
      open(menuAtPointer(event));
    },
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      if (!isMenuKey(event)) return;
      event.preventDefault();
      open(menuAtRow(event.currentTarget));
    }
  };
}

export function useRowMenu(): {
  position: ContextMenuPosition | null;
  close: () => void;
  triggers: ReturnType<typeof rowMenuTriggers>;
} {
  const [position, setPosition] = useState<ContextMenuPosition | null>(null);
  return { position, close: () => setPosition(null), triggers: rowMenuTriggers(setPosition) };
}
