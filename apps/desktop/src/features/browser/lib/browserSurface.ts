import { useMemo, useState, useSyncExternalStore, type RefObject } from "react";
import { browserBridge } from "@/lib/desktop/bridge";
import { useOverlapsRect, type OverlayRect } from "@/lib/dom/overlayFootprint";
import { useAfterLayout } from "@/lib/react/observeLayout";
import { useEventListener } from "@/lib/react/useEventListener";
import { useMirror } from "@/lib/react/useMirror";
import { useTimeout } from "@/lib/react/useTimeout";
import { useVisibilityPoll } from "@/lib/react/useVisibilityPoll";

const KNOWN_SCHEME = /^(https?|file|about):/i;
const LOCAL_HOST = /^(localhost|[^.]+(\.[^.]+)*\.localhost)$/i;
const DOMAIN_LABEL = /^(?!-)[\p{L}\p{N}-]{1,63}(?<!-)$/u;
const TOP_LEVEL = /^(\p{L}{2,63}|xn--[a-z0-9-]{1,59})$/iu;

const isIpv4 = (host: string): boolean => {
  const parts = host.split(".");
  return parts.length === 4 && parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255);
};

function hostOf(text: string): string | undefined {
  const authority = text.split(/[/?#]/, 1)[0] ?? "";
  const host = /^(\[[0-9a-f:.]+\]|[^:[\]]+)(?::(\d{1,5}))?$/i.exec(authority)?.[1];
  if (host === undefined) return undefined;
  if (host.startsWith("[") || LOCAL_HOST.test(host) || isIpv4(host)) return host;
  const labels = host.replace(/\.$/, "").split(".");
  if (labels.length < 2 || !TOP_LEVEL.test(labels.at(-1) ?? "")) return undefined;
  return labels.every((label) => DOMAIN_LABEL.test(label)) ? host : undefined;
}

const searchUrl = (query: string) => `https://www.google.com/search?q=${encodeURIComponent(query)}`;

export function addressTarget(input: string): string | undefined {
  const text = input.trim();
  if (text === "") return undefined;
  if (/\s/.test(text)) return searchUrl(text);
  if (KNOWN_SCHEME.test(text)) return text;
  const host = hostOf(text);
  if (host === undefined) return searchUrl(text);
  return LOCAL_HOST.test(host) || isIpv4(host) || host.startsWith("[")
    ? `http://${text}`
    : `https://${text}`;
}

export function readCursorTheme(): BrowserCursorTheme {
  const probe = document.createElement("span");
  probe.className = "badge";
  probe.dataset["tone"] = "accent";
  probe.dataset["size"] = "xs";
  probe.dataset["shape"] = "pill";
  probe.dataset["variant"] = "filled";
  probe.style.visibility = "hidden";
  document.body.append(probe);
  const tag = getComputedStyle(probe);
  const theme = {
    accent: tag.backgroundColor,
    onAccent: tag.color,
    foreground: getComputedStyle(document.documentElement)
      .getPropertyValue("--media-foreground")
      .trim(),
    font: tag.font,
    padding: tag.padding
  };
  probe.remove();
  return theme;
}

export const sameCursorTheme = (a: BrowserCursorTheme | null, b: BrowserCursorTheme): boolean =>
  a !== null &&
  a.accent === b.accent &&
  a.onAccent === b.onAccent &&
  a.foreground === b.foreground &&
  a.font === b.font &&
  a.padding === b.padding;

export async function shrinkImage(src: string, width: number): Promise<string | null> {
  const image = new Image();
  image.src = src;
  try {
    await image.decode();
  } catch {
    return null;
  }
  if (image.naturalWidth === 0) return null;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = Math.max(1, Math.round((width * image.naturalHeight) / image.naturalWidth));
  const context = canvas.getContext("2d");
  if (!context) return null;
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", 0.5);
}

interface ViewportRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type ViewportSurface = "pane";

export interface Placement {
  tabRef: string;
  rect: ViewportRect;
  radius?: number;
  scale?: number;
}

export interface Placed {
  surface: ViewportSurface;
  tabRef: string;
  rect: ViewportRect;
  radius: number;
  scale: number;
}

const placements = new Map<ViewportSurface, Placement>();
const placementListeners = new Set<() => void>();
let placementSnapshot: readonly Placed[] = [];

function publishPlacements(): void {
  placementSnapshot = [...placements].map(([surface, placement]) => ({
    surface,
    tabRef: placement.tabRef,
    rect: placement.rect,
    radius: placement.radius ?? 0,
    scale: placement.scale ?? 1
  }));
  for (const listener of placementListeners) listener();
}

export function publishViewportRect(surface: ViewportSurface, placement: Placement | null): void {
  const current = placements.get(surface) ?? null;
  if (placement === null) {
    if (current === null) return;
    placements.delete(surface);
    publishPlacements();
    return;
  }
  if (
    current &&
    current.tabRef === placement.tabRef &&
    (current.radius ?? 0) === (placement.radius ?? 0) &&
    (current.scale ?? 1) === (placement.scale ?? 1) &&
    current.rect.x === placement.rect.x &&
    current.rect.y === placement.rect.y &&
    current.rect.width === placement.rect.width &&
    current.rect.height === placement.rect.height
  ) {
    return;
  }
  placements.set(surface, placement);
  publishPlacements();
}

export function useViewportPlacements(): readonly Placed[] {
  return useSyncExternalStore(
    (listener) => {
      placementListeners.add(listener);
      return () => placementListeners.delete(listener);
    },
    () => placementSnapshot,
    () => placementSnapshot
  );
}

const AUTO_SCALE_TARGET_WIDTH = 960;
const AUTO_SCALE_MIN_FACTOR = 0.5;

export function toBrowserPlacements(
  placed: readonly Placed[],
  { autoScale }: { autoScale: boolean }
): BrowserPlacement[] {
  return placed.map((item) => {
    const width = item.rect.width * item.scale;
    const fit =
      item.surface === "pane" && autoScale && Number.isFinite(width) && width > 0
        ? Math.min(1, Math.max(AUTO_SCALE_MIN_FACTOR, width / AUTO_SCALE_TARGET_WIDTH))
        : 1;
    return {
      surface: item.surface,
      tab_ref: item.tabRef,
      rect: { x: item.rect.x, y: item.rect.y, width, height: item.rect.height * item.scale },
      radius: item.radius,
      scale: item.scale * fit,
      visible: true
    };
  });
}

export const hideSurface = (
  list: readonly BrowserPlacement[],
  surface: BrowserPlacement["surface"]
): BrowserPlacement[] =>
  list.map((item) => (item.surface === surface ? { ...item, visible: false } : item));

export const chordEvent = (chord: BrowserChord): KeyboardEvent =>
  new KeyboardEvent("keydown", {
    key: chord.shift ? chord.key.toUpperCase() : chord.key,
    metaKey: true,
    shiftKey: chord.shift,
    bubbles: true,
    cancelable: true
  });

let paneFrozen = false;
const freezeListeners = new Set<() => void>();

function setPaneFrozen(next: boolean): void {
  if (paneFrozen === next) return;
  paneFrozen = next;
  for (const listener of freezeListeners) listener();
}

export function usePaneFrozen(): boolean {
  return useSyncExternalStore(
    (listener) => {
      freezeListeners.add(listener);
      return () => freezeListeners.delete(listener);
    },
    () => paneFrozen,
    () => false
  );
}

const stills = new Map<string, string>();
const stillInFlight = new Set<string>();
const stillListeners = new Set<() => void>();

function refreshStill(tabRef: string): void {
  if (stillInFlight.has(tabRef)) return;
  stillInFlight.add(tabRef);
  void browserBridge()
    .captureStill(tabRef)
    .then((still) => {
      if (!still) return;
      stills.set(tabRef, still.data_url);
      for (const listener of stillListeners) listener();
    })
    .catch(() => undefined)
    .finally(() => stillInFlight.delete(tabRef));
}

function useStill(tabRef: string | null): string | undefined {
  return useSyncExternalStore(
    (listener) => {
      stillListeners.add(listener);
      return () => stillListeners.delete(listener);
    },
    () => (tabRef === null ? undefined : stills.get(tabRef)),
    () => undefined
  );
}

const STILL_RELEASE_MS = 100;
const SETTLE_MS = 140;
const SETTLE_CAPTURE_MS = 500;
const REFRESH_MS = 2_000;
const GEOMETRY = new Set(["left", "right", "top", "bottom", "width", "height"]);

function useBoxGliding(box: RefObject<HTMLElement | null>, mounted: boolean): boolean {
  const [gliding, setGliding] = useState(false);
  const [running] = useState(() => new Set<string>());
  const onRun = (event: TransitionEvent) => {
    if (event.target !== box.current || !GEOMETRY.has(event.propertyName)) return;
    running.add(event.propertyName);
    setGliding(true);
  };
  const onEnd = (event: TransitionEvent) => {
    if (event.target !== box.current || !running.delete(event.propertyName)) return;
    if (running.size === 0) setGliding(false);
  };
  const track = { enabled: mounted, beforePaint: true };
  useEventListener(box, "transitionrun", onRun, track);
  useEventListener(box, "transitionend", onEnd, track);
  useEventListener(box, "transitioncancel", onEnd, track);
  useAfterLayout(
    () => () => {
      running.clear();
      setGliding(false);
    },
    [box, mounted, running]
  );
  return gliding;
}

export function usePaneStill({
  box,
  tabRef,
  hidden,
  loading,
  url
}: {
  box: RefObject<HTMLElement | null>;
  tabRef: string | null;
  hidden: boolean;
  loading: boolean;
  url: string;
}): string | null {
  const placed = useViewportPlacements().find((item) => item.surface === "pane");
  const rect = placed?.rect;
  const frameWidth = rect?.width;
  const frameHeight = rect?.height;
  const area = useMemo<OverlayRect | null>(
    () =>
      rect
        ? { left: rect.x, top: rect.y, right: rect.x + rect.width, bottom: rect.y + rect.height }
        : null,
    [rect]
  );
  const overlapped = useOverlapsRect(hidden ? null : area);
  const gliding = useBoxGliding(box, tabRef !== null);
  const frozen = !hidden && tabRef !== null && (overlapped || gliding);

  useAfterLayout(() => {
    setPaneFrozen(frozen);
    return () => setPaneFrozen(false);
  }, [frozen]);

  const latest = useStill(tabRef);
  const refreshShown = () => {
    if (tabRef !== null) refreshStill(tabRef);
  };
  useTimeout(refreshShown, tabRef === null || loading ? null : SETTLE_CAPTURE_MS, {
    restartOn: [tabRef, url, hidden]
  });
  useTimeout(
    refreshShown,
    tabRef === null || hidden || frozen || frameWidth === undefined ? null : SETTLE_MS,
    { restartOn: [tabRef, frameWidth, frameHeight] }
  );
  useVisibilityPoll(refreshShown, tabRef === null || hidden || frozen ? null : REFRESH_MS, {
    runNow: false,
    restartOn: [tabRef]
  });
  useMirror(frozen ? tabRef : null, (stillRef) => {
    if (stillRef !== null) refreshStill(stillRef);
  });

  const [holding, setHolding] = useState(false);
  const [wasFrozen, setWasFrozen] = useState(false);
  if (frozen !== wasFrozen) {
    setWasFrozen(frozen);
    if (frozen) setHolding(true);
  }
  useTimeout(() => setHolding(false), frozen ? null : STILL_RELEASE_MS);

  if (tabRef === null || hidden || !(frozen || holding)) return null;
  return latest ?? null;
}
