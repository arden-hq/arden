import { useCallback, useState, type ReactNode, type RefCallback } from "react";
import { useResizeObserver } from "@/lib/react/observeLayout";
import { CSS_TEXT_OVERFLOW } from "@/lib/dom/cssValues";

export function useTruncated<T extends HTMLElement>(text: string): [RefCallback<T>, boolean] {
  const [element, setElement] = useState<T | null>(null);
  const [truncated, setTruncated] = useState(false);
  useResizeObserver(
    () => [element],
    () => {
      if (element !== null) setTruncated(element.scrollWidth > element.clientWidth);
    },
    [element, text],
    { beforePaint: true, immediate: true }
  );
  const ref = useCallback((node: T | null) => setElement(node), []);
  return [ref, truncated];
}

function truncatedBox(node: Element): boolean {
  return (
    node instanceof HTMLElement &&
    node.scrollWidth > node.clientWidth &&
    getComputedStyle(node).textOverflow === CSS_TEXT_OVERFLOW.ellipsis
  );
}

export function useTruncatedWithin<T extends HTMLElement>(
  text: ReactNode
): [RefCallback<T>, string | null] {
  const [element, setElement] = useState<T | null>(null);
  const [whole, setWhole] = useState<string | null>(null);
  useResizeObserver(
    () => [element],
    () => {
      if (element === null) return;
      const found = truncatedBox(element) || [...element.querySelectorAll("*")].some(truncatedBox);
      setWhole(found ? (element.textContent ?? "") : null);
    },
    [element, text],
    { beforePaint: true, immediate: true }
  );
  const ref = useCallback((node: T | null) => setElement(node), []);
  return [ref, whole];
}
