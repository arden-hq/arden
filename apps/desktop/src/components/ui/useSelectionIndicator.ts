import { useLayoutEffect, useRef, useState, type RefObject } from "react";

export type SelectionKind = "segmented" | "sidebar" | "instruments";

export interface SelectionGeometry {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function useSelectionIndicator({
  containerRef,
  value,
  kind
}: {
  containerRef: RefObject<HTMLDivElement | null>;
  value: string | undefined;
  kind: SelectionKind;
}): { geometry: SelectionGeometry | undefined; ready: boolean } {
  const [geometry, setGeometry] = useState<SelectionGeometry>();
  const [ready, setReady] = useState(false);
  const hasMeasured = useRef(false);

  useLayoutEffect(() => {
    const container = containerRef.current;
    let frame: number | undefined;
    let disposed = false;
    const reset = () => {
      if (frame !== undefined) window.cancelAnimationFrame(frame);
      frame = undefined;
      hasMeasured.current = false;
      setGeometry(undefined);
      setReady(false);
    };
    if (!container || value === undefined) {
      reset();
      return;
    }

    const measure = () => {
      if (disposed) return;
      const choices = container.querySelectorAll<HTMLElement>("[data-selection-value]");
      const target = [...choices].find((choice) => choice.dataset.selectionValue === value);
      if (!target || !container.getClientRects().length || !target.getClientRects().length) {
        reset();
        return;
      }
      const offset = offsetWithin(target, container);
      const next = { ...offset, width: target.offsetWidth, height: target.offsetHeight };
      setGeometry((current) => (sameGeometry(current, next) ? current : next));
      if (hasMeasured.current) return;
      hasMeasured.current = true;
      frame = window.requestAnimationFrame(() => {
        frame = undefined;
        if (!disposed) setReady(true);
      });
    };
    const observer =
      typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
    const observeChoices = () => {
      observer?.disconnect();
      observer?.observe(container);
      for (const choice of container.querySelectorAll<HTMLElement>("[data-selection-value]"))
        observer?.observe(choice);
      measure();
    };
    observeChoices();
    const contents = new MutationObserver((records) => {
      const layoutChanged = records.some(
        (record) =>
          !(record.target instanceof Element) ||
          record.target.closest("[data-tab-indicator]") === null
      );
      if (layoutChanged) observeChoices();
    });
    contents.observe(container, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["data-selection-value", "class", "hidden", "style", "inert"]
    });
    const visibility = new MutationObserver(measure);
    for (let node: HTMLElement | null = container; node; node = node.parentElement)
      visibility.observe(node, {
        attributes: true,
        attributeFilter: ["class", "style", "hidden", "inert"]
      });
    window.addEventListener("resize", measure);
    document.fonts?.addEventListener("loadingdone", measure);
    void document.fonts?.ready.then(measure);
    return () => {
      disposed = true;
      if (frame !== undefined) {
        window.cancelAnimationFrame(frame);
        hasMeasured.current = false;
      }
      observer?.disconnect();
      contents.disconnect();
      visibility.disconnect();
      window.removeEventListener("resize", measure);
      document.fonts?.removeEventListener("loadingdone", measure);
    };
  }, [containerRef, value, kind]);

  return { geometry, ready };
}

function sameGeometry(left: SelectionGeometry | undefined, right: SelectionGeometry): boolean {
  return (
    left !== undefined &&
    left.x === right.x &&
    left.y === right.y &&
    left.width === right.width &&
    left.height === right.height
  );
}

function offsetWithin(target: HTMLElement, container: HTMLElement): { x: number; y: number } {
  let x = 0;
  let y = 0;
  for (
    let node: Element | null = target;
    node instanceof HTMLElement && node !== container;
    node = node.offsetParent
  ) {
    x += node.offsetLeft;
    y += node.offsetTop;
  }
  return { x, y };
}
