import { isWindowPresented, subscribeWindowPresentation } from "@/lib/dom/windowPresentation";
import { useState, useSyncExternalStore } from "react";
import { useLatest } from "@/lib/react/useLatest";
import { browserBridge } from "@/lib/desktop/bridge";
import { useTimeout } from "@/lib/react/useTimeout";
import { useSubscription } from "@/lib/react/useSubscription";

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
  const agentActive = tab?.agent_active === true;
  if (agentActive && !lingering) setLingering(true);
  useTimeout(() => setLingering(false), agentActive ? null : CURSOR_LINGER_MS);
  const currentTab = useLatest(tab);

  useSubscription(() => {
    if (!enabled || !presented) return;
    return () => browserBridge().setPreviewTab(null);
  }, [enabled, presented]);

  useSubscription(() => {
    if (!enabled || !presented || tabRef === undefined) return;
    const bridge = browserBridge();
    let disposed = false;
    let decoding = false;
    let pending: { data: string; width: number; height: number } | null = null;
    const decodeNext = () => {
      if (disposed || decoding || pending === null) return;
      const source = currentTab.current;
      if (source?.tab_ref !== tabRef) {
        pending = null;
        return;
      }
      const next = pending;
      pending = null;
      decoding = true;
      const image = new Image();
      image.src = `data:image/jpeg;base64,${next.data}`;
      void image.decode().then(
        () => {
          decoding = false;
          if (disposed) return;
          if (image.naturalWidth > 0) {
            setDisplay({
              tab: source,
              frame: { src: image.src, pageWidth: next.width, pageHeight: next.height }
            });
          }
          decodeNext();
        },
        () => {
          decoding = false;
          decodeNext();
        }
      );
    };
    const stopFrames = bridge.onPreviewFrame((next) => {
      if (next.tab_ref !== tabRef || currentTab.current?.tab_ref !== tabRef) return;
      pending = { data: next.data, width: next.width, height: next.height };
      decodeNext();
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

function previewOwnerPresent(
  tabs: readonly BrowserTab[],
  owner: Pick<BrowserTab, "tab_ref" | "session_ref">
): boolean {
  return tabs.some((tab) => tab.tab_ref === owner.tab_ref && tab.session_ref === owner.session_ref);
}
