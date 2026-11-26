import { windowBridge } from "@/lib/desktop/bridge";
import { moduleState } from "@/lib/data/moduleState";
import { DOCUMENT_VISIBILITY_STATE } from "@/lib/desktop/bridgeValues";

const state = moduleState<{ native: boolean | undefined; listeners: Set<() => void> }>(() => ({
  native: undefined,
  listeners: new Set<() => void>()
}));

export function isWindowPresented(): boolean {
  return (state().native ?? true) && document.visibilityState === DOCUMENT_VISIBILITY_STATE.visible;
}

export function subscribeWindowPresentation(listener: () => void): () => void {
  const current = state();
  current.listeners.add(listener);
  document.addEventListener("visibilitychange", listener);
  return () => {
    current.listeners.delete(listener);
    document.removeEventListener("visibilitychange", listener);
  };
}

function stampPresentation(): void {
  document.documentElement.dataset.presented = String(isWindowPresented());
}

export function installWindowPresentation(): void {
  stampPresentation();
  subscribeWindowPresentation(stampPresentation);
  const bridge = windowBridge();
  if (!bridge?.isPresented || !bridge.onPresentationChange) return;
  let revision = 0;
  let active = true;
  const update = (presented: boolean) => {
    if (!active || state().native === presented) return;
    state().native = presented;
    for (const notify of state().listeners) notify();
  };
  const stop = bridge.onPresentationChange((presented) => {
    revision += 1;
    update(presented);
  });
  void bridge
    .isPresented()
    .then((presented) => {
      if (revision === 0) update(presented);
    })
    .catch(() => {});
  window.addEventListener(
    "pagehide",
    () => {
      active = false;
      stop();
    },
    { once: true }
  );
}
