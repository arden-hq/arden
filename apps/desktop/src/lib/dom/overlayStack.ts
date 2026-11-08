import {
  createContext,
  createElement,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type RefObject
} from "react";

export type ScrimTone = "default" | "media";

interface OverlayEntry {
  id: symbol;
  serial: number;
  element: HTMLElement;
  dismiss: () => void;
  dismissDisabled: boolean;
  blocksInput: boolean;
  keepUnderBlocking: boolean;
  passive: boolean;
  sharedScrim: boolean;
  scrimTone: ScrimTone;
  scrimOpen: () => boolean;
  opener: OverlayEntry | null;
}

const stack: OverlayEntry[] = [];
let lastSerial = 0;

function transientsToDismiss<T extends Pick<OverlayEntry, "blocksInput" | "keepUnderBlocking">>(
  entries: readonly T[],
  openedFrom: ReadonlySet<T> = new Set()
): T[] {
  return entries.filter(
    (entry) => !entry.blocksInput && !entry.keepUnderBlocking && !openedFrom.has(entry)
  );
}

function openerChain<
  T extends { readonly element: { contains: (node: Node) => boolean }; readonly opener: T | null }
>(entries: readonly T[], target: Node | null): Set<T> {
  const chain = new Set<T>();
  if (target === null) return chain;
  let layer = entries.findLast((entry) => entry.element.contains(target)) ?? null;
  while (layer !== null && !chain.has(layer)) {
    chain.add(layer);
    layer = layer.opener;
  }
  return chain;
}

function pressWithinLayer(element: HTMLElement, target: Node | null): boolean {
  if (target !== null && element.contains(target)) return true;
  return [...openerChain(stack, target)].some((entry) => entry.element === element);
}

let pressedChain: ReadonlySet<OverlayEntry> = new Set();
function notePress(event: Event): void {
  pressedChain = openerChain(stack, event.target instanceof Node ? event.target : null);
}

export interface OverlayRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

type OverlayArea = "window" | OverlayRect;

interface Footprint {
  measure: () => OverlayRect | undefined;
}
const footprints = new Set<Footprint>();
const NO_AREAS: readonly OverlayArea[] = [];
let areas = NO_AREAS;
const areaListeners = new Set<() => void>();
let frame = 0;
const originalInert = new Map<HTMLElement, boolean>();
const subscribers = new Set<() => void>();
let listening = false;

export function hasBlockingOverlay(): boolean {
  return stack.some((entry) => entry.blocksInput);
}

function hasBlockingOverlayAbove(element: HTMLElement): boolean {
  const index = stack.findIndex((entry) => entry.element === element);
  return index >= 0 && stack.slice(index + 1).some((entry) => entry.blocksInput);
}

export function useCoveredByOverlay(layer: RefObject<HTMLElement | null>): boolean {
  return useSyncExternalStore(
    subscribe,
    () => layer.current !== null && hasBlockingOverlayAbove(layer.current),
    () => false
  );
}

function hasSharedScrimOpen(): boolean {
  return stack.some((entry) => entry.sharedScrim && entry.scrimOpen());
}

let lastScrimTone: ScrimTone = "default";
function topSharedScrimTone(): ScrimTone {
  for (let i = stack.length - 1; i >= 0; i--) {
    const entry = stack[i];
    if (entry?.sharedScrim && entry.scrimOpen()) {
      lastScrimTone = entry.scrimTone;
      break;
    }
  }
  return lastScrimTone;
}

/** Any portaled overlay at all. The browser pane subscribes to this to freeze
 *  its native web view to a still (paneFreeze.ts), since the view otherwise
 *  paints above ALL renderer DOM and swallows anything overlapping its rectangle. */
function hasAnyOverlay(): boolean {
  return stack.length > 0;
}

export function overlayMark(): number {
  return lastSerial;
}

function openedSince(
  entries: readonly Pick<OverlayEntry, "serial" | "keepUnderBlocking" | "passive">[],
  mark: number
): boolean {
  return entries.some((entry) => entry.serial > mark && takesEveryPress(entry));
}

function takesEveryPress(entry: Pick<OverlayEntry, "keepUnderBlocking" | "passive">): boolean {
  return !entry.passive && !entry.keepUnderBlocking;
}

function ownsPress<N>(
  entry: Pick<OverlayEntry, "keepUnderBlocking" | "passive"> & {
    readonly element: { contains(node: N): boolean };
  },
  target: N
): boolean {
  if (entry.passive) return false;
  return takesEveryPress(entry) || entry.element.contains(target);
}

export function overlayOwnsPress(target: EventTarget | null): boolean {
  const node = target instanceof Node ? target : null;
  return stack.some((entry) => ownsPress(entry, node));
}

export function useHasAnyOverlay(): boolean {
  return useSyncExternalStore(subscribe, hasAnyOverlay, () => false);
}

export function useOverlayOpenedSince(mark: number | undefined): boolean {
  return useSyncExternalStore(
    subscribe,
    () => mark !== undefined && openedSince(stack, mark),
    () => false
  );
}

function notifyOverlayChange(): void {
  refreshAreas();
  scheduleMeasure();
  for (const subscriber of subscribers) subscriber();
}

function intersects(a: OverlayRect, b: OverlayRect): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

function overlapsRect(layers: readonly OverlayArea[], rect: OverlayRect): boolean {
  if (rect.right <= rect.left || rect.bottom <= rect.top) return false;
  return layers.some((area) => area === "window" || intersects(area, rect));
}

function boundsOf(element: Element | null | undefined): OverlayRect | undefined {
  if (!element?.isConnected) return undefined;
  const { left, top, right, bottom } = element.getBoundingClientRect();
  return right > left && bottom > top ? { left, top, right, bottom } : undefined;
}

function collectAreas(): readonly OverlayArea[] {
  const found: OverlayArea[] = [];
  for (const entry of stack) {
    if (entry.blocksInput || entry.sharedScrim) {
      found.push("window");
      continue;
    }
    const rect = boundsOf(entry.element);
    if (rect) found.push(rect);
  }
  for (const footprint of footprints) {
    const rect = footprint.measure();
    if (rect) found.push(rect);
  }
  return found;
}

function sameArea(a: OverlayArea, b: OverlayArea | ""): boolean {
  if (a === "window" || b === "window" || b === "") return a === b;
  return a.left === b.left && a.top === b.top && a.right === b.right && a.bottom === b.bottom;
}

function refreshAreas(): void {
  const next = collectAreas();
  const previous = areas;
  if (
    next.length === previous.length &&
    next.every((area, i) => sameArea(area, previous[i] ?? ""))
  ) {
    return;
  }
  areas = next.length === 0 ? NO_AREAS : next;
  for (const listener of areaListeners) listener();
}

function hasLayers(): boolean {
  return stack.length > 0 || footprints.size > 0;
}

function scheduleMeasure(): void {
  if (frame !== 0 || areaListeners.size === 0 || !hasLayers()) return;
  if (typeof requestAnimationFrame === "undefined") return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    refreshAreas();
    scheduleMeasure();
  });
}

function subscribeAreas(listener: () => void): () => void {
  areaListeners.add(listener);
  refreshAreas();
  scheduleMeasure();
  return () => {
    areaListeners.delete(listener);
    if (areaListeners.size === 0 && frame !== 0) {
      cancelAnimationFrame(frame);
      frame = 0;
    }
  };
}

export function useOverlapsRect(rect: OverlayRect | null): boolean {
  const current = useSyncExternalStore(
    subscribeAreas,
    () => areas,
    () => NO_AREAS
  );
  return rect !== null && overlapsRect(current, rect);
}

export function useOverlayFootprint(
  source: RefObject<HTMLElement | null> | (() => OverlayRect | undefined),
  active: boolean
): void {
  const latest = useRef(source);
  useLayoutEffect(() => {
    latest.current = source;
  });
  useEffect(() => {
    if (!active) return;
    const footprint: Footprint = {
      measure: () => {
        const current = latest.current;
        return typeof current === "function" ? current() : boundsOf(current.current);
      }
    };
    footprints.add(footprint);
    refreshAreas();
    scheduleMeasure();
    return () => {
      footprints.delete(footprint);
      refreshAreas();
    };
  }, [active]);
}

function subscribe(listener: () => void): () => void {
  subscribers.add(listener);
  return () => subscribers.delete(listener);
}

export function useHasBlockingOverlay(): boolean {
  return useSyncExternalStore(subscribe, hasBlockingOverlay, () => false);
}

export function useSharedScrimOpen(): boolean {
  return useSyncExternalStore(subscribe, hasSharedScrimOpen, () => false);
}

export function useSharedScrimTone(): ScrimTone {
  return useSyncExternalStore(subscribe, topSharedScrimTone, () => "default");
}

export function canDismissTopBlockingOverlay(): boolean {
  for (let index = stack.length - 1; index >= 0; index -= 1) {
    const entry = stack[index];
    if (!entry?.blocksInput) continue;
    return !entry.dismissDisabled;
  }
  return false;
}

export function dismissTopBlockingOverlay(): boolean {
  for (let index = stack.length - 1; index >= 0; index -= 1) {
    const entry = stack[index];
    if (!entry?.blocksInput) continue;
    if (entry.dismissDisabled) return false;
    entry.dismiss();
    return true;
  }
  return false;
}

export function dismissTopSharedScrimOverlay(): boolean {
  for (let index = stack.length - 1; index >= 0; index -= 1) {
    const entry = stack[index];
    if (!entry?.sharedScrim || !entry.scrimOpen()) continue;
    if (entry.dismissDisabled) return false;
    entry.dismiss();
    return true;
  }
  return false;
}

const dismissedStyle = new WeakMap<HTMLElement, { visibility: string; inert: boolean }>();

function hideDismissed(element: HTMLElement): void {
  if (!dismissedStyle.has(element))
    dismissedStyle.set(element, { visibility: element.style.visibility, inert: element.inert });
  element.style.visibility = "hidden";
  // `inert`, not aria-hidden: the layer can still hold focus (the menu item
  // that opened the takeover), and aria-hidden over focus is refused.
  // Inert also moves that focus out.
  element.inert = true;
}

function reviveDismissed(element: HTMLElement): void {
  const saved = dismissedStyle.get(element);
  if (!saved) return;
  dismissedStyle.delete(element);
  element.style.visibility = saved.visibility;
  if (originalInert.has(element)) originalInert.set(element, saved.inert);
  else element.inert = saved.inert;
}

function dismissTransientOverlays(): void {
  for (const entry of transientsToDismiss(stack, pressedChain)) {
    hideDismissed(entry.element);
    entry.dismiss();
  }
}

function restoreInertState(): void {
  for (const [element, inert] of originalInert) {
    if (element.isConnected) element.inert = inert;
  }
  originalInert.clear();
}

function syncInertState(): void {
  const app = document.querySelector<HTMLElement>("#app");
  if (!app) return;

  restoreInertState();
  let topBlockingIndex = -1;
  for (let index = stack.length - 1; index >= 0; index -= 1) {
    if (stack[index]?.blocksInput) {
      topBlockingIndex = index;
      break;
    }
  }
  const topBlocking = stack[topBlockingIndex];
  if (topBlocking === undefined) {
    return;
  }
  const allowedByParent = new Map<HTMLElement, Set<HTMLElement>>();
  for (const entry of stack.slice(topBlockingIndex)) {
    if (
      !entry.blocksInput &&
      entry !== topBlocking &&
      topBlocking.element.contains(entry.element)
    ) {
      continue;
    }
    let branch: HTMLElement = entry.element;
    let parent = branch.parentElement;
    while (parent && (parent === app || app.contains(parent))) {
      const allowed = allowedByParent.get(parent) ?? new Set<HTMLElement>();
      allowed.add(branch);
      allowedByParent.set(parent, allowed);
      if (parent === app) break;
      branch = parent;
      parent = parent.parentElement;
    }
  }

  if (!allowedByParent.has(app)) allowedByParent.set(app, new Set());
  for (const [parent, allowed] of allowedByParent) {
    for (const child of Array.from(parent.children)) {
      if (!(child instanceof HTMLElement) || allowed.has(child)) continue;
      if (!originalInert.has(child)) originalInert.set(child, child.inert);
      child.inert = true;
    }
  }
}

function isAnchorReachable(anchor: HTMLElement | null): boolean {
  if (anchor === null || !anchor.isConnected) return false;
  if (anchor.closest("[inert]") !== null) return false;
  return typeof anchor.checkVisibility !== "function" || anchor.checkVisibility();
}

export function useCloseWhenAnchorUnreachable(
  anchor: RefObject<HTMLElement | null>,
  open: boolean,
  close: () => void
): void {
  const onClose = useRef(close);
  useLayoutEffect(() => {
    onClose.current = close;
  });
  useEffect(() => {
    const element = anchor.current;
    if (!open || element === null) return;
    const check = () => {
      if (!isAnchorReachable(element)) onClose.current();
    };
    check();
    const unsubscribe = subscribe(check);
    const mutations = new MutationObserver(check);
    mutations.observe(document.body, {
      subtree: true,
      attributes: true,
      attributeFilter: ["inert", "hidden"]
    });
    const boxes =
      typeof IntersectionObserver === "undefined" ? null : new IntersectionObserver(check);
    boxes?.observe(element);
    return () => {
      unsubscribe();
      mutations.disconnect();
      boxes?.disconnect();
    };
  }, [anchor, open]);
}

function claimsEscape(target: EventTarget | null, top: OverlayEntry): boolean {
  const scope = target instanceof Element ? target.closest("[data-escape-scope]") : null;
  return scope !== null && top.element.contains(scope);
}

function escapeLayer(): OverlayEntry | undefined {
  return stack.findLast((entry) => !entry.passive);
}

function onKeyDown(event: KeyboardEvent): void {
  if (event.key !== "Escape") return;
  const top = escapeLayer();
  if (!top) return;
  if (claimsEscape(event.target, top)) return;
  if (!ownsPress(top, event.target instanceof Node ? event.target : null)) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  if (!top.dismissDisabled) top.dismiss();
}

function onEscapeUnclaimed(event: KeyboardEvent): void {
  if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
  const top = escapeLayer();
  if (!top || top.dismissDisabled) return;
  if (ownsPress(top, event.target instanceof Node ? event.target : null)) return;
  event.preventDefault();
  top.dismiss();
}

function ensureListener(): void {
  if (listening) return;
  window.addEventListener("pointerdown", notePress, true);
  window.addEventListener("keydown", notePress, true);
  window.addEventListener("keydown", onKeyDown, true);
  window.addEventListener("keydown", onEscapeUnclaimed);
  listening = true;
}

function releaseListener(): void {
  if (!listening || stack.length > 0) return;
  window.removeEventListener("pointerdown", notePress, true);
  window.removeEventListener("keydown", notePress, true);
  window.removeEventListener("keydown", onKeyDown, true);
  window.removeEventListener("keydown", onEscapeUnclaimed);
  pressedChain = new Set();
  listening = false;
}

export interface OverlayLayerOptions {
  dismissDisabled?: boolean | undefined;
  blocksInput?: boolean | undefined;
  dismissTransientsOnOpen?: boolean | undefined;
  keepUnderBlocking?: boolean | undefined;
  passive?: boolean | undefined;
  present?: boolean | undefined;
  sharedScrim?: boolean | undefined;
  sharedScrimOpen?: boolean | undefined;
  scrimTone?: ScrimTone | undefined;
}

interface LayerScrim {
  open: boolean;
  tone: ScrimTone;
}

function layerEntry(
  fixed: Omit<OverlayEntry, "dismiss" | "dismissDisabled" | "scrimTone" | "scrimOpen" | "opener">,
  live: LayerScrim,
  dismiss: RefObject<() => void>,
  locked: RefObject<boolean>,
  owner: LayerHandle | null
): OverlayEntry {
  const pressed = [...pressedChain].find((entry) => stack.includes(entry)) ?? null;
  return {
    ...fixed,
    get opener() {
      const parent = owner?.current ?? null;
      return parent !== null && stack.includes(parent) ? parent : pressed;
    },
    dismiss: () => dismiss.current(),
    get dismissDisabled() {
      return locked.current;
    },
    get scrimTone() {
      return live.tone;
    },
    scrimOpen: () => live.open
  };
}

export type LayerHandle = RefObject<OverlayEntry | null>;

const OwnerLayer = createContext<LayerHandle | null>(null);

export function OverlayLayerScope({
  layer,
  children
}: {
  readonly layer: LayerHandle;
  readonly children: ReactNode;
}) {
  return createElement(OwnerLayer.Provider, { value: layer }, children);
}

function publishScrim(live: LayerScrim, open: boolean, tone: ScrimTone): void {
  live.open = open;
  live.tone = tone;
}

export function useOverlayLayer(
  ref: RefObject<HTMLElement | null>,
  active: boolean,
  onDismiss: () => void,
  options: OverlayLayerOptions = {}
): LayerHandle {
  const {
    dismissDisabled = false,
    blocksInput = true,
    dismissTransientsOnOpen = true,
    keepUnderBlocking = false,
    passive = false,
    present = active,
    sharedScrim = false,
    sharedScrimOpen = active,
    scrimTone = "default"
  } = options;
  const id = useRef(Symbol("overlay-layer"));
  const owner = useContext(OwnerLayer);
  const self = useRef<OverlayEntry | null>(null);
  const dismiss = useRef(onDismiss);
  const dismissLocked = useRef(dismissDisabled);
  const [live] = useState<LayerScrim>(() => ({ open: sharedScrimOpen, tone: scrimTone }));
  useLayoutEffect(() => {
    dismiss.current = onDismiss;
    dismissLocked.current = dismissDisabled;
  });
  publishScrim(live, sharedScrimOpen, scrimTone);

  useEffect(() => {
    if (!active || !ref.current) return;
    ensureListener();
    if (blocksInput && dismissTransientsOnOpen) dismissTransientOverlays();
    lastSerial += 1;
    const entry = layerEntry(
      {
        id: id.current,
        serial: lastSerial,
        element: ref.current,
        blocksInput,
        keepUnderBlocking,
        passive,
        sharedScrim
      },
      live,
      dismiss,
      dismissLocked,
      owner
    );
    self.current = entry;
    stack.push(entry);
    syncInertState();
    notifyOverlayChange();
    return () => {
      const index = stack.findIndex((candidate) => candidate.id === entry.id);
      if (index >= 0) stack.splice(index, 1);
      if (self.current === entry) self.current = null;
      syncInertState();
      notifyOverlayChange();
      releaseListener();
    };
  }, [
    active,
    blocksInput,
    dismissTransientsOnOpen,
    keepUnderBlocking,
    live,
    passive,
    ref,
    owner,
    sharedScrim
  ]);

  useLayoutEffect(() => {
    if (active && present && ref.current) reviveDismissed(ref.current);
  }, [active, present, ref]);

  useEffect(() => {
    if (active && sharedScrim) notifyOverlayChange();
  }, [active, sharedScrim, sharedScrimOpen]);
  return self;
}

export function useDismissOnOutsidePress(
  ref: RefObject<HTMLElement | null>,
  active: boolean,
  onDismiss: () => void,
  ignore?: (target: Node) => boolean
): void {
  const latest = useRef({ onDismiss, ignore });
  useLayoutEffect(() => {
    latest.current = { onDismiss, ignore };
  });
  useEffect(() => {
    if (!active) return;
    const onPress = (event: PointerEvent) => {
      const layer = ref.current;
      const target = event.target instanceof Node ? event.target : null;
      if (layer === null || target === null) return;
      if (event.composedPath().includes(layer)) return;
      if (hasBlockingOverlayAbove(layer)) return;
      if (pressWithinLayer(layer, target)) return;
      if (latest.current.ignore?.(target)) return;
      latest.current.onDismiss();
    };
    window.addEventListener("pointerdown", onPress, true);
    return () => window.removeEventListener("pointerdown", onPress, true);
  }, [active, ref]);
}
