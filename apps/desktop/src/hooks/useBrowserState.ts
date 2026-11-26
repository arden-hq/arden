import { browserBridge } from "@/lib/desktop/bridge";
import { create } from "zustand";
import { replaceEqualDeep } from "@/lib/data/structuralSharing";
import { useOnMount } from "@/lib/react/useOnMount";

const EMPTY_BROWSER_STATE: BrowserState = {
  available: false,
  visible: false,
  bounds: { x: 0, y: 0, width: 0, height: 0 },
  active_session_ref: null,
  tabs: [],
  all_tabs: []
};

const useBrowserStore = create<{ state: BrowserState }>(() => ({ state: EMPTY_BROWSER_STATE }));

function receive(next: BrowserState): void {
  useBrowserStore.setState((current) => {
    const state = replaceEqualDeep(current.state, next);
    return state === current.state ? current : { state };
  });
}

let holders = 0;
let release: (() => void) | null = null;

function hold(): () => void {
  holders += 1;
  if (holders === 1) release = subscribe();
  return () => {
    holders -= 1;
    if (holders > 0) return;
    release?.();
    release = null;
    useBrowserStore.setState({ state: EMPTY_BROWSER_STATE });
  };
}

function subscribe(): () => void {
  let active = true;
  let observed = false;
  const browser = browserBridge();
  const unsubscribe = browser.onState((next) => {
    observed = true;
    if (active) receive(next);
  });
  void browser
    .state()
    .then((next) => {
      if (active && !observed) receive(next);
    })
    .catch(() => undefined);
  return () => {
    active = false;
    unsubscribe();
  };
}

const whole = (state: BrowserState): BrowserState => state;

export function useBrowserState(): BrowserState;
export function useBrowserState<T>(select: (state: BrowserState) => T): T;
export function useBrowserState<T>(select?: (state: BrowserState) => T): T | BrowserState {
  useOnMount(hold);
  return useBrowserStore((store) => (select ?? whole)(store.state));
}
