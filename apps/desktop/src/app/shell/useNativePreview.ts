import { COMPUTER_PREVIEW, COMPUTER_SESSION } from "@arden-hq/protocol/computer";
import { useMemo } from "react";
import { useBrowserState } from "@/hooks/useBrowserState";
import { useComputerControl, type ComputerControlState } from "@/hooks/useComputerControl";
import { useRunEngaged, useTrackRunEngagement } from "@/hooks/useRunEngagement";
import { useStore } from "@/stores";
import { COMPUTER_STATUS_ACTIVITY, COMPUTER_STATUS_MODE } from "@/lib/protocolValues/computer";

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
  const claimed = status?.session.kind === COMPUTER_SESSION.claimed ? status.session : undefined;
  const previewId =
    claimed?.preview.kind === COMPUTER_PREVIEW.captured ? claimed.preview.id : undefined;
  const acting = status !== undefined && status.activity !== COMPUTER_STATUS_ACTIVITY.idle;
  const marks = useMemo(
    () => new Map(previewId === undefined ? [] : [[WINDOW, previewId]]),
    [previewId]
  );
  const driving = useMemo(() => (acting ? [WINDOW] : []), [acting]);
  useTrackRunEngagement("computer", {
    sessionId: claimed?.session_id,
    marks,
    active: driving,
    newSessionIsUse: true
  });
  const engaged = useRunEngaged("computer").has(WINDOW);
  const active =
    currentSessionId !== null &&
    claimed !== undefined &&
    claimed.session_id === currentSessionId &&
    (acting ||
      status?.mode === COMPUTER_STATUS_MODE.paused ||
      (engaged &&
        (claimed.preview.kind !== COMPUTER_PREVIEW.captured ||
          claimed.preview.captured_at >
            Math.max(0, ...browserState.tabs.map((tab) => tab.agent_activity_at)))));
  return { control, active, sessionId: currentSessionId };
}
