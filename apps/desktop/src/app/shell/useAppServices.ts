import { useState } from "react";
import { bootstrap, startServerConnectionPolling } from "@/actions/bootstrap";
import { prefetchSettingsWhenIdle } from "@/app/shell/settingsModal";
import { useDockMenu } from "@/app/dockMenu";
import { useGoMenu } from "@/app/goMenu";
import { useNativeNotifications } from "@/app/nativeNotifications";
import { useAutomationEvents } from "@/features/automations";
import { useTaskResultToasts } from "@/hooks/useTaskResultToasts";
import {
  asideBridge,
  handCaptureBridge,
  quickCaptureBridge,
  updateBridge
} from "@/lib/desktop/bridge";
import { useUpdateNotices } from "@/lib/desktop/appUpdate";
import { useStore } from "@/stores";
import { useEventListener } from "@/lib/react/useEventListener";
import { useOnMount } from "@/lib/react/useOnMount";
import { useSubscription } from "@/lib/react/useSubscription";
import { useMirror } from "@/lib/react/useMirror";

const TRACE_DEMO_HASH = "#trace-demo";

export function isTraceDemoHash(hash: string): boolean {
  return hash === TRACE_DEMO_HASH;
}

export function useHash(): string {
  const [hash, setHash] = useState(() => window.location.hash);
  useEventListener(window, "hashchange", () => setHash(window.location.hash));
  return hash;
}

export function useAppServices(hash: string): { readonly retryLiveUpdates: () => void } {
  useOnMount(prefetchSettingsWhenIdle);

  useSubscription(() => {
    if (isTraceDemoHash(hash)) return;
    const stopPolling = startServerConnectionPolling();
    void bootstrap();
    return () => {
      stopPolling();
    };
  }, [hash]);

  const retryLiveUpdates = useAutomationEvents();
  useTaskResultToasts();
  useNativeNotifications();
  useUpdateNotices();

  const quickCaptureShortcut = useStore((s) => s.prefs.quickCaptureShortcut);
  useMirror(quickCaptureShortcut, (shortcut) => void quickCaptureBridge().setShortcut(shortcut));
  const handCaptureShortcut = useStore((s) => s.prefs.handCaptureShortcut);
  useMirror(handCaptureShortcut, (shortcut) => void handCaptureBridge()?.setShortcut(shortcut));
  const asideChord = useStore((s) => s.prefs.asideChord);
  useMirror(asideChord, (chord) => void asideBridge()?.setChord(chord));
  const asideLanguage = useStore((s) => s.prefs.asideLanguage);
  useMirror(asideLanguage, (language) => void asideBridge()?.setLanguage(language));
  const automaticUpdates = useStore((s) => s.prefs.automaticUpdates);
  useMirror(automaticUpdates, (automatic) => void updateBridge()?.setAutomatic(automatic));
  return { retryLiveUpdates };
}

export function AppMenus(): null {
  useDockMenu();
  useGoMenu();
  return null;
}
