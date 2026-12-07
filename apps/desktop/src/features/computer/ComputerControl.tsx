import { useState } from "react";
import { usePollLoop } from "@/lib/react/usePollLoop";
import { AnimatePresence } from "motion/react";
import { attempt } from "@arden-hq/std/attempt";
import { AgentCursor } from "@/components/ui/AgentCursor";
import { Monitor } from "@/components/icons";
import { ICON } from "@/lib/theme/icons";
import {
  COMPUTER_ACTIVITY,
  COMPUTER_APP,
  COMPUTER_DELIVERY,
  COMPUTER_FEEDBACK,
  COMPUTER_MODE,
  COMPUTER_OPERATION,
  COMPUTER_PREVIEW,
  COMPUTER_SESSION,
  type ComputerFeedback,
  type ComputerFrameCapture,
  type ComputerSession,
  type ComputerStatus
} from "@arden-hq/protocol/computer";
import { Button } from "@/components/ui/Button";
import { StatusMark } from "@/components/ui/StatusMark";
import {
  ActivityPreviewGlow,
  ActivityPreviewShell,
  ActivityPreviewTray,
  ActivityPreviewWaiting
} from "@/components/ui/ActivityPreviewShell";
import { ActivityPreviewChip } from "@/components/ui/ActivityPreviewChip";
import type { ComputerControlState } from "@/hooks/useComputerControl";
import { usePreviewPosition, type PreviewPosition } from "@/hooks/usePreviewPosition";
import { readComputerPreview } from "@/api/computer";
import { PREVIEW_CARD } from "@/lib/shell/previewCard";

const CARD_WIDTH = PREVIEW_CARD.width;
const CARD_HEIGHT = PREVIEW_CARD.height;

type ClaimedSession = Extract<ComputerSession, { kind: typeof COMPUTER_SESSION.claimed }>;
type LocatedFeedback = Exclude<ComputerFeedback, { kind: typeof COMPUTER_FEEDBACK.unlocated }>;

function claimedSession(status: ComputerStatus | undefined): ClaimedSession | undefined {
  return status?.session.kind === COMPUTER_SESSION.claimed ? status.session : undefined;
}

function doingWords(
  status: ComputerStatus,
  session: ClaimedSession | undefined,
  needsForeground: boolean
): string {
  if (status.mode === COMPUTER_MODE.paused) return "You have control";
  if (needsForeground) return "Foreground requested";
  if (status.activity === COMPUTER_ACTIVITY.observing) return "Looking at the window";
  return session?.operation.kind === COMPUTER_OPERATION.labelled
    ? session.operation.label
    : "Looking at the window";
}

function locatedFeedback(session: ClaimedSession | undefined): LocatedFeedback | undefined {
  if (session?.operation.kind !== COMPUTER_OPERATION.labelled) return undefined;
  const feedback = session.operation.feedback;
  return feedback.kind === COMPUTER_FEEDBACK.unlocated ? undefined : feedback;
}

function chipActions(
  status: ComputerStatus | undefined,
  control: ComputerControlState
): Array<{ label: string; title: string; disabled: boolean; onClick: () => void }> {
  const paused = status?.mode === COMPUTER_MODE.paused;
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
}): React.JSX.Element {
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [frame, setFrame] = useState<{ image: ComputerFrameCapture; surface: string } | null>(null);
  const status = control.status;
  const session = claimedSession(status);
  const needsForeground =
    status?.mode === COMPUTER_MODE.ready &&
    session?.operation.kind === COMPUTER_OPERATION.labelled &&
    session.operation.delivery === COMPUTER_DELIVERY.foreground &&
    !status.foreground_allowed;
  const activityKey = session?.session_id ?? null;
  const shown = visible && dismissed !== activityKey;
  const drag = usePreviewPosition({
    position,
    onPositionChange,
    width: CARD_WIDTH,
    height: CARD_HEIGHT
  });
  const captured =
    session?.preview.kind === COMPUTER_PREVIEW.captured ? session.preview : undefined;
  const frameId = shown ? captured?.id : undefined;
  const surface = captured?.surface;
  const sessionId = session?.session_id;
  usePollLoop(
    (signal) => async () => {
      const next = await attempt(() => readComputerPreview(signal)).catch(() => undefined);
      if (signal.aborted || surface === undefined || frameId === undefined) return null;
      if (
        next?.kind === COMPUTER_PREVIEW.captured &&
        next.id === frameId &&
        next.session_id === sessionId
      ) {
        setFrame({ image: next, surface });
        return null;
      }
      return 1000;
    },
    {
      enabled: frameId !== undefined && surface !== undefined && frame?.image.id !== frameId,
      restartOn: [frameId, surface, sessionId, frame?.image.id]
    }
  );
  const image =
    frame !== null && frame.surface === surface && frame.image.session_id === sessionId
      ? frame.image
      : null;
  const marker = locatedFeedback(session);
  const feedback =
    image !== null &&
    marker !== undefined &&
    Math.abs(image.width / image.height - marker.frame.width / marker.frame.height) < 0.01
      ? marker
      : undefined;
  const scale = image === null ? 1 : Math.min(CARD_WIDTH / image.width, CARD_HEIGHT / image.height);
  const fitted =
    image === null ? null : { width: image.width * scale, height: image.height * scale };
  const feedbackScale =
    feedback === undefined || fitted === null ? 1 : fitted.width / feedback.frame.width;
  const application =
    session?.application.kind === COMPUTER_APP.identified ? session.application : undefined;
  const appName = application?.name ?? session?.target ?? "Computer control";
  const mark = application ? (
    <img className="browser-mark" src={application.icon} alt="" />
  ) : (
    <Monitor size={ICON.XS} aria-hidden />
  );
  const actions = chipActions(status, control);
  return (
    <AnimatePresence initial={false}>
      {visible && !shown && status !== undefined && (
        <Button
          variant="bare"
          key="computer-badge"
          className="computer-activity-badge grid place-items-center flex-none p-0 text-muted transition-[background,color,transform] duration-fast ease-out hover:text-ink active:scale-[var(--press-scale)] focus-visible:outline-none"
          title={`Show ${appName} activity`}
          style={{ left: drag.currentPosition.x, top: drag.currentPosition.y }}
          data-active={status.activity !== COMPUTER_ACTIVITY.idle ? "true" : undefined}
          data-paused={status.mode === COMPUTER_MODE.paused ? "true" : undefined}
          onClick={() => setDismissed(null)}
        >
          {application ? <img src={application.icon} alt="" /> : <Monitor size={ICON.XL} />}
          {status.activity !== COMPUTER_ACTIVITY.idle && (
            <StatusMark
              kind="dot"
              tone="accent"
              ringed
              className="absolute right-0.75 bottom-0.75 [--status-ground:var(--paper)]"
            />
          )}
        </Button>
      )}
      {shown && status !== undefined && image !== null && (
        <ActivityPreviewGlow
          key="computer-glow"
          src={image.data_url}
          active={
            status.mode !== COMPUTER_MODE.paused && status.activity !== COMPUTER_ACTIVITY.idle
          }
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
          active={status.activity !== COMPUTER_ACTIVITY.idle}
          dragging={drag.dragging}
          dragHandlers={drag.handlers}
          owner={status.mode === COMPUTER_MODE.paused ? "user" : "agent"}
        >
          <div className="absolute inset-0 grid place-items-center overflow-hidden rounded-[inherit] bg-[var(--media-background)] pointer-events-none [&_img]:block [&_img]:size-full">
            {image === null || fitted === null ? (
              <ActivityPreviewWaiting />
            ) : (
              <div className="relative flex-none overflow-hidden" style={fitted}>
                <img
                  src={image.data_url}
                  alt={session?.target ?? "Observed app window"}
                  draggable={false}
                />
                {feedback !== undefined && status.mode !== COMPUTER_MODE.paused && (
                  <>
                    <AgentCursor
                      x={
                        (feedback.x +
                          (feedback.kind === COMPUTER_FEEDBACK.target ? feedback.width / 2 : 0)) *
                        feedbackScale
                      }
                      y={
                        (feedback.y +
                          (feedback.kind === COMPUTER_FEEDBACK.target ? feedback.height / 2 : 0)) *
                        feedbackScale
                      }
                      frame={fitted}
                    />
                    {feedback.kind === COMPUTER_FEEDBACK.pointer && (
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
          <ActivityPreviewTray
            dismissLabel="Minimize to app icon"
            onDismiss={() => setDismissed(activityKey)}
          />
          <ActivityPreviewChip
            mark={mark}
            name={appName}
            doing={control.error ?? doingWords(status, session, needsForeground)}
            title={session?.target}
            actions={actions}
          />
        </ActivityPreviewShell>
      )}
    </AnimatePresence>
  );
}
