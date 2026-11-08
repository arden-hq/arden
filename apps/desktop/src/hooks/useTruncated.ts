import { useCallback, useLayoutEffect, useState, type ReactNode, type RefCallback } from "react";

export function useTruncated<T extends HTMLElement>(text: string): [RefCallback<T>, boolean] {
  const [element, setElement] = useState<T | null>(null);
  const [truncated, setTruncated] = useState(false);
  useLayoutEffect(() => {
    if (element === null) return;
    const read = () => setTruncated(element.scrollWidth > element.clientWidth);
    read();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(read);
    observer.observe(element);
    return () => observer.disconnect();
  }, [element, text]);
  const ref = useCallback((node: T | null) => setElement(node), []);
  return [ref, truncated];
}

export function useTruncatedWithin<T extends HTMLElement>(
  text: ReactNode
): [RefCallback<T>, string | null] {
  const [element, setElement] = useState<T | null>(null);
  const [whole, setWhole] = useState<string | null>(null);
  useLayoutEffect(() => {
    if (element === null) return;
    const cut = (node: Element) =>
      node instanceof HTMLElement &&
      node.scrollWidth > node.clientWidth &&
      getComputedStyle(node).textOverflow === "ellipsis";
    const read = () => {
      const found = cut(element) || [...element.querySelectorAll("*")].some(cut);
      setWhole(found ? (element.textContent ?? "") : null);
    };
    read();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(read);
    observer.observe(element);
    return () => observer.disconnect();
  }, [element, text]);
  const ref = useCallback((node: T | null) => setElement(node), []);
  return [ref, whole];
}
