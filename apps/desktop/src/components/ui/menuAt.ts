import type { MouseEvent } from "react";
import type { ContextMenuPosition } from "@/components/ui/ContextMenu";

interface TriggerMenuPosition {
  under: DOMRect;
  align: "start" | "end";
  trigger: HTMLElement;
  source: MenuSource;
}

export type MenuAt = ContextMenuPosition | TriggerMenuPosition;

export const MENU_SOURCE = {
  pointer: "pointer",
  keyboard: "keyboard"
} as const;

export type MenuSource = (typeof MENU_SOURCE)[keyof typeof MENU_SOURCE];

export const MENU_TRIGGER_GAP = 4;

export function menuUnder(
  event: MouseEvent<HTMLElement>,
  align: "start" | "end"
): TriggerMenuPosition {
  const trigger = event.currentTarget;
  return {
    under: trigger.getBoundingClientRect(),
    align,
    trigger,
    source: event.detail === 0 ? MENU_SOURCE.keyboard : MENU_SOURCE.pointer
  };
}
