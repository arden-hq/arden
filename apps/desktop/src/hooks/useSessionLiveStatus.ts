import { useShallow } from "zustand/react/shallow";
import { useStore } from "@/stores";
import { useRunProgress } from "@/hooks/useRunProgress";
import { useHeldLiveReadout } from "@/hooks/useHeldLiveReadout";
import { conversationActivity } from "@/domain/run/conversationActivity";
import {
  agentsWorkingFor,
  DELEGATED_WORK_STATE,
  selectAgentActivityRows
} from "@/stores/background-agent-domain";
import {
  foregroundRunControl,
  NO_CONTROL_SIGNALS,
  primaryRunActivity,
  type LiveFacts,
  PRIMARY_RUN_CONTROL_KIND
} from "@/domain/run/liveStatus";
import { BACKGROUND_AGENT_STATUS } from "@/stores/activity-types";

export function useSessionLiveStatus({
  sessionId,
  runId,
  live,
  observeProgress = true,
  watch = false
}: {
  readonly sessionId: string | null;
  readonly runId: string | null;
  readonly live?: LiveFacts;
  readonly observeProgress?: boolean;
  readonly watch?: boolean;
}): {
  readonly readout: ReturnType<typeof primaryRunActivity>["readout"];
  readonly line: string | null;
  readonly startedAt: string | null;
  readonly stale: boolean;
  readonly terminal: boolean;
  readonly visible: boolean;
} {
  const current = useStore(
    useShallow((state) => conversationActivity({ state, sessionId, runId }))
  );
  const delegatedRuns = useStore((state) =>
    sessionId === null || runId !== null
      ? ""
      : agentsWorkingFor(selectAgentActivityRows(state), sessionId)
          .map((agent) => agent.activeRunId)
          .join(":")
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
  const progress = useRunProgress(live === undefined && observeProgress ? runId : null, {
    watch
  });
  const inferredControl = foregroundRunControl({
    ...NO_CONTROL_SIGNALS,
    approvalPending,
    connectionLabel: connectionLabel ?? null,
    stopping: stopping || childStatus === BACKGROUND_AGENT_STATUS.cancelRequested
  });
  const control =
    inferredControl.kind === PRIMARY_RUN_CONTROL_KIND.none &&
    childStatus === BACKGROUND_AGENT_STATUS.waiting
      ? { kind: "waiting" as const }
      : inferredControl;
  const foreground = live?.control ?? control;
  const selectedControl =
    foreground.kind === PRIMARY_RUN_CONTROL_KIND.none &&
    live?.answering === true &&
    (current.delegated === DELEGATED_WORK_STATE.waiting ||
      current.delegated === DELEGATED_WORK_STATE.stopping)
      ? { kind: current.delegated }
      : foreground;
  const delegatedProgress = useRunProgress(
    live !== undefined ? (current.delegatedRunId ?? null) : null,
    { watch }
  );
  const activity = primaryRunActivity({
    ...(live ?? { reading, work: "model", call: null, thinking: false, answering: false }),
    control: selectedControl,
    purpose: delegatedProgress.purpose ?? current.purpose,
    remainingWork: current.remainingWork,
    work:
      current.remainingWork && !live?.reading && !live?.thinking ? "tool" : (live?.work ?? "model")
  });
  const readout = useHeldLiveReadout({
    readout: activity.readout,
    boundary: `${sessionId}:${runId}:${delegatedRuns}:${progress.terminal}`,
    immediate: activity.immediate
  });
  return {
    readout,
    line: live === undefined && (runId === null || progress.terminal) ? null : readout.text,
    startedAt: progress.startedAt,
    stale: progress.stale,
    terminal: progress.terminal,
    visible: activity.visible
  };
}
