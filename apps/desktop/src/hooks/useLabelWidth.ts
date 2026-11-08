import { useCallback, useLayoutEffect, useRef, type RefObject } from "react";
import { MOTION } from "@/lib/motion/tokens";
import { reduceMotion } from "@/lib/motion/reduceMotion";

function labelText(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? "";
  if (
    node instanceof HTMLElement &&
    (node.dataset.leaving !== undefined || node.getAttribute("aria-hidden") === "true")
  )
    return "";
  let out = "";
  for (const child of node.childNodes) out += labelText(child);
  return out;
}

export function useLabelWidth<T extends HTMLElement>(animate = true): RefObject<T | null> {
  const element = useRef<T | null>(null);
  const text = useRef<string | null>(null);
  const settled = useRef(0);
  const swapping = useRef<{ hold: number; done: number } | null>(null);

  const stop = useCallback(() => {
    const active = swapping.current;
    if (active === null) return;
    window.clearTimeout(active.hold);
    window.clearTimeout(active.done);
    swapping.current = null;
  }, []);

  const finish = useCallback(() => {
    const el = element.current;
    stop();
    if (el === null) return;
    el.style.width = "";
    el.style.transition = "";
    settled.current = el.getBoundingClientRect().width;
  }, [stop]);

  useLayoutEffect(() => {
    const el = element.current;
    if (el === null) return;
    if (!animate) {
      text.current = null;
      if (swapping.current !== null) finish();
      return;
    }
    const now = labelText(el);
    const before = text.current;
    text.current = now;
    if (before === null || before === now) return;
    if (reduceMotion()) {
      finish();
      return;
    }
    const from = swapping.current === null ? settled.current : el.getBoundingClientRect().width;
    finish();
    const to = el.getBoundingClientRect().width;
    settled.current = to;
    if (from === 0 || Math.abs(from - to) < 1) return;
    el.style.transition = "none";
    el.style.width = `${from}px`;
    const hold = window.setTimeout(() => {
      el.style.transition = `width ${MOTION.base}s var(--smooth-out)`;
      el.style.width = `${to}px`;
    }, MOTION.snap * 1000);
    const done = window.setTimeout(finish, (MOTION.snap + MOTION.base) * 1000 + 50);
    swapping.current = { hold, done };
  });

  useLayoutEffect(() => {
    const el = element.current;
    if (el === null || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      if (swapping.current !== null) return;
      const entry = entries[0];
      if (entry) settled.current = entry.borderBoxSize[0]?.inlineSize ?? el.offsetWidth;
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
      stop();
    };
  }, [stop]);
  return element;
}
