import { useCallback, useState, type ReactNode, type RefCallback } from "react";
import { useResizeObserver } from "@/lib/react/observeLayout";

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
    getComputedStyle(node).textOverflow === "ellipsis"
  );
}

export function truncatedTextWithin(element: HTMLElement | null): string | null {
  if (element === null) return null;
  if (truncatedBox(element)) return element.textContent ?? "";
  if (element.childElementCount === 0) return null;
  for (const child of element.querySelectorAll("*")) {
    if (truncatedBox(child)) return element.textContent ?? "";
  }
  return null;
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
      setWhole(truncatedTextWithin(element));
    },
    [element, text],
    { beforePaint: true, immediate: true }
  );
  const ref = useCallback((node: T | null) => setElement(node), []);
  return [ref, whole];
}
