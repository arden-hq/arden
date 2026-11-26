import { useState, type KeyboardEvent, type MouseEvent } from "react";
import type { ContextMenuPosition } from "@/components/ui/ContextMenu";
import { MENU_SOURCE } from "@/components/ui/menuAt";

const MENU_KEY = { contextMenu: "ContextMenu", f10: "F10" } as const;

type MenuKey = (typeof MENU_KEY)[keyof typeof MENU_KEY];

const menuKeyOf = (key: string): MenuKey | undefined =>
  Object.values(MENU_KEY).find((known) => known === key);

export function isMenuKey(event: Pick<KeyboardEvent, "key" | "shiftKey">): boolean {
  const key = menuKeyOf(event.key);
  return key === MENU_KEY.contextMenu || (event.shiftKey && key === MENU_KEY.f10);
}

export function menuAtRow(trigger: HTMLElement): ContextMenuPosition {
  const rect = trigger.getBoundingClientRect();
  return { x: rect.left + 12, y: rect.bottom - 4, trigger, source: MENU_SOURCE.keyboard };
}

export function menuAtPointer(
  event: MouseEvent<HTMLElement>,
  trigger: HTMLElement = event.currentTarget
): ContextMenuPosition {
  return { x: event.clientX, y: event.clientY, trigger, source: MENU_SOURCE.pointer };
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
