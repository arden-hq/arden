import { Button } from "@/components/ui/Button";
import { useSessionLiveStatus } from "@/hooks/useSessionLiveStatus";
import { foregroundRunControl, LIVE_STEP, type LiveReadout } from "@/domain/run/liveStatus";
import clsx from "clsx";
import { useState } from "react";
import { useTimeout } from "@/lib/react/useTimeout";
import { Clock } from "@/components/icons";
import { useStore } from "@/stores";
import { toggleWorkPeek } from "@/actions/workPeek";
import { BlurSwap } from "@/components/ui/BlurSwap";
import { RunDotLoader } from "@/components/ui/RunDotLoader";
import { ICON } from "@/lib/theme/icons";
import {
  selectForegroundApprovalCount,
  selectForegroundConnectionLabel,
  selectForegroundThinking
} from "@/features/chat/lib/foregroundRunStatus";
import { ongoingForegroundCall } from "@/features/chat/lib/workingLabel";
import { usePublishWorkingStripText, type WorkingStripTarget } from "@/stores/working-strip-text";
import { operationLabel, waitingCallVerb } from "@/domain/activity/operationLabel";
import { CallObject } from "@/components/domain/ActivityRows";
import { ReviewJump } from "@/components/domain/ApprovalRows";
import { useWaitsOnCard } from "@/components/domain/approvalCards";
import type { ActivityItem } from "@/stores";

const APPEAR_DELAY_MS = 350;

export function LiveTraceRow({
  turnChildIds,
  answering
}: {
  turnChildIds: readonly string[];
  answering: boolean;
}): React.JSX.Element | null {
  const reading = useStore(
    (state) =>
      state.running &&
      state.inputTakenRunId !== null &&
      state.inputTakenRunId === state.currentRunId
  );
  const activityMessage = useStore((s) => {
    const id = s.activeActivityId;
    if (!id || !turnChildIds.includes(id)) return null;
    return s.messages.get(id) ?? null;
  });
  const connected = useStore((state) => state.connected);
  const thinking = useStore(selectForegroundThinking);
  const approvalPending = useStore(selectForegroundApprovalCount) > 0;
  const sessionId = useStore((state) => state.currentSessionId);
  const runId = useStore((state) => state.currentRunId);
  const turnId = useStore((s) => s.currentTurnId);
  const compacting = useStore((s) => s.compacting);
  const serverStatus = useStore((state) => (state.running ? state.runStatusLine : null));
  const stopping = useStore(
    (state) => state.stoppingRunId !== null && state.stoppingRunId === state.currentRunId
  );
  const connectionLabel = useStore(selectForegroundConnectionLabel);
  const ongoing = compacting ? null : ongoingForegroundCall(activityMessage);
  const onCard =
    useWaitsOnCard(ongoing?.id ?? "") && approvalPending && !serverStatus && !stopping && connected;
  const status = useSessionLiveStatus({
    sessionId,
    runId,
    live: {
      control: foregroundRunControl({
        serverStatus,
        stopping,
        approvalPending,
        compacting,
        connectionLabel
      }),
      work: ongoing !== null ? "tool" : "model",
      reading,
      call: ongoing,
      thinking,
      answering
    }
  });
  if (!status.visible) return null;
  const mirror = { sessionId, runId };
  if (onCard && ongoing !== null) return <LiveNeedRow item={ongoing} mirror={mirror} />;
  return (
    <LiveTraceRowView
      key={turnId}
      readout={status.readout}
      mirror={mirror}
      onOpen={
        sessionId !== null && turnId !== null
          ? () => toggleWorkPeek({ sessionId, turnId })
          : undefined
      }
    />
  );
}

const RECONNECTING_READOUT: LiveReadout = {
  step: LIVE_STEP.reconnecting,
  text: "Reconnecting…",
  work: "model",
  waiting: true,
  title: null,
  callId: null
};

export function LiveTraceRowView({
  readout,
  connected: surfaceConnected,
  mirror,
  onOpen
}: {
  readout: LiveReadout;
  connected?: boolean;
  mirror?: WorkingStripTarget | undefined;
  onOpen?: (() => void) | undefined;
}): React.JSX.Element {
  const foregroundConnected = useStore((state) => state.connected);
  const connected = surfaceConnected ?? foregroundConnected;
  const shown = connected ? readout : RECONNECTING_READOUT;
  const label = shown.text;
  usePublishWorkingStripText(mirror, label);

  const [visible, setVisible] = useState(false);
  useTimeout(() => setVisible(true), APPEAR_DELAY_MS);
  return (
    <Button
      variant="bare"
      disabled={onOpen === undefined}
      onClick={onOpen}
      aria-label={label}
      title={onOpen === undefined ? (shown.title ?? undefined) : "Show steps"}
      data-active={visible ? "true" : undefined}
      className="board-live-row"
      data-inset="live-row"
    >
      {visible && (
        <span className="board-live-row__glyph">
          <RunDotLoader work={shown.work} paused={shown.waiting} />
        </span>
      )}
      <span
        aria-live="polite"
        aria-atomic="true"
        className={clsx("board-live-row__label", shown.waiting && "board-live-row__label--wait")}
      >
        {visible && (
          <BlurSwap swapKey={label} variant="drift" className="max-w-full">
            <span className={clsx("truncate", !shown.waiting && "dp-running-text")}>{label}</span>
          </BlurSwap>
        )}
      </span>
    </Button>
  );
}

function LiveNeedRow({ item, mirror }: { item: ActivityItem; mirror: WorkingStripTarget }) {
  const subject = operationLabel(item).subject;
  const detail = subject?.value ?? null;
  const future = waitingCallVerb(item);
  const label = detail ? `${future}, ${detail}` : future;
  usePublishWorkingStripText(mirror, label);
  return (
    <div className="board-live-row board-live-row--need" data-inset="live-row" data-active="true">
      <Button variant="bare" className="board-live-row__toggle" disabled aria-label={label}>
        <span className="board-live-row__glyph">
          <Clock size={ICON.SM} className="text-warn" />
        </span>
        <span className="board-trace-row__line">
          <span className="board-trace-row__verb dp-running-text">{future}</span>
          {subject && (
            <CallObject
              kind={subject.kind}
              value={subject.value}
              className="board-trace-row__detail"
            />
          )}
        </span>
      </Button>
      <ReviewJump toolId={item.id} />
    </div>
  );
}
