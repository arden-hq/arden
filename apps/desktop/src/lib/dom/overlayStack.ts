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

export interface OverlayEntry {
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
    subscribeOverlays,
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
  return useSyncExternalStore(subscribeOverlays, hasAnyOverlay, () => false);
}

function notifyOverlayChange(): void {
  for (const subscriber of subscribers) subscriber();
}

export function subscribeOverlays(listener: () => void): () => void {
  subscribers.add(listener);
  return () => subscribers.delete(listener);
}

export function useHasBlockingOverlay(): boolean {
  return useSyncExternalStore(subscribeOverlays, hasBlockingOverlay, () => false);
}

export function useSharedScrimOpen(): boolean {
  return useSyncExternalStore(subscribeOverlays, hasSharedScrimOpen, () => false);
}

export function useSharedScrimTone(): ScrimTone {
  return useSyncExternalStore(subscribeOverlays, topSharedScrimTone, () => "default");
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
    const unsubscribe = subscribeOverlays(check);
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
}): React.FunctionComponentElement<React.ProviderProps<LayerHandle | null>> {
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

export function overlayCount(): number {
  return stack.length;
}

export function overlayEntries(): readonly OverlayEntry[] {
  return stack;
}
