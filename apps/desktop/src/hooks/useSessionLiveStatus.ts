import { useShallow } from "zustand/react/shallow";
import { useStore } from "@/stores";
import { useRunProgress } from "@/hooks/useRunProgress";
import { useHeldLiveReadout } from "@/hooks/useHeldLiveReadout";
import { conversationActivity } from "@/domain/run/conversationActivity";
import { selectAgentActivityRows } from "@/stores/background-agent-domain";
import {
  foregroundRunControl,
  NO_CONTROL_SIGNALS,
  primaryRunActivity,
  type LiveFacts
} from "@/domain/run/liveStatus";
import { BACKGROUND_AGENT_STATUS } from "@/stores/activity-types";

export function useSessionLiveStatus({
  sessionId,
  runId,
  live,
  observeProgress = true
}: {
  readonly sessionId: string | null;
  readonly runId: string | null;
  readonly live?: LiveFacts;
  readonly observeProgress?: boolean;
}): {
  readonly readout: ReturnType<typeof primaryRunActivity>["readout"];
  readonly line: string | null;
  readonly startedAt: string | null;
  readonly stale: boolean;
  readonly terminal: boolean;
  readonly visible: boolean;
} {
  const subject = useStore(
    useShallow((state) => conversationActivity({ state, sessionId, runId }))
  );
  const approvalPending = useStore(
    (state) =>
      runId !== null &&
      state.pendingApprovals.some(
        (approval) =>
          approval.runId === runId && (!approval.sessionId || approval.sessionId === sessionId)
      )
  );
  const connectionLabel = useStore((state) =>
    runId === null
      ? undefined
      : state.pendingConnections.find((connection) => connection.runId === runId)?.label
  );
  const stopping = useStore((state) => runId !== null && state.stoppingRunId === runId);
  const reading = useStore(
    (state) =>
      runId !== null &&
      state.currentSessionId === sessionId &&
      state.running &&
      state.currentRunId === runId &&
      state.inputTakenRunId === runId
  );
  const childStatus = useStore((state) =>
    sessionId === null || runId === null
      ? undefined
      : Object.values(selectAgentActivityRows(state)).find(
          (agent) => agent.childSessionId === sessionId && agent.activeRunId === runId
        )?.status
  );
  const progress = useRunProgress(live === undefined && observeProgress ? runId : null);
  const inferredControl = foregroundRunControl({
    ...NO_CONTROL_SIGNALS,
    approvalPending,
    connectionLabel: connectionLabel ?? null,
    stopping: stopping || childStatus === BACKGROUND_AGENT_STATUS.cancelRequested
  });
  const control =
    inferredControl.kind === "none" && childStatus === BACKGROUND_AGENT_STATUS.waiting
      ? { kind: "waiting" as const }
      : inferredControl;
  const foreground = live?.control ?? control;
  const delegatedState = subject.kind === "idle" ? undefined : subject.delegated;
  const delegatedControl =
    delegatedState === "waiting" || delegatedState === "stopping" ? delegatedState : undefined;
  const selectedControl =
    foreground.kind === "none" &&
    delegatedControl !== undefined &&
    (live === undefined ||
      live.answer !== "none" ||
      runId === null ||
      delegatedControl === "waiting")
      ? { kind: delegatedControl }
      : foreground;
  const ownInactive = runId === null || progress.terminal;
  const needsDelegatedProgress =
    subject.kind === "delegated" &&
    (live !== undefined || observeProgress) &&
    ((!subject.hasSnapshot && subject.purpose === null) ||
      (ownInactive && progress.startedAt === null));
  const delegatedRunId = needsDelegatedProgress ? subject.runId : null;
  const delegatedProgress = useRunProgress(delegatedRunId);
  let purpose: string | null = null;
  if (subject.kind === "delegated") {
    purpose =
      subject.purpose ??
      (subject.hasSnapshot ? null : delegatedProgress.purpose) ??
      subject.fallbackPurpose;
  } else if (subject.kind === "own") {
    purpose = subject.hasSnapshot ? subject.purpose : progress.purpose;
  }
  const remainingWork =
    subject.kind === "delegated" || (subject.kind === "own" && subject.activeTools);
  const activity = primaryRunActivity({
    ...(live ?? { reading, work: "model", call: null, thinking: false, answer: "none" }),
    control: selectedControl,
    purpose,
    remainingWork,
    runId,
    work: remainingWork && !live?.reading && !live?.thinking ? "tool" : (live?.work ?? "model")
  });
  const subjectRunId = subject.kind === "delegated" ? subject.runId : null;
  const readout = useHeldLiveReadout({
    readout: activity.readout,
    boundary: `${sessionId}:${runId}:${subjectRunId}:${progress.terminal}`,
    immediate: activity.immediate
  });
  const delegatedActive = subject.kind === "delegated";
  const hasLivePurpose =
    (subject.kind === "delegated" || subject.kind === "own") && subject.purpose !== null;
  return {
    readout,
    line: live === undefined && ownInactive && !delegatedActive ? null : readout.text,
    startedAt: ownInactive
      ? (delegatedProgress.startedAt ?? progress.startedAt)
      : progress.startedAt,
    stale: (delegatedRunId !== null ? delegatedProgress.stale : progress.stale) && !hasLivePurpose,
    terminal: progress.terminal && !delegatedActive,
    visible: activity.visible
  };
}
