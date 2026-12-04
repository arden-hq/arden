import { afterFrames, type Cancel } from "@/lib/dom/schedule";
import { useRef, useState, type RefObject } from "react";
import { useEventListener } from "@/lib/react/useEventListener";
import { useAfterLayout, useMutationObserver, useResizeObserver } from "@/lib/react/observeLayout";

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

  const frame = useRef<Cancel | undefined>(undefined);
  const measureFrame = useRef<Cancel | undefined>(undefined);
  const session = useRef<object | null>(null);
  const tracking = value !== undefined;
  const reset = () => {
    frame.current?.();
    frame.current = undefined;
    measureFrame.current?.();
    measureFrame.current = undefined;
    hasMeasured.current = false;
    setGeometry(undefined);
    setReady(false);
  };
  const measure = () => {
    const container = containerRef.current;
    const current = session.current;
    if (current === null || !container || value === undefined) return;
    const choices = container.querySelectorAll<HTMLElement>("[data-selection-value]");
    const target = [...choices].find((choice) => choice.dataset.selectionValue === value);
    if (!target || !container.getClientRects().length || !target.getClientRects().length) {
      reset();
      return;
    }
    const offset = offsetWithin(target, container);
    const next = { ...offset, width: target.offsetWidth, height: target.offsetHeight };
    setGeometry((previous) => (sameGeometry(previous, next) ? previous : next));
    if (hasMeasured.current) return;
    hasMeasured.current = true;
    frame.current = afterFrames(1, () => {
      frame.current = undefined;
      if (session.current === current) setReady(true);
    });
  };
  const scheduleMeasure = () => {
    if (measureFrame.current !== undefined) return;
    if (typeof requestAnimationFrame !== "function") {
      measure();
      return;
    }
    measureFrame.current = afterFrames(1, () => {
      measureFrame.current = undefined;
      measure();
    });
  };
  const deps = [containerRef, value, kind];
  useAfterLayout(() => {
    if (!containerRef.current || value === undefined) {
      reset();
      return;
    }
    const current = {};
    session.current = current;
    void document.fonts?.ready.then(() => {
      if (session.current === current) measure();
    });
    return () => {
      session.current = null;
      if (measureFrame.current !== undefined) {
        measureFrame.current();
        measureFrame.current = undefined;
      }
      if (frame.current !== undefined) {
        frame.current();
        frame.current = undefined;
        hasMeasured.current = false;
      }
    };
  }, deps);
  const observeChoices = useResizeObserver(
    () => {
      const container = containerRef.current;
      return container
        ? [container, ...container.querySelectorAll<HTMLElement>("[data-selection-value]")]
        : [];
    },
    measure,
    deps,
    { enabled: tracking, beforePaint: true, immediate: true }
  );
  useMutationObserver(
    containerRef,
    (records) => {
      const layoutChanged = records.some(
        (record) =>
          !(record.target instanceof Element) ||
          record.target.closest("[data-tab-indicator]") === null
      );
      if (layoutChanged) observeChoices();
    },
    {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["data-selection-value", "class", "hidden", "style", "inert"]
    },
    deps,
    { enabled: tracking, beforePaint: true }
  );
  useMutationObserver(
    () => {
      const chain: HTMLElement[] = [];
      for (let node: HTMLElement | null = containerRef.current; node; node = node.parentElement)
        chain.push(node);
      return chain;
    },
    scheduleMeasure,
    { attributes: true, attributeFilter: ["class", "style", "hidden", "inert"] },
    deps,
    { enabled: tracking, beforePaint: true }
  );
  useEventListener(window, "resize", measure, { enabled: tracking, beforePaint: true });
  useEventListener(document.fonts, "loadingdone", measure, {
    enabled: tracking,
    beforePaint: true
  });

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
