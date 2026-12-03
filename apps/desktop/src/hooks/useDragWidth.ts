import { oncePerFrame } from "@/lib/dom/schedule";
import {
  useCallback,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent
} from "react";
import { readStored, removeStored, writeStored } from "@/lib/data/storage";
import { haptic } from "@/lib/desktop/haptics";
import { endPaneResize, startPaneResize } from "@/lib/dom/paneResizing";
import { DEFAULT_PREFS, useStore } from "@/stores";
import { useAfterLayout } from "@/lib/react/observeLayout";
import { type InlineEdge } from "@/lib/dom/placement";

export interface WidthStore {
  readonly origin: WidthStoreOrigin;
  readonly defaultWidth: number;
  read(): number | undefined;
  write(width: number): void;
  reset(): void;
}

type WidthStoreOrigin = "prefs" | "local";

type PrefsWidthKey = "sidebarWidth" | "browserPaneWidth";

export function prefsWidth(key: PrefsWidthKey): WidthStore {
  return {
    origin: "prefs",
    defaultWidth: DEFAULT_PREFS[key],
    read: () => useStore.getState().prefs[key],
    write: (width) => useStore.getState().setPref(key, width),
    reset: () => useStore.getState().setPref(key, DEFAULT_PREFS[key])
  };
}

export function localWidth(key: string, defaultWidth: number): WidthStore {
  return {
    origin: "local",
    defaultWidth,
    read: () =>
      readStored(key, (stored) =>
        typeof stored === "number" && Number.isFinite(stored) && stored > 0 ? stored : undefined
      ),
    write: (width) => {
      writeStored(key, width);
    },
    reset: () => {
      removeStored(key);
    }
  };
}

export interface DragWidthOptions {
  target: () => HTMLElement | null;
  cssVar: `--${string}`;
  edge: InlineEdge;
  min: number;
  max: number | (() => number);
  snap?: { points: readonly number[]; threshold: number };
  store: WidthStore;
  onWidth?: (width: number) => void;
}

const KEY_STEP_PX = 16;

const px = (width: number): string => `${width}px`;
const clamp = (width: number, min: number, max: number): number =>
  Math.max(min, Math.min(max, width));

function widthAfterKey(
  key: string,
  edge: DragWidthOptions["edge"],
  current: number,
  limits: { min: number; max: number; step: number }
): number | undefined {
  if (key === "Home") return limits.min;
  if (key === "End") return limits.max;
  if (key !== "ArrowLeft" && key !== "ArrowRight") return undefined;
  const grows = (key === "ArrowRight") === (edge === "end");
  return clamp(current + (grows ? limits.step : -limits.step), limits.min, limits.max);
}

function readWidth(element: HTMLElement, cssVar: string): number | undefined {
  const current = parseInt(getComputedStyle(element).getPropertyValue(cssVar), 10);
  return Number.isFinite(current) && current > 0 ? current : undefined;
}

function snapped(width: number, snap: DragWidthOptions["snap"]): number {
  if (!snap) return width;
  let nearest = width;
  let nearestDelta = Infinity;
  for (const point of snap.points) {
    const delta = Math.abs(width - point);
    if (delta < nearestDelta) {
      nearest = point;
      nearestDelta = delta;
    }
  }
  return nearestDelta <= snap.threshold ? nearest : width;
}

export function useDragWidth({
  target,
  cssVar,
  edge,
  min,
  max,
  snap,
  store,
  onWidth
}: DragWidthOptions): {
  onMouseDown: (event: ReactMouseEvent) => void;
  onDoubleClick: () => void;
  onKeyDown: (event: ReactKeyboardEvent) => void;
  onKeyEnd: () => void;
  measure: () => { width: number; min: number; max: number };
} {
  useAfterLayout(() => {
    if (store.origin !== "local") return;
    const restore = (): void => {
      const element = target();
      const stored = store.read();
      if (!element || stored === undefined) return;
      element.style.setProperty(
        cssVar,
        px(clamp(stored, min, typeof max === "number" ? max : max()))
      );
    };
    if (target()) restore();
    else queueMicrotask(restore);
  }, []);

  const maxNow = useCallback(() => (typeof max === "number" ? max : max()), [max]);
  const widthNow = useCallback(
    (element: HTMLElement): number =>
      (store.origin === "prefs" ? store.read() : readWidth(element, cssVar)) ?? store.defaultWidth,
    [cssVar, store]
  );
  const measure = useCallback(() => {
    const element = target();
    const upper = Math.max(min, maxNow());
    return {
      width: element ? clamp(widthNow(element), min, upper) : store.defaultWidth,
      min,
      max: upper
    };
  }, [maxNow, min, store, target, widthNow]);

  const onMouseDown = useCallback(
    (event: ReactMouseEvent) => {
      event.preventDefault();
      const element = target();
      if (!element) return;
      const startX = event.clientX;
      const maxWidth = maxNow();
      const startWidth = clamp(widthNow(element), min, maxWidth);
      document.body.style.cursor = "ew-resize";
      document.body.style.userSelect = "none";
      startPaneResize();
      let live = startWidth;
      let detent: "min" | "max" | "default" | null = null;
      if (startWidth <= min) detent = "min";
      else if (startWidth >= maxWidth) detent = "max";
      else if (Math.abs(startWidth - store.defaultWidth) <= 2) detent = "default";
      const paint = () => {
        element.style.setProperty(cssVar, px(live));
        onWidth?.(live);
      };
      const frame = oncePerFrame(paint);
      const onMove = (moveEvent: MouseEvent) => {
        const dx = moveEvent.clientX - startX;
        const previous = live;
        live = clamp(edge === "end" ? startWidth + dx : startWidth - dx, min, maxWidth);
        const crossedDefault =
          (previous < store.defaultWidth && live >= store.defaultWidth) ||
          (previous > store.defaultWidth && live <= store.defaultWidth);
        if (live <= min) {
          if (detent !== "min") {
            detent = "min";
            haptic("alignment");
          }
        } else if (live >= maxWidth) {
          if (detent !== "max") {
            detent = "max";
            haptic("alignment");
          }
        } else if (crossedDefault || Math.abs(live - store.defaultWidth) <= 2) {
          if (detent !== "default") {
            detent = "default";
            haptic("alignment");
          }
        } else {
          detent = null;
        }
        frame.request();
      };
      const end = () => {
        frame.cancel();
        document.body.style.cursor = "";
        document.body.style.userSelect = "";
        endPaneResize();
        document.removeEventListener("mousemove", onMove);
        document.removeEventListener("mouseup", onUp);
        document.removeEventListener("keydown", onKey, true);
        window.removeEventListener("blur", onUp);
      };
      const onUp = () => {
        end();
        const final = snapped(live, snap);
        element.style.setProperty(cssVar, px(final));
        onWidth?.(final);
        store.write(final);
      };
      const onKey = (keyEvent: KeyboardEvent) => {
        if (keyEvent.key !== "Escape") return;
        keyEvent.preventDefault();
        keyEvent.stopPropagation();
        end();
        element.style.setProperty(cssVar, px(startWidth));
        onWidth?.(startWidth);
      };
      document.addEventListener("mousemove", onMove);
      document.addEventListener("mouseup", onUp);
      document.addEventListener("keydown", onKey, true);
      window.addEventListener("blur", onUp);
    },
    [cssVar, edge, maxNow, min, onWidth, snap, store, target, widthNow]
  );

  const unsaved = useRef<number | undefined>(undefined);
  const onKeyEnd = useCallback(() => {
    if (unsaved.current === undefined) return;
    store.write(unsaved.current);
    unsaved.current = undefined;
  }, [store]);
  useAfterLayout(() => onKeyEnd, [onKeyEnd]);
  const onKeyDown = useCallback(
    (event: ReactKeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const element = target();
      if (!element) return;
      const upper = Math.max(min, maxNow());
      const current = clamp(unsaved.current ?? widthNow(element), min, upper);
      const next = widthAfterKey(event.key, edge, current, {
        min,
        max: upper,
        step: KEY_STEP_PX
      });
      if (next === undefined) return;
      event.preventDefault();
      if (next === current) return;
      element.style.setProperty(cssVar, px(next));
      onWidth?.(next);
      unsaved.current = next;
    },
    [cssVar, edge, maxNow, min, onWidth, target, widthNow]
  );

  const onDoubleClick = useCallback(() => {
    haptic("alignment");
    target()?.style.setProperty(cssVar, px(store.defaultWidth));
    onWidth?.(store.defaultWidth);
    unsaved.current = undefined;
    store.reset();
  }, [cssVar, onWidth, store, target]);

  return { onMouseDown, onDoubleClick, onKeyDown, onKeyEnd, measure };
}
