import { useInsertionEffect, useRef, type RefObject } from "react";
import { useEventListener } from "@/lib/react/useEventListener";
import { useFocusWhen } from "@/lib/react/useFocusWhen";
import { KEY } from "@/lib/dom/keys";

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "textarea:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "[tabindex]:not([tabindex='-1'])"
].join(",");

export function useFocusTrap(ref: RefObject<HTMLElement | null>, active: boolean): void {
  const restoreTarget = useRef<HTMLElement | null>(null);
  const wasActive = useRef(false);

  useInsertionEffect(() => {
    if (active && !wasActive.current) {
      const current = document.activeElement;
      restoreTarget.current = current instanceof HTMLElement ? current : null;
    }
    wasActive.current = active;
  }, [active]);

  useFocusWhen(
    active,
    () => {
      const node = ref.current;
      if (!node) return;
      const restoreTo = restoreTarget.current;

      if (!node.contains(document.activeElement)) {
        const first = node.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
        (first ?? node).focus();
      }

      return () => {
        const current = document.activeElement;
        const ours = current === null || current === document.body || node.contains(current);
        if (ours && restoreTo && document.contains(restoreTo)) restoreTo.focus();
      };
    },
    { restartOn: [ref] }
  );

  useEventListener(
    ref,
    "keydown",
    (e) => {
      const node = ref.current;
      if (!node || e.key !== KEY.tab) return;
      const focusable = Array.from(node.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
        (el) => el.offsetParent !== null
      );
      if (focusable.length === 0) {
        e.preventDefault();
        node.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (first === undefined || last === undefined) return;
      const current = document.activeElement;
      if (e.shiftKey) {
        if (current === first || !node.contains(current)) {
          e.preventDefault();
          last.focus();
        }
      } else if (current === last || !node.contains(current)) {
        e.preventDefault();
        first.focus();
      }
    },
    { enabled: active }
  );
}
