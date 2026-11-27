import type { FramedChatProjectionEvent } from "@arden-hq/protocol";
import { isForegroundRunStatus, isTerminalRunStatus } from "@arden-hq/protocol/runs";
import { nextReadingRunId } from "@/lib/readingMessage";
import type { ApprovalState } from "@/stores/activity-types";
import { withLocalOpenedTurn } from "@/stores/local-transcript";
import { commitChanged, type TranscriptCommitted } from "@/stores/transcript-commit";
import type { State } from "@/stores/types";

export type RunLifecyclePatch = Partial<
  TranscriptCommitted &
    Pick<
      State,
      | "running"
      | "currentRunId"
      | "currentTurnId"
      | "inputTakenRunId"
      | "runStatusLine"
      | "activeRunSessionIds"
      | "pendingApprovals"
      | "decisionReceipts"
      | "pendingConnections"
      | "focusedApproval"
      | "queuedMessages"
      | "stoppingRunId"
      | "terminalRunIds"
      | "activeActivityId"
      | "compacting"
      | "compactingSince"
      | "localTranscript"
    >
>;
type SessionRunningState = Pick<State, "currentSessionId" | "running" | "activeRunSessionIds">;
interface RunEnd {
  runId: string | null;
  turnId: string | null;
  sessionId: string | null;
}
interface RunStatusSnapshot extends RunEnd {
  sessionId: string;
  status: string | null;
}

const sameSet = (a: Set<string>, b: Set<string>) =>
  a === b || (a.size === b.size && [...a].every((x) => b.has(x)));
const clearedStop = (state: State, runId: string | null | undefined) =>
  runId && state.stoppingRunId === runId ? null : state.stoppingRunId;

export const selectIsSessionRunning = (
  state: SessionRunningState,
  sessionId: string | null | undefined
): boolean =>
  sessionId != null &&
  (sessionId === state.currentSessionId ? state.running : state.activeRunSessionIds.has(sessionId));
export const selectCurrentSessionRunning = (state: SessionRunningState): boolean =>
  state.currentSessionId === null
    ? state.running
    : selectIsSessionRunning(state, state.currentSessionId);
export const focusedApprovalPending = (
  state: Pick<State, "focusedApproval">,
  approvals: readonly ApprovalState[]
): boolean =>
  state.focusedApproval !== null &&
  approvals.some(
    (a) => a.toolId === state.focusedApproval?.toolId && a.runId === state.focusedApproval?.runId
  );
export const reduceCompacting = (state: State, compacting: boolean): RunLifecyclePatch => ({
  compacting,
  compactingSince: compacting ? (state.compactingSince ?? Date.now()) : null
});

export function reduceRunStarted(
  state: State,
  input: { runId: string | null; turnId: string | null; sessionId: string }
): RunLifecyclePatch {
  if (input.runId && state.terminalRunIds.has(input.runId))
    return state.stoppingRunId === input.runId ? { stoppingRunId: null } : {};
  const applies = state.currentSessionId === null || state.currentSessionId === input.sessionId;
  const activeRunSessionIds = new Set(state.activeRunSessionIds).add(input.sessionId);
  const currentTurnId = !applies
    ? state.currentTurnId
    : (input.turnId ??
      (input.runId === state.currentRunId || (state.running && state.currentRunId === null)
        ? state.currentTurnId
        : null));
  return {
    running: applies ? true : state.running,
    currentRunId: applies ? input.runId : state.currentRunId,
    currentTurnId,
    inputTakenRunId: applies ? null : state.inputTakenRunId,
    ...(applies && state.currentRunId !== input.runId ? { compacting: false } : {}),
    activeRunSessionIds,
    stoppingRunId: clearedStop(state, input.runId),
    ...(applies ? activateTurnMessages(state, currentTurnId, input.runId) : {})
  };
}

export function reduceRunThinking(
  state: State,
  input: { runId: string; sessionId: string }
): RunLifecyclePatch {
  if (
    (state.currentSessionId !== null && state.currentSessionId !== input.sessionId) ||
    (!state.running && state.currentRunId !== input.runId) ||
    (state.currentRunId && state.currentRunId !== input.runId)
  )
    return {};
  return {
    running: true,
    currentRunId: input.runId,
    activeRunSessionIds: new Set(state.activeRunSessionIds).add(input.sessionId)
  };
}

export function reduceReadingMessage(
  state: State,
  event: FramedChatProjectionEvent
): RunLifecyclePatch {
  const inputTakenRunId =
    nextReadingRunId({
      current: state.inputTakenRunId ?? undefined,
      currentRunId: state.running ? (state.currentRunId ?? undefined) : undefined,
      event
    }) ?? null;
  return inputTakenRunId === state.inputTakenRunId ? {} : { inputTakenRunId };
}

export const reduceStreamLive = (state: State): RunLifecyclePatch =>
  state.runStatusLine === null ? {} : { runStatusLine: null };

export function isCurrentRunIdentity(
  state: State,
  input: { runId: string; turnId: string | null; sessionId: string | null }
): boolean {
  if (
    (!state.running && state.currentRunId === null) ||
    (input.sessionId && state.currentSessionId && input.sessionId !== state.currentSessionId) ||
    (state.currentRunId && state.currentRunId !== input.runId)
  )
    return false;
  return state.currentTurnId === null || state.currentTurnId === input.turnId;
}

export function reduceRunStatus(
  state: State,
  input: { activeRuns: RunStatusSnapshot[] }
): RunLifecyclePatch {
  let terminalRunIds = state.terminalRunIds;
  const activeRuns: RunStatusSnapshot[] = [];
  const terminalRuns: RunStatusSnapshot[] = [];
  for (const run of input.activeRuns) {
    if (run.runId && run.status != null && isTerminalRunStatus(run.status)) {
      if (!hasMismatchedCurrentTurn(state, run))
        terminalRunIds = addTerminalRunId(terminalRunIds, run.runId);
      terminalRuns.push(run);
    } else if (isForegroundRunStatus(run.status) && !(run.runId && terminalRunIds.has(run.runId)))
      activeRuns.push(run);
  }
  let activeRunSessionIds = new Set(activeRuns.map((run) => run.sessionId));
  const current = state.currentSessionId
    ? activeRuns.find((r) => r.sessionId === state.currentSessionId)
    : undefined;
  const terminalCurrent = current
    ? undefined
    : terminalRuns.find((r) => matchesCurrentRun(state, r));
  const staleCurrentTerminal = terminalRuns.some(
    (r) => r.runId === state.currentRunId && hasMismatchedCurrentTurn(state, r)
  );
  if (
    !current &&
    !terminalCurrent &&
    state.currentSessionId &&
    state.running &&
    (!state.currentRunId || staleCurrentTerminal)
  )
    activeRunSessionIds.add(state.currentSessionId);
  if (sameSet(activeRunSessionIds, state.activeRunSessionIds))
    activeRunSessionIds = state.activeRunSessionIds;
  const basePatch: RunLifecyclePatch = {
    ...(activeRunSessionIds !== state.activeRunSessionIds ? { activeRunSessionIds } : {}),
    ...(terminalRunIds !== state.terminalRunIds ? { terminalRunIds } : {})
  };
  const endedRunId =
    terminalCurrent?.runId ??
    (state.currentSessionId &&
    state.running &&
    state.currentRunId &&
    !staleCurrentTerminal &&
    !current
      ? state.currentRunId
      : undefined);
  if (endedRunId !== undefined || terminalCurrent !== undefined) {
    return {
      ...basePatch,
      running: false,
      currentRunId: null,
      currentTurnId: null,
      inputTakenRunId: null,
      compacting: false,
      stoppingRunId: clearedStop(state, endedRunId)
    };
  }
  if (!current) return basePatch;
  const runId = current.runId ?? state.currentRunId;
  const currentTurnId =
    current.turnId ??
    (runId === state.currentRunId || (state.running && state.currentRunId === null)
      ? state.currentTurnId
      : null);
  return {
    ...basePatch,
    running: true,
    currentRunId: runId,
    currentTurnId,
    ...(current.runId && current.runId !== state.currentRunId ? { compacting: false } : {}),
    ...activateTurnMessages(state, currentTurnId, runId)
  };
}

export const reduceRunCompleted = (state: State, input: RunEnd): RunLifecyclePatch =>
  reduceForegroundInactiveRun(state, input, true);
export const reduceRunFailed = (state: State, input: RunEnd): RunLifecyclePatch =>
  reduceForegroundInactiveRun(state, input, true);
export const reduceForegroundRunCleared = (state: State, input: RunEnd): RunLifecyclePatch =>
  reduceForegroundInactiveRun(state, input, false);
export const reduceRunStopRequested = (state: State, runId: string): RunLifecyclePatch =>
  state.currentRunId && state.currentRunId !== runId ? {} : { stoppingRunId: runId };
export const reduceRunStopCleared = (state: State, runId: string): RunLifecyclePatch =>
  state.stoppingRunId !== runId ? {} : { stoppingRunId: null };

function reduceForegroundInactiveRun(
  state: State,
  input: RunEnd,
  terminal: boolean
): RunLifecyclePatch {
  const clearSession = (id: string | null | undefined) => {
    const next = new Set(state.activeRunSessionIds);
    if (id) next.delete(id);
    return next;
  };
  const nextTerminals =
    terminal && input.runId
      ? addTerminalRunId(state.terminalRunIds, input.runId)
      : state.terminalRunIds;
  const terminalPatch =
    nextTerminals !== state.terminalRunIds ? { terminalRunIds: nextTerminals } : {};
  if (
    !input.runId &&
    input.sessionId &&
    state.currentSessionId &&
    input.sessionId !== state.currentSessionId
  )
    return { activeRunSessionIds: clearSession(input.sessionId) };
  if (
    input.runId &&
    input.sessionId &&
    state.currentSessionId &&
    input.sessionId !== state.currentSessionId &&
    state.currentRunId !== input.runId
  )
    return { activeRunSessionIds: clearSession(input.sessionId), ...terminalPatch };
  if (input.runId && state.currentRunId && state.currentRunId !== input.runId)
    return !input.sessionId || input.sessionId === state.currentSessionId
      ? terminalPatch
      : { activeRunSessionIds: clearSession(input.sessionId), ...terminalPatch };
  if (state.currentTurnId !== null && input.turnId !== state.currentTurnId) return {};
  return {
    running: false,
    currentRunId: null,
    currentTurnId: null,
    inputTakenRunId: null,
    compacting: false,
    activeRunSessionIds: clearSession(input.sessionId ?? state.currentSessionId),
    queuedMessages: state.queuedMessages,
    stoppingRunId: clearedStop(state, input.runId),
    ...terminalPatch
  };
}

function addTerminalRunId(previous: Set<string>, runId: string): Set<string> {
  const next = new Set(previous).add(runId);
  while (next.size > 200) {
    const oldest = next.values().next().value;
    if (!oldest) break;
    next.delete(oldest);
  }
  return next;
}

const matchesCurrentRun = (state: State, run: RunStatusSnapshot): boolean =>
  !(state.currentSessionId && state.currentSessionId !== run.sessionId) &&
  !(state.currentRunId && state.currentRunId !== run.runId) &&
  !(state.currentTurnId !== null && state.currentTurnId !== run.turnId) &&
  (state.currentRunId ? true : selectCurrentSessionRunning(state));

const hasMismatchedCurrentTurn = (state: State, run: RunStatusSnapshot): boolean =>
  Boolean(state.currentRunId && run.runId === state.currentRunId) &&
  !(state.currentSessionId && run.sessionId !== state.currentSessionId) &&
  state.currentTurnId !== null &&
  state.currentTurnId !== run.turnId;

function activateTurnMessages(
  state: State,
  turnId: string | null,
  runId: string | null
): RunLifecyclePatch {
  if (turnId === null) return {};
  const owner = state.messages.get(turnId);
  const localTranscript =
    owner && owner.turn !== null && runId !== null
      ? withLocalOpenedTurn(state.localTranscript, owner, runId)
      : state.localTranscript;
  if (owner?.turn?.endedAt == null)
    return localTranscript === state.localTranscript ? {} : { localTranscript };
  const messages = new Map(state.messages).set(turnId, {
    ...owner,
    turn: { ...owner.turn, endedAt: null, durationMs: null }
  });
  return {
    ...commitChanged(state, messages, [turnId]),
    ...(localTranscript === state.localTranscript ? {} : { localTranscript })
  };
}
