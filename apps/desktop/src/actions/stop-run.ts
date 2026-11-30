import { activeRunId } from "@arden-hq/protocol/sessions";
import type { SessionListItem } from "@/api/types";
import { appendError } from "@/actions/_shared";
import { RUN_NOT_FOUND, cancelRun } from "@/api/chat";
import { getState, setState, type BackgroundAgent } from "@/stores";
import {
  reduceRunCompleted,
  reduceRunStopCleared,
  reduceRunStopRequested
} from "@/stores/run-lifecycle";
import { backgroundAgentKey } from "@/stores/background-agent-domain";
import { BACKGROUND_AGENT_STATUS } from "@/stores/activity-types";
import { userErrorText } from "@/lib/format/userErrorText";
import { reportActionFailure } from "@/lib/format/actionFailure";
import { showNotice } from "@/lib/toast/toast";
import { sessionById } from "@/stores/session-sets";

const listedRunId = (session: SessionListItem | undefined): string | null =>
  session === undefined ? null : activeRunId(session.run);

export async function stopRun(): Promise<void> {
  const s = getState();
  const sessionId = s.currentSessionId;
  const capturedRunId = s.currentRunId;
  const capturedTurnId = s.currentTurnId;
  const runId =
    capturedRunId ?? (sessionId ? listedRunId(sessionById(s.sessions, sessionId)) : null);
  if (!runId && !sessionId) return;
  if (runId) setState((state) => reduceRunStopRequested(state, runId));
  const clearStoppedRun = () => {
    if (!runId) return;
    const latest = getState();
    const sameRun =
      latest.currentSessionId === sessionId &&
      latest.currentRunId === capturedRunId &&
      latest.currentTurnId === capturedTurnId;
    const turnId = sameRun ? capturedTurnId : null;
    if (sameRun) latest.endTurn(Date.now(), turnId);
    setState((state) =>
      reduceRunCompleted(state, {
        runId,
        turnId,
        sessionId
      })
    );
  };
  try {
    await cancelRun(runId, sessionId);
    clearStoppedRun();
  } catch (error) {
    const message = userErrorText(error);
    if (message === RUN_NOT_FOUND) {
      clearStoppedRun();
      return;
    }
    if (runId) {
      setState((state) => reduceRunStopCleared(state, runId));
    }
    if (getState().currentSessionId === sessionId) {
      appendError(message);
    }
  }
}

export async function cancelAgent(agent: BackgroundAgent): Promise<boolean> {
  const s = getState();
  if (!agent.childSessionId || agent.status !== BACKGROUND_AGENT_STATUS.running) return false;
  const key = backgroundAgentKey(agent.sessionId, agent.taskId);
  s.upsertBackgroundAgent({
    ...agent,
    status: BACKGROUND_AGENT_STATUS.cancelRequested,
    updatedAt: Date.now()
  });
  const requested = getState().backgroundAgents.rows[key];
  try {
    await cancelRun(null, agent.childSessionId);
    return true;
  } catch (error) {
    const current = getState().backgroundAgents.rows[key];
    if (current === requested && current?.status === BACKGROUND_AGENT_STATUS.cancelRequested) {
      getState().upsertBackgroundAgent({ ...agent, updatedAt: Date.now() });
    }
    showNotice(
      {
        title: "Couldn’t stop the agent",
        detail: reportActionFailure("stop background agent", error, {
          context: { sessionId: agent.childSessionId },
          refused: "It may have finished already."
        }),
        status: { word: "failed", tone: "danger" }
      },
      `agent-stop-fail:${key}`
    );
    return false;
  }
}
