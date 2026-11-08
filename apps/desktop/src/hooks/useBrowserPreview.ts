import { isWindowPresented, subscribeWindowPresentation } from "@/lib/dom/windowPresentation";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { browserBridge } from "@/lib/desktop/bridge";

const CURSOR_LINGER_MS = 2_000;

interface PreviewFrame {
  readonly src: string;
  readonly pageWidth: number;
  readonly pageHeight: number;
}

interface PreviewPointer {
  readonly tabRef: string;
  readonly x: number;
  readonly y: number;
}

interface DisplayedPreview {
  readonly tab: BrowserTab;
  readonly frame: PreviewFrame;
}

export function useBrowserPreview({
  tab,
  tabs,
  enabled
}: {
  tab: BrowserTab | undefined;
  tabs: readonly BrowserTab[];
  enabled: boolean;
}): {
  display: DisplayedPreview | undefined;
  pointer: PreviewPointer | undefined;
  revoked: boolean;
} {
  const presented = useSyncExternalStore(subscribeWindowPresentation, isWindowPresented);
  const tabRef = tab?.tab_ref;
  const [display, setDisplay] = useState<DisplayedPreview>();
  const [lastPointer, setLastPointer] = useState<PreviewPointer>();
  const [lingering, setLingering] = useState(false);
  const currentTab = useRef(tab);
  useLayoutEffect(() => {
    currentTab.current = tab;
  }, [tab]);

  useEffect(() => {
    if (!enabled || !presented) return;
    return () => browserBridge().setPreviewTab(null);
  }, [enabled, presented]);

  useEffect(() => {
    if (!enabled || !presented || tabRef === undefined) return;
    const bridge = browserBridge();
    let disposed = false;
    let received = 0;
    let decoded = 0;
    const stopFrames = bridge.onPreviewFrame((next) => {
      const source = currentTab.current;
      if (next.tab_ref !== tabRef || source?.tab_ref !== tabRef) return;
      received = received + 1;
      const sequence = received;
      const image = new Image();
      image.src = `data:image/jpeg;base64,${next.data}`;
      void image.decode().then(
        () => {
          if (disposed || sequence <= decoded || image.naturalWidth === 0) return;
          decoded = sequence;
          setDisplay({
            tab: source,
            frame: { src: image.src, pageWidth: next.width, pageHeight: next.height }
          });
        },
        () => undefined
      );
    });
    const stopPointer = bridge.onPointer((updates) => {
      for (const update of updates) {
        if (update.tab_ref === tabRef)
          setLastPointer({ tabRef, x: update.pointer.x, y: update.pointer.y });
      }
    });
    bridge.setPreviewTab(tabRef);
    return () => {
      disposed = true;
      stopFrames();
      stopPointer();
    };
  }, [enabled, presented, tabRef]);

  const agentActive = tab?.agent_active === true;
  useEffect(() => {
    if (agentActive) {
      // oxlint-disable-next-line react-hooks-js/set-state-in-effect -- pointer lingers after activity ends; its timer shares the activity lifetime
      setLingering(true);
      return;
    }
    const timer = window.setTimeout(() => setLingering(false), CURSOR_LINGER_MS);
    return () => window.clearTimeout(timer);
  }, [agentActive]);

  const revoked = display !== undefined && !previewOwnerPresent(tabs, display.tab);
  const retained = enabled && !revoked ? display : undefined;
  const pointer = lastPointer?.tabRef === tabRef ? lastPointer : undefined;
  const statePointer = tab?.agent_pointer;
  const current =
    pointer ??
    (statePointer && tabRef ? { tabRef, x: statePointer.x, y: statePointer.y } : undefined);
  const pointerVisible =
    retained?.tab.tab_ref === tabRef && tab?.ownership !== "user" && (agentActive || lingering);
  return { display: retained, pointer: pointerVisible ? current : undefined, revoked };
}

export function previewOwnerPresent(
  tabs: readonly BrowserTab[],
  owner: Pick<BrowserTab, "tab_ref" | "session_ref">
): boolean {
  return tabs.some((tab) => tab.tab_ref === owner.tab_ref && tab.session_ref === owner.session_ref);
}
