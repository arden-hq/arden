import { useEffect, useState } from "react";
import { bootstrap, startServerConnectionPolling } from "@/actions/bootstrap";
import { prefetchSettingsWhenIdle } from "@/app/shell/settingsModal";
import { useDockMenu } from "@/app/dockMenu";
import { useGoMenu } from "@/app/goMenu";
import { useNativeNotifications } from "@/app/nativeNotifications";
import { useNotchDecisions } from "@/app/notchDecisions";
import { useAutomationEvents } from "@/features/automations";
import { useActiveRuns } from "@/features/background-agents";
import { prefetchMemoryWhenIdle } from "@/features/memory";
import { useTaskResultToasts } from "@/hooks/useTaskResultToasts";
import {
  handCaptureBridge,
  notchShownBridge,
  quickCaptureBridge,
  updateBridge
} from "@/lib/desktop/bridge";
import { useUpdateNotices } from "@/lib/desktop/appUpdate";
import { useStore } from "@/stores";
import { startPlanLimitsPolling } from "@/stores/plan-limits";

export function useHash(): string {
  const [hash, setHash] = useState(() => window.location.hash);
  useEffect(() => {
    const handler = () => setHash(window.location.hash);
    window.addEventListener("hashchange", handler);
    return () => window.removeEventListener("hashchange", handler);
  }, []);
  return hash;
}

export function useAppServices(hash: string): { readonly retryLiveUpdates: () => void } {
  useEffect(prefetchSettingsWhenIdle, []);
  useEffect(prefetchMemoryWhenIdle, []);

  useEffect(() => {
    if (hash === "#trace-demo") return;
    const stopPolling = startServerConnectionPolling();
    const stopPlanLimits = startPlanLimitsPolling();
    void bootstrap();
    return () => {
      stopPolling();
      stopPlanLimits();
    };
  }, [hash]);

  useActiveRuns();
  const retryLiveUpdates = useAutomationEvents();
  useTaskResultToasts();
  useNativeNotifications();
  useUpdateNotices();
  useDockMenu();
  useGoMenu();
  useNotchDecisions();

  const quickCaptureShortcut = useStore((s) => s.prefs.quickCaptureShortcut);
  useEffect(() => {
    void quickCaptureBridge().setShortcut(quickCaptureShortcut);
  }, [quickCaptureShortcut]);
  const handCaptureShortcut = useStore((s) => s.prefs.handCaptureShortcut);
  useEffect(() => {
    void handCaptureBridge()?.setShortcut(handCaptureShortcut);
  }, [handCaptureShortcut]);
  const automaticUpdates = useStore((s) => s.prefs.automaticUpdates);
  useEffect(() => {
    void updateBridge()?.setAutomatic(automaticUpdates);
  }, [automaticUpdates]);
  const showInNotch = useStore((s) => s.prefs.showInNotch);
  useEffect(() => {
    void notchShownBridge()?.(showInNotch);
  }, [showInNotch]);
  return { retryLiveUpdates };
}
