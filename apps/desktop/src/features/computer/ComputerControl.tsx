import { useEffect, useState } from "react";
import { AnimatePresence } from "motion/react";
import { attempt } from "@arden-hq/std/attempt";
import { AgentCursor } from "@/components/ui/AgentCursor";
import { X, Monitor } from "@/components/icons";
import { ICON } from "@/lib/theme/icons";
import type { ComputerPreview, ComputerStatus } from "@arden-hq/protocol/computer";
import { Button } from "@/components/ui/Button";
import { StatusMark } from "@/components/ui/StatusMark";
import { ActivityPreviewGlow, ActivityPreviewShell } from "@/components/ui/ActivityPreviewShell";
import { ActivityPreviewChip } from "@/components/ui/ActivityPreviewChip";
import type { ComputerControlState } from "@/hooks/useComputerControl";
import { usePreviewPosition, type PreviewPosition } from "@/hooks/usePreviewPosition";
import { readComputerPreview } from "@/api/computer";
import { PREVIEW_CARD } from "@/lib/shell/previewCard";

const CARD_WIDTH = PREVIEW_CARD.width;
const CARD_HEIGHT = PREVIEW_CARD.height;

function doingWords(status: ComputerStatus, needsForeground: boolean): string {
  if (status.mode === "paused") return "You have control";
  if (needsForeground) return "Foreground requested";
  if (status.activity === "observing") return "Looking at the window";
  return status.operation?.label ?? "Looking at the window";
}

function chipActions(
  status: ComputerStatus | undefined,
  control: ComputerControlState
): Array<{ label: string; title: string; disabled: boolean; onClick: () => void }> {
  const paused = status?.mode === "paused";
  return [
    {
      label: paused ? "Give back" : "Take control",
      title: paused ? "Let Arden use this app again." : "Pause Arden's input to this app.",
      disabled: control.pending,
      onClick: () => void control.change()
    }
  ];
}

export function ComputerControl({
  control,
  visible,
  position,
  onPositionChange
}: {
  control: ComputerControlState;
  visible: boolean;
  position: PreviewPosition | null;
  onPositionChange: (position: PreviewPosition | null) => void;
}) {
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [frame, setFrame] = useState<{ image: ComputerPreview; surface: string } | null>(null);
  const status = control.status;
  const needsForeground =
    status?.mode === "ready" &&
    status.operation?.delivery === "foreground" &&
    !status.foreground_allowed;
  const activityKey = status?.session_id ?? null;
  const shown = visible && dismissed !== activityKey;
  const drag = usePreviewPosition({
    position,
    onPositionChange,
    width: CARD_WIDTH,
    height: CARD_HEIGHT
  });
  const frameId = shown ? status?.preview?.id : undefined;
  const surface = status?.preview?.surface;
  const sessionId = status?.session_id;
  useEffect(() => {
    if (frameId === undefined || surface === undefined || frame?.image.id === frameId) return;
    const abort = new AbortController();
    let retry: ReturnType<typeof setTimeout> | undefined;
    const refresh = async () => {
      const next = await attempt(() => readComputerPreview(abort.signal)).catch(() => undefined);
      if (abort.signal.aborted) return;
      if (next?.id === frameId && next.session_id === sessionId) {
        setFrame({ image: next, surface });
        return;
      }
      retry = setTimeout(() => void refresh(), 1000);
    };
    void refresh();
    return () => {
      abort.abort();
      clearTimeout(retry);
    };
  }, [frameId, surface, sessionId, frame?.image.id]);
  const image =
    frame !== null && frame.surface === surface && frame.image.session_id === sessionId
      ? frame.image
      : null;
  const marker = status?.operation?.feedback;
  const feedback =
    image !== null &&
    marker != null &&
    Math.abs(image.width / image.height - marker.frame.width / marker.frame.height) < 0.01
      ? marker
      : undefined;
  const scale = image === null ? 1 : Math.min(CARD_WIDTH / image.width, CARD_HEIGHT / image.height);
  const fitted =
    image === null ? null : { width: image.width * scale, height: image.height * scale };
  const feedbackScale =
    feedback == null || fitted === null ? 1 : fitted.width / feedback.frame.width;
  const appName = status?.application?.name ?? status?.target ?? "Computer control";
  const mark = status?.application ? (
    <img className="browser-mark" src={status.application.icon} alt="" />
  ) : (
    <Monitor size={ICON.XS} aria-hidden />
  );
  const actions = chipActions(status, control);
  return (
    <AnimatePresence initial={false}>
      {visible && !shown && status !== undefined && (
        <Button
          iconOnly
          key="computer-badge"
          className="computer-activity-badge"
          title={`Show ${appName} activity`}
          style={{ left: drag.currentPosition.x, top: drag.currentPosition.y }}
          data-active={status.activity !== "idle" ? "true" : undefined}
          data-paused={status.mode === "paused" ? "true" : undefined}
          onClick={() => setDismissed(null)}
        >
          {status.application ? (
            <img src={status.application.icon} alt="" />
          ) : (
            <Monitor size={ICON.XL} />
          )}
          {status.activity !== "idle" && (
            <StatusMark
              kind="dot"
              tone="accent"
              ringed
              className="absolute right-[3px] bottom-[3px] [--status-ground:var(--paper)]"
            />
          )}
        </Button>
      )}
      {shown && status !== undefined && image !== null && (
        <ActivityPreviewGlow
          key="computer-glow"
          src={image.data_url}
          active={status.mode !== "paused"}
          settling={drag.settling}
          style={{
            left: drag.currentPosition.x,
            top: drag.currentPosition.y,
            width: CARD_WIDTH,
            height: CARD_HEIGHT
          }}
        />
      )}
      {shown && status !== undefined && (
        <ActivityPreviewShell
          key="computer-preview"
          ariaLabel="Computer control"
          className="computer-preview"
          style={{
            left: drag.currentPosition.x,
            top: drag.currentPosition.y,
            width: CARD_WIDTH,
            height: CARD_HEIGHT
          }}
          active={status.activity !== "idle"}
          dragging={drag.dragging}
          settling={drag.settling}
          dragHandlers={drag.handlers}
          owner={status.mode === "paused" ? "user" : "agent"}
        >
          <div className="computer-preview__window">
            {image === null || fitted === null ? (
              <span className="browser-preview__first">Preparing preview…</span>
            ) : (
              <div className="computer-preview__frame" style={fitted}>
                <img
                  src={image.data_url}
                  alt={status.target ?? "Observed app window"}
                  draggable={false}
                />
                {feedback !== undefined && status.mode !== "paused" && (
                  <>
                    <AgentCursor
                      x={
                        (feedback.x + (feedback.kind === "target" ? feedback.width / 2 : 0)) *
                        feedbackScale
                      }
                      y={
                        (feedback.y + (feedback.kind === "target" ? feedback.height / 2 : 0)) *
                        feedbackScale
                      }
                      frame={fitted}
                    />
                    {feedback.kind === "pointer" && (
                      <span
                        key={feedback.id}
                        className="computer-preview__click"
                        style={{
                          left: feedback.x * feedbackScale,
                          top: feedback.y * feedbackScale
                        }}
                        aria-hidden
                      />
                    )}
                  </>
                )}
              </div>
            )}
          </div>
          <div className="browser-preview__tray-row">
            <button
              type="button"
              className="browser-preview__act"
              title="Minimize to app icon"
              aria-label="Minimize to app icon"
              onClick={() => setDismissed(activityKey)}
            >
              <X aria-hidden size={ICON.XS} />
            </button>
          </div>
          <ActivityPreviewChip
            mark={mark}
            name={appName}
            doing={control.error ?? doingWords(status, needsForeground)}
            title={status.target ?? undefined}
            actions={actions}
          />
        </ActivityPreviewShell>
      )}
    </AnimatePresence>
  );
}
