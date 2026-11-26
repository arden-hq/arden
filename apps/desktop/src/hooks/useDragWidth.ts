import { oncePerFrame } from "@/lib/dom/schedule";
import {
  useCallback,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent
} from "react";
import { readStored, removeStored, writeStored } from "@/lib/data/storage";
import { endPaneResize, startPaneResize } from "@/lib/dom/paneResizing";
import { DEFAULT_PREFS, useStore } from "@/stores";
import { useAfterLayout } from "@/lib/react/observeLayout";
import { KEY } from "@/lib/dom/keys";
import { type InlineEdge, PLACEMENT } from "@/lib/dom/placement";

export interface WidthStore {
  readonly origin: WidthStoreOrigin;
  readonly defaultWidth: number;
  read(): number | undefined;
  write(width: number): void;
  reset(): void;
}

const WIDTH_STORE_ORIGIN = { prefs: "prefs", local: "local" } as const;
type WidthStoreOrigin = (typeof WIDTH_STORE_ORIGIN)[keyof typeof WIDTH_STORE_ORIGIN];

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
  if (key === KEY.home) return limits.min;
  if (key === KEY.end) return limits.max;
  if (key !== KEY.arrowLeft && key !== KEY.arrowRight) return undefined;
  const grows = (key === KEY.arrowRight) === (edge === PLACEMENT.end);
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
    if (store.origin !== WIDTH_STORE_ORIGIN.local) return;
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
      (store.origin === WIDTH_STORE_ORIGIN.prefs ? store.read() : readWidth(element, cssVar)) ??
      store.defaultWidth,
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
      const startWidth = widthNow(element);
      const maxWidth = maxNow();
      document.body.style.cursor = "ew-resize";
      document.body.style.userSelect = "none";
      startPaneResize();
      let live = startWidth;
      const paint = () => {
        element.style.setProperty(cssVar, px(live));
        onWidth?.(live);
      };
      const frame = oncePerFrame(paint);
      const onMove = (moveEvent: MouseEvent) => {
        const dx = moveEvent.clientX - startX;
        live = clamp(edge === PLACEMENT.end ? startWidth + dx : startWidth - dx, min, maxWidth);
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
        if (keyEvent.key !== KEY.escape) return;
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
    target()?.style.setProperty(cssVar, px(store.defaultWidth));
    onWidth?.(store.defaultWidth);
    unsaved.current = undefined;
    store.reset();
  }, [cssVar, onWidth, store, target]);

  return { onMouseDown, onDoubleClick, onKeyDown, onKeyEnd, measure };
}
