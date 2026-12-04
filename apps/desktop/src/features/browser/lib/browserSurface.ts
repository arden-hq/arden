import { useMemo, useState, useSyncExternalStore, type RefObject } from "react";
import { browserBridge } from "@/lib/desktop/bridge";
import { useOverlapsRect, type OverlayRect } from "@/lib/dom/overlayFootprint";
import { useAfterLayout } from "@/lib/react/observeLayout";
import { useEventListener } from "@/lib/react/useEventListener";
import { useMirror } from "@/lib/react/useMirror";
import { useTimeout } from "@/lib/react/useTimeout";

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
  agentWorking?: boolean;
}

export interface Placed {
  surface: ViewportSurface;
  tabRef: string;
  rect: ViewportRect;
  radius: number;
  scale: number;
  agentWorking: boolean;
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
    scale: placement.scale ?? 1,
    agentWorking: placement.agentWorking === true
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
    Boolean(current.agentWorking) === Boolean(placement.agentWorking) &&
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
      visible: true,
      agent_working: item.agentWorking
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

const MAX_STILLS = 12;
const stills = new Map<string, string>();
const stillsByTab = new Map<string, string>();
const stillInFlight = new Set<string>();
const stillListeners = new Set<() => void>();

function stillKey(tabRef: string, url: string): string {
  return `${tabRef}\0${url}`;
}

function decodeStill(src: string): Promise<void> {
  if (typeof Image === "undefined") return Promise.resolve();
  const image = new Image();
  image.src = src;
  return image.decode().catch(() => undefined);
}

function refreshStill(tabRef: string, url: string): void {
  const key = stillKey(tabRef, url);
  if (stillInFlight.has(key)) return;
  stillInFlight.add(key);
  void browserBridge()
    .captureStill(tabRef)
    .then(async (still) => {
      if (!still) return;
      await decodeStill(still.data_url);
      stills.delete(key);
      stills.set(key, still.data_url);
      stillsByTab.delete(tabRef);
      stillsByTab.set(tabRef, still.data_url);
      if (stills.size > MAX_STILLS) {
        const oldest = stills.keys().next().value;
        if (oldest !== undefined) stills.delete(oldest);
      }
      if (stillsByTab.size > MAX_STILLS) {
        const oldestTab = stillsByTab.keys().next().value;
        if (oldestTab !== undefined) stillsByTab.delete(oldestTab);
      }
      for (const listener of stillListeners) listener();
    })
    .catch(() => undefined)
    .finally(() => stillInFlight.delete(key));
}

export function warmPaneStill(tabRef: string | null, url: string): void {
  if (tabRef === null || paneFrozen) return;
  refreshStill(tabRef, url);
}

function useStill(tabRef: string | null, url: string): string | undefined {
  return useSyncExternalStore(
    (listener) => {
      stillListeners.add(listener);
      return () => stillListeners.delete(listener);
    },
    () =>
      tabRef === null ? undefined : (stills.get(stillKey(tabRef, url)) ?? stillsByTab.get(tabRef)),
    () => undefined
  );
}

const RESIZE_CAPTURE_MS = 140;
const SETTLE_CAPTURE_MS = 150;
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
  loading = false,
  url
}: {
  box: RefObject<HTMLElement | null>;
  tabRef: string | null;
  hidden: boolean;
  loading?: boolean;
  url: string;
}): string | null {
  const placed = useViewportPlacements().find((item) => item.surface === "pane");
  const rect = placed?.rect;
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

  const latest = useStill(tabRef, url);
  const frameWidth = rect?.width;
  const frameHeight = rect?.height;
  useTimeout(
    () => {
      if (tabRef !== null) refreshStill(tabRef, url);
    },
    tabRef === null || hidden || loading || frozen ? null : SETTLE_CAPTURE_MS,
    { restartOn: [tabRef, url, loading, hidden] }
  );
  useTimeout(
    () => {
      if (tabRef !== null) refreshStill(tabRef, url);
    },
    tabRef === null || hidden || loading || frozen || frameWidth === undefined
      ? null
      : RESIZE_CAPTURE_MS,
    { restartOn: [tabRef, frameWidth, frameHeight] }
  );
  useMirror(
    frozen ? tabRef : null,
    (stillRef) => {
      if (stillRef !== null) refreshStill(stillRef, url);
    },
    { restartOn: [url] }
  );

  if (tabRef === null || hidden) return null;
  return latest ?? null;
}
