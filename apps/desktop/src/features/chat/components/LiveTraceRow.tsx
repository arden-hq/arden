import { BareButton } from "@/components/ui/Button";
import { useSessionLiveStatus } from "@/hooks/useSessionLiveStatus";
import { foregroundRunControl, quietStartDelayMs, type LiveReadout } from "@/domain/run/liveStatus";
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
import { ongoingForegroundCall } from "@/features/chat/lib/messageShared";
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
  step: "reconnecting",
  text: "Reconnecting…",
  work: "model",
  waiting: true,
  title: null,
  callId: null
};

const LIVE_ROW =
  "board-live-row relative flex items-center w-full min-h-[var(--activity-row-height)] rounded-row text-start transition-[background] duration-[var(--motion-snap)] ease-[var(--smooth-out)]";
const LIVE_GLYPH =
  "board-live-row__glyph grid place-items-center size-[var(--trail-gutter)] flex-none text-muted";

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

  const [startedAt] = useState(Date.now);
  const [now, setNow] = useState(startedAt);
  const [revealedFallback, setRevealedFallback] = useState(false);
  const [visible, setVisible] = useState(false);
  useTimeout(() => setVisible(true), APPEAR_DELAY_MS);
  const quietDelay = revealedFallback ? null : quietStartDelayMs(shown.step);
  const quietUntil = quietDelay !== null ? startedAt + quietDelay : null;
  const quiet = quietUntil !== null && now < quietUntil;
  useTimeout(
    () => {
      setNow(Date.now());
      setRevealedFallback(true);
    },
    quiet ? { at: quietUntil } : null
  );
  return (
    <BareButton
      disabled={onOpen === undefined}
      onClick={onOpen}
      aria-label={label}
      title={onOpen === undefined ? (shown.title ?? undefined) : "Show steps"}
      data-active={visible ? "true" : undefined}
      className={`${LIVE_ROW} gap-[var(--trail-gap)] enabled:cursor-pointer`}
      data-inset="live-row"
    >
      {visible && (
        <span className={LIVE_GLYPH}>
          <RunDotLoader work={shown.work} paused={shown.waiting} />
        </span>
      )}
      <span
        aria-live="polite"
        aria-atomic="true"
        className={clsx(
          "board-live-row__label flex-initial min-w-0 truncate type-trail-active has-[[data-leaving]]:overflow-visible has-[[data-leaving]]:[text-overflow:clip]",
          shown.waiting ? "text-warn" : "text-ink"
        )}
      >
        {visible && !quiet && (
          <BlurSwap swapKey={label} variant="drift" className="max-w-full">
            <span className={clsx("truncate", !shown.waiting && "dp-running-text")}>{label}</span>
          </BlurSwap>
        )}
      </span>
    </BareButton>
  );
}

function LiveNeedRow({ item, mirror }: { item: ActivityItem; mirror: WorkingStripTarget }) {
  const subject = operationLabel(item).subject;
  const detail = subject?.value ?? null;
  const future = waitingCallVerb(item);
  const label = detail ? `${future}, ${detail}` : future;
  usePublishWorkingStripText(mirror, label);
  return (
    <div className={`${LIVE_ROW} col-span-full gap-2`} data-inset="live-row" data-active="true">
      <BareButton
        className="flex flex-1 items-center gap-[var(--trail-gap)] min-w-0 p-0 text-left disabled:cursor-default"
        disabled
        aria-label={label}
      >
        <span className={LIVE_GLYPH}>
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
      </BareButton>
      <ReviewJump toolId={item.id} />
    </div>
  );
}
