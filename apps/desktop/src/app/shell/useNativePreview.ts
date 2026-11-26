import { useMemo } from "react";
import { useBrowserState } from "@/hooks/useBrowserState";
import { useComputerControl, type ComputerControlState } from "@/hooks/useComputerControl";
import { useRunEngaged, useTrackRunEngagement } from "@/hooks/useRunEngagement";
import { useStore } from "@/stores";

const WINDOW = "window";

export function useNativePreview(): {
  control: ComputerControlState;
  active: boolean;
  sessionId: string | null;
} {
  const control = useComputerControl();
  const browserState = useBrowserState();
  const currentSessionId = useStore((s) => s.currentSessionId);
  const status = control.status;
  const previewId = status?.preview?.id;
  const acting = status !== undefined && status.activity !== "idle";
  const marks = useMemo(
    () => new Map(previewId === undefined ? [] : [[WINDOW, previewId]]),
    [previewId]
  );
  const driving = useMemo(() => (acting ? [WINDOW] : []), [acting]);
  useTrackRunEngagement("computer", {
    sessionId: status?.session_id,
    marks,
    active: driving,
    newSessionIsUse: true
  });
  const engaged = useRunEngaged("computer").has(WINDOW);
  const active =
    currentSessionId !== null &&
    status?.session_id === currentSessionId &&
    status.target !== null &&
    (acting ||
      status.mode === "paused" ||
      (engaged &&
        (status.preview === null ||
          status.preview.captured_at >
            Math.max(0, ...browserState.tabs.map((tab) => tab.agent_activity_at)))));
  return { control, active, sessionId: currentSessionId };
}
