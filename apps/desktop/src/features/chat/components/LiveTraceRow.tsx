import { BareButton } from "@/components/ui/Button";
import { useSessionLiveStatus } from "@/hooks/useSessionLiveStatus";
import {
  foregroundRunControl,
  isImmediateLiveStep,
  quietStartDelayMs,
  sameLiveReadout,
  stripPresence,
  type LiveAnswerPhase,
  type LiveReadout
} from "@/domain/run/liveStatus";
import clsx from "clsx";
import { useMemo, useState } from "react";
import { usePresence, useReducedMotionConfig } from "motion/react";
import { splitMarkdownBubbles } from "@arden-hq/protocol/chat";
import { HOLD, MOTION } from "@/lib/motion/tokens";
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

const APPEAR_DELAY_MS = 200;
const QUIET_BEAT_MS = HOLD.quietBeat * 1000;
const STRIP_EXIT_MS = MOTION.snap * 1000;

export function LiveTraceRow({
  turnChildIds,
  answering,
  answerId = null
}: {
  turnChildIds: readonly string[];
  answering: boolean;
  answerId?: string | null;
}): React.JSX.Element | null {
  const reading = useStore(
    (state) =>
      state.running &&
      state.inputTakenRunId !== null &&
      state.inputTakenRunId === state.currentRunId
  );
  const answerOpen = useStore((state) => {
    if (!answering || answerId === null) return false;
    const message = state.messages.get(answerId);
    return message !== undefined && (message.turn === null || message.turn.endedAt === null);
  });
  const answerSuppressed = useStore((state) => {
    if (answerId === null) return false;
    return state.messages.get(answerId)?.suppressEntryMotion === true;
  });
  const answerContent = useStore((state) => {
    if (answerId === null) return "";
    return state.messages.get(answerId)?.content ?? "";
  });
  const bubbleCount = useMemo(
    () => (answerContent ? splitMarkdownBubbles(answerContent).length : 0),
    [answerContent]
  );
  const landed = answerId === null ? "none" : `${answerId}:${bubbleCount}`;
  const [present, safeToRemove] = usePresence();
  const reducedMotion = useReducedMotionConfig() ?? false;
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
  const ongoing = useStore((s) => {
    if (s.compacting) return null;
    const activeId = s.activeActivityId;
    if (activeId && turnChildIds.includes(activeId)) {
      const fromActive = ongoingForegroundCall(s.messages.get(activeId));
      if (fromActive !== null) return fromActive;
    }
    for (let index = turnChildIds.length - 1; index >= 0; index -= 1) {
      const id = turnChildIds[index];
      if (!id || id === activeId) continue;
      const call = ongoingForegroundCall(s.messages.get(id));
      if (call !== null) return call;
    }
    return null;
  });
  const onCard =
    useWaitsOnCard(ongoing?.id ?? "") && approvalPending && !serverStatus && !stopping && connected;
  let answer: LiveAnswerPhase = "none";
  if (answering) answer = answerOpen ? "streaming" : "settled";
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
      answer
    }
  });
  const [quietAfter, setQuietAfter] = useState<string | null>(() =>
    answerSuppressed && landed !== "none" ? landed : null
  );
  const effectiveStep = connected ? status.readout.step : "reconnecting";
  const presence = stripPresence({ step: effectiveStep, landed, quietAfter });
  if (effectiveStep !== "composing" && landed !== "none" && quietAfter !== landed) {
    setQuietAfter(landed);
  }
  useTimeout(() => setQuietAfter(landed), presence === "beat" ? QUIET_BEAT_MS : null, {
    restartOn: [landed]
  });
  const exitDelayMs = reducedMotion ? 0 : STRIP_EXIT_MS;
  useTimeout(() => safeToRemove?.(), present ? null : exitDelayMs);
  const live = present && (!connected || (status.visible && presence !== "beat"));
  const [held, setHeld] = useState(status.readout);
  if (live && !sameLiveReadout(held, status.readout)) setHeld(status.readout);
  const [shownTurnId, setShownTurnId] = useState(turnId);
  if (turnId !== null && turnId !== shownTurnId) setShownTurnId(turnId);
  const mirror = { sessionId, runId };
  if (live && onCard && ongoing !== null) return <LiveNeedRow item={ongoing} mirror={mirror} />;
  return (
    <LiveTraceRowView
      key={shownTurnId ?? "idle"}
      readout={live ? status.readout : held}
      out={!live}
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
  "board-live-row relative flex items-center w-full min-h-[var(--activity-row-height)] rounded-row text-start";
const LIVE_GLYPH =
  "board-live-row__glyph grid place-items-center size-[var(--trail-gutter)] flex-none text-muted";

export function LiveTraceRowView({
  readout,
  connected: surfaceConnected,
  out = false,
  mirror,
  onOpen
}: {
  readout: LiveReadout;
  connected?: boolean;
  out?: boolean;
  mirror?: WorkingStripTarget | undefined;
  onOpen?: (() => void) | undefined;
}): React.JSX.Element {
  const foregroundConnected = useStore((state) => state.connected);
  const connected = surfaceConnected ?? foregroundConnected;
  const shown = connected ? readout : RECONNECTING_READOUT;
  const label = shown.text;

  const [delayedVisible, setDelayedVisible] = useState(false);
  const [unlockedStep, setUnlockedStep] = useState<string | null>(null);
  const immediate = isImmediateLiveStep(shown.step);
  if (immediate && !delayedVisible) setDelayedVisible(true);
  const visible = immediate || delayedVisible;
  useTimeout(() => setDelayedVisible(true), visible ? null : APPEAR_DELAY_MS);
  const quietDelay = quietStartDelayMs(shown.step);
  useTimeout(
    () => setUnlockedStep(shown.step),
    quietDelay !== null && unlockedStep !== shown.step ? quietDelay : null
  );
  const quiet = quietDelay !== null && unlockedStep !== shown.step;
  const hasLabel = label.length > 0 && !quiet;
  const silentStrip = shown.step === "composing" || shown.step === "settling";
  const publishedText = visible && hasLabel && !out ? label : "";
  usePublishWorkingStripText(
    (visible && hasLabel && !out) || (silentStrip && !out) ? mirror : undefined,
    publishedText
  );
  return (
    <BareButton
      disabled={onOpen === undefined || out}
      onClick={onOpen}
      aria-label={label || "Working"}
      title={onOpen === undefined ? (shown.title ?? undefined) : "Show steps"}
      data-active={visible ? "true" : undefined}
      data-live-step={shown.step}
      data-out={out ? "" : undefined}
      aria-hidden={out || undefined}
      className={`${LIVE_ROW} gap-[var(--trail-gap)] enabled:cursor-pointer`}
      data-inset="live-row"
    >
      {visible && (
        <span className={LIVE_GLYPH}>
          <RunDotLoader work={shown.work} paused={shown.waiting || shown.step === "composing"} />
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
        {visible && hasLabel && (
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
