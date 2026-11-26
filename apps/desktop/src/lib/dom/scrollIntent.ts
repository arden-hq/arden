import { KEY } from "@/lib/dom/keys";
import { CSS_OVERSCROLL_BEHAVIOR } from "@/lib/dom/cssValues";
export const SCROLL_INTENT_DIRECTION = {
  end: "end",
  down: "down",
  up: "up"
} as const;

type Direction = typeof SCROLL_INTENT_DIRECTION;

export const SCROLL_INTENT_KIND = {
  key: "key",
  selection: "selection",
  wheel: "wheel",
  touch: "touch",
  pointer: "pointer"
} as const;

type Kind = typeof SCROLL_INTENT_KIND;

export type ScrollIntent =
  | { readonly kind: Kind["wheel"] | Kind["touch"]; readonly direction: Direction["up" | "down"] }
  | { readonly kind: Kind["key"]; readonly direction: Direction["up" | "down" | "end"] }
  | { readonly kind: Kind["pointer"] | Kind["selection"] };

const SCROLL_KEYS = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "]);

export function observeScrollIntent({
  element,
  onIntent
}: {
  readonly element: HTMLElement;
  readonly onIntent: (intent: ScrollIntent) => void;
}): () => void {
  const wheel = (event: WheelEvent) => {
    if (
      event.defaultPrevented ||
      event.deltaY === 0 ||
      !reaches(element, event.target, event.deltaY)
    )
      return;
    onIntent({ kind: "wheel", direction: event.deltaY < 0 ? "up" : "down" });
  };
  const pointer = (event: PointerEvent) => {
    if (!event.defaultPrevented && event.target === element) onIntent({ kind: "pointer" });
  };
  const key = (event: KeyboardEvent) => {
    const target = event.target;
    if (event.defaultPrevented || event.isComposing || !SCROLL_KEYS.has(event.key)) return;
    if (!(target instanceof HTMLElement) || !element.contains(target)) return;
    if (target.isContentEditable || target.closest("input, textarea, select")) return;
    if (
      event.key === KEY.space &&
      target.closest(
        "button, summary, [role=button], [role=checkbox], [role=switch], [role=tab], [role=menuitem]"
      )
    )
      return;
    if (
      target.closest(
        "[role=slider], [role=tab], [role=tablist], [role=listbox], [role=combobox], [role=menu], [role=grid], [role=tree], [role=spinbutton], [role=radiogroup]"
      )
    )
      return;
    const down =
      event.key === KEY.end ||
      event.key === KEY.arrowDown ||
      event.key === KEY.pageDown ||
      (event.key === KEY.space && !event.shiftKey);
    if (!reaches(element, target, down ? 1 : -1)) return;
    if (event.key === KEY.end) onIntent({ kind: "key", direction: "end" });
    else onIntent({ kind: "key", direction: down ? "down" : "up" });
  };
  let touchY: number | undefined;
  const touchStart = (event: TouchEvent) => {
    touchY = event.touches[0]?.clientY;
  };
  const touchMove = (event: TouchEvent) => {
    const next = event.touches[0]?.clientY;
    const previous = touchY;
    touchY = next;
    if (event.defaultPrevented || previous === undefined || next === undefined) return;
    const delta = previous - next;
    if (delta !== 0 && reaches(element, event.target, delta))
      onIntent({ kind: "touch", direction: delta < 0 ? "up" : "down" });
  };
  const selection = () => {
    const selected = document.getSelection();
    if (
      selected &&
      !selected.isCollapsed &&
      selected.anchorNode &&
      element.contains(selected.anchorNode)
    )
      onIntent({ kind: "selection" });
  };
  element.addEventListener("wheel", wheel, { passive: true });
  element.addEventListener("pointerdown", pointer, { passive: true });
  element.addEventListener("keydown", key);
  element.addEventListener("touchstart", touchStart, { passive: true });
  element.addEventListener("touchmove", touchMove, { passive: true });
  document.addEventListener("selectionchange", selection);
  return () => {
    element.removeEventListener("wheel", wheel);
    element.removeEventListener("pointerdown", pointer);
    element.removeEventListener("keydown", key);
    element.removeEventListener("touchstart", touchStart);
    element.removeEventListener("touchmove", touchMove);
    document.removeEventListener("selectionchange", selection);
  };
}

function reaches(root: HTMLElement, target: EventTarget | null, delta: number): boolean {
  if (!(target instanceof Element) || !root.contains(target)) return false;
  for (let node = target; node !== root;) {
    if (node instanceof HTMLElement && node.scrollHeight > node.clientHeight) {
      const style = getComputedStyle(node);
      if (/(auto|scroll|overlay)/.test(style.overflowY)) {
        const remaining = node.scrollHeight - node.clientHeight - node.scrollTop;
        if ((delta < 0 && node.scrollTop > 0) || (delta > 0 && remaining > 1)) return false;
        if (
          style.overscrollBehaviorY === CSS_OVERSCROLL_BEHAVIOR.contain ||
          style.overscrollBehaviorY === CSS_OVERSCROLL_BEHAVIOR.none
        )
          return false;
      }
    }
    const parent = node.parentElement;
    if (!parent) return false;
    node = parent;
  }
  return true;
}
