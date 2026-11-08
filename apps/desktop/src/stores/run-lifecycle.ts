import type { ServerEvent } from "@arden-hq/protocol";
import { nextReadingRunId } from "@/lib/readingMessage";
import { QUEUE_CAP } from "@/stores/queue-cap";
import { isForegroundRunStatus, isTerminalRunStatus } from "@arden-hq/protocol/runs";
import { approvalAnsweredBy, type ApprovalAddress } from "@/domain/approval/approvalSnapshot";
import type { ApprovalState, QueuedMessage, QueuedMessageStatus, State } from "@/stores/types";
import { commitTranscript, type TranscriptCommitted } from "@/stores/transcript-commit";
import { withLocalOpenedTurn } from "@/stores/local-transcript";

type RunLifecyclePatch = Partial<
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

function focusedApprovalPending(
  state: Pick<State, "focusedApproval">,
  approvals: readonly ApprovalState[]
): boolean {
  const selected = state.focusedApproval;
  return (
    selected !== null &&
    approvals.some(
      (approval) => approval.toolId === selected.toolId && approval.runId === selected.runId
    )
  );
}

export function reduceCompacting(state: State, compacting: boolean): RunLifecyclePatch {
  return {
    compacting,
    compactingSince: compacting ? (state.compactingSince ?? Date.now()) : null
  };
}

export interface RunStatusSnapshot {
  runId?: string | null | undefined;
  turnId?: string | null | undefined;
  sessionId: string;
  status?: string | null | undefined;
}

export function reduceRunStarted(
  state: State,
  input: { runId: string | null; turnId?: string | null | undefined; sessionId: string }
): RunLifecyclePatch {
  if (input.runId && state.terminalRunIds.has(input.runId)) {
    return state.stoppingRunId === input.runId ? { stoppingRunId: null } : {};
  }

  const appliesToCurrentSession =
    state.currentSessionId === null || state.currentSessionId === input.sessionId;
  const activeRunSessionIds = new Set(state.activeRunSessionIds);
  activeRunSessionIds.add(input.sessionId);
  const pendingApprovals = appliesToCurrentSession
    ? state.pendingApprovals.filter(
        (approval) =>
          approval.source === "deferred" ||
          (approval.sessionId !== undefined && approval.sessionId !== input.sessionId) ||
          approval.runId === input.runId
      )
    : state.pendingApprovals;
  const pendingConnections = appliesToCurrentSession
    ? state.pendingConnections.filter(
        (connection) =>
          connection.decisionDelivery === "deferred" ||
          (connection.sessionId !== undefined && connection.sessionId !== input.sessionId) ||
          connection.runId === input.runId
      )
    : state.pendingConnections;
  const focused = focusedApprovalPending(state, pendingApprovals);
  const currentTurnId = appliesToCurrentSession ? turnIdForStartedRun(state, input) : null;

  return {
    running: appliesToCurrentSession ? true : state.running,
    currentRunId: appliesToCurrentSession ? input.runId : state.currentRunId,
    currentTurnId: appliesToCurrentSession ? currentTurnId : state.currentTurnId,
    inputTakenRunId: appliesToCurrentSession ? null : state.inputTakenRunId,
    ...(appliesToCurrentSession && state.currentRunId !== input.runId ? { compacting: false } : {}),
    activeRunSessionIds,
    pendingApprovals,
    pendingConnections,
    focusedApproval: focused ? state.focusedApproval : null,
    stoppingRunId: input.runId && state.stoppingRunId === input.runId ? null : state.stoppingRunId,
    ...(appliesToCurrentSession ? activateTurnMessages(state, currentTurnId, input.runId) : {})
  };
}

export function reduceRunThinking(
  state: State,
  input: { runId: string; sessionId: string }
): RunLifecyclePatch {
  const appliesToCurrentSession =
    state.currentSessionId === null || state.currentSessionId === input.sessionId;
  if (!appliesToCurrentSession) return {};
  if (!state.running && state.currentRunId !== input.runId) return {};
  if (state.currentRunId && state.currentRunId !== input.runId) return {};

  const activeRunSessionIds = new Set(state.activeRunSessionIds);
  activeRunSessionIds.add(input.sessionId);

  return {
    running: true,
    currentRunId: input.runId,
    activeRunSessionIds
  };
}

export function reduceReadingMessage(state: State, event: ServerEvent): RunLifecyclePatch {
  const inputTakenRunId =
    nextReadingRunId({
      current: state.inputTakenRunId ?? undefined,
      currentRunId: state.running ? (state.currentRunId ?? undefined) : undefined,
      event
    }) ?? null;
  return inputTakenRunId === state.inputTakenRunId ? {} : { inputTakenRunId };
}

export function reduceStreamLive(state: State): RunLifecyclePatch {
  return state.runStatusLine === null ? {} : { runStatusLine: null };
}

export function isCurrentRunIdentity(
  state: State,
  input: { runId: string; turnId: string | null; sessionId?: string | null | undefined }
): boolean {
  if (!state.running && state.currentRunId === null) return false;
  if (input.sessionId && state.currentSessionId && input.sessionId !== state.currentSessionId) {
    return false;
  }
  if (state.currentRunId && state.currentRunId !== input.runId) return false;
  if (state.currentTurnId !== null && state.currentTurnId !== input.turnId) return false;
  return true;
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
      if (!hasMismatchedCurrentTurn(state, run)) {
        terminalRunIds = addTerminalRunId(terminalRunIds, run.runId);
      }
      terminalRuns.push(run);
      continue;
    }
    if (!isForegroundRunStatus(run.status)) continue;
    if (run.runId && terminalRunIds.has(run.runId)) continue;
    activeRuns.push(run);
  }

  let activeRunSessionIds = new Set(activeRuns.map((run) => run.sessionId));
  const current = state.currentSessionId
    ? activeRuns.find((run) => run.sessionId === state.currentSessionId)
    : undefined;
  const terminalCurrentRun = current
    ? null
    : (terminalRuns.find((run) => matchesCurrentRun(state, run)) ?? null);
  const hasStaleCurrentTerminal = terminalRuns.some(
    (run) => run.runId === state.currentRunId && hasMismatchedCurrentTurn(state, run)
  );
  if (
    !current &&
    !terminalCurrentRun &&
    state.currentSessionId &&
    state.running &&
    (!state.currentRunId || hasStaleCurrentTerminal)
  ) {
    activeRunSessionIds.add(state.currentSessionId);
  }
  if (setsEqual(activeRunSessionIds, state.activeRunSessionIds)) {
    activeRunSessionIds = state.activeRunSessionIds;
  }
  const activeRunSessionIdsPatch =
    activeRunSessionIds !== state.activeRunSessionIds ? { activeRunSessionIds } : {};

  if (terminalCurrentRun) {
    return {
      ...activeRunSessionIdsPatch,
      running: false,
      currentRunId: null,
      currentTurnId: null,
      inputTakenRunId: null,
      compacting: false,
      ...clearWaitsForRun(state, terminalCurrentRun),
      stoppingRunId:
        terminalCurrentRun.runId && state.stoppingRunId === terminalCurrentRun.runId
          ? null
          : state.stoppingRunId,
      ...(terminalRunIds !== state.terminalRunIds ? { terminalRunIds } : {})
    };
  }

  if (
    state.currentSessionId &&
    state.running &&
    state.currentRunId &&
    !hasStaleCurrentTerminal &&
    !current
  ) {
    return {
      ...activeRunSessionIdsPatch,
      running: false,
      currentRunId: null,
      currentTurnId: null,
      inputTakenRunId: null,
      compacting: false,
      stoppingRunId: state.stoppingRunId === state.currentRunId ? null : state.stoppingRunId,
      ...(terminalRunIds !== state.terminalRunIds ? { terminalRunIds } : {})
    };
  }

  return {
    ...activeRunSessionIdsPatch,
    ...(current ? activeRunPatch(state, current) : {}),
    ...(terminalRunIds !== state.terminalRunIds ? { terminalRunIds } : {})
  };
}

function setsEqual(a: Set<string>, b: Set<string>): boolean {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (const item of a) {
    if (!b.has(item)) return false;
  }
  return true;
}

export function reduceRunCompleted(
  state: State,
  input: {
    runId: string | null;
    turnId?: string | null | undefined;
    sessionId?: string | null | undefined;
    clearApprovals?: boolean;
  }
): RunLifecyclePatch {
  return reduceForegroundInactiveRun(state, input, true);
}

export function reduceRunFailed(
  state: State,
  input: {
    runId: string | null;
    turnId?: string | null | undefined;
    sessionId?: string | null | undefined;
  }
): RunLifecyclePatch {
  return reduceForegroundInactiveRun(state, input, true);
}

export function reduceForegroundRunCleared(
  state: State,
  input: {
    runId: string | null;
    turnId?: string | null | undefined;
    sessionId?: string | null | undefined;
    clearApprovals?: boolean;
  }
): RunLifecyclePatch {
  return reduceForegroundInactiveRun(state, input, false);
}

export function reduceApprovalRequested(state: State, approval: ApprovalState): RunLifecyclePatch {
  const pendingApprovals = state.pendingApprovals.filter(
    (item) => item.toolId !== approval.toolId || item.runId !== approval.runId
  );
  pendingApprovals.push(approval);
  return { pendingApprovals };
}

export function reduceApprovalResolved(
  state: Pick<State, "pendingApprovals" | "focusedApproval">,
  address: ApprovalAddress
): RunLifecyclePatch {
  const pendingApprovals = state.pendingApprovals.filter(
    (approval) => !approvalAnsweredBy(approval, address)
  );
  const focused = focusedApprovalPending(state, pendingApprovals);
  return {
    pendingApprovals,
    focusedApproval: focused ? state.focusedApproval : null
  };
}

export function reduceQueuedMessageAdded(state: State, message: QueuedMessage): RunLifecyclePatch {
  return state.queuedMessages.length >= QUEUE_CAP
    ? {}
    : { queuedMessages: [...state.queuedMessages, message] };
}

export function reduceQueuedMessageStatus(
  state: State,
  clientId: string,
  status: QueuedMessageStatus
): RunLifecyclePatch {
  return {
    queuedMessages: state.queuedMessages.map((message) =>
      message.clientId === clientId ? { ...message, status } : message
    )
  };
}

export function reduceQueuedMessageRemoved(state: State, clientId: string): RunLifecyclePatch {
  return {
    queuedMessages: state.queuedMessages.filter((message) => message.clientId !== clientId)
  };
}

export function reduceQueuedMessagesHydrated(
  state: State,
  queued: QueuedMessage[]
): RunLifecyclePatch {
  const sending = state.queuedMessages.filter((message) => message.status === "sending");
  const sendingIds = new Set(sending.map((message) => message.clientId));
  return {
    queuedMessages: [
      ...sending,
      ...queued.filter((message) => !sendingIds.has(message.clientId))
    ].slice(0, 10)
  };
}

export function reduceQueuedMessagesPersisted(
  state: State,
  persistedIds: Set<string>
): RunLifecyclePatch {
  return {
    queuedMessages: state.queuedMessages.filter((message) => !persistedIds.has(message.clientId))
  };
}

export function reduceRunStopRequested(state: State, runId: string): RunLifecyclePatch {
  if (state.currentRunId && state.currentRunId !== runId) return {};
  return { stoppingRunId: runId };
}

export function reduceRunStopCleared(state: State, runId: string): RunLifecyclePatch {
  if (state.stoppingRunId !== runId) return {};
  return { stoppingRunId: null };
}

function reduceForegroundInactiveRun(
  state: State,
  input: {
    runId: string | null;
    turnId?: string | null | undefined;
    sessionId?: string | null | undefined;
    clearApprovals?: boolean;
  },
  terminal: boolean
): RunLifecyclePatch {
  if (
    !input.runId &&
    input.sessionId &&
    state.currentSessionId &&
    input.sessionId !== state.currentSessionId
  ) {
    return { activeRunSessionIds: clearForegroundSession(state, input.sessionId) };
  }

  if (
    input.runId &&
    input.sessionId &&
    state.currentSessionId &&
    input.sessionId !== state.currentSessionId &&
    state.currentRunId !== input.runId
  ) {
    const activeRunSessionIds = clearForegroundSession(state, input.sessionId);
    const terminalRunIds = terminal
      ? addTerminalRunId(state.terminalRunIds, input.runId)
      : state.terminalRunIds;
    return {
      activeRunSessionIds,
      ...(terminalRunIds !== state.terminalRunIds ? { terminalRunIds } : {})
    };
  }

  if (input.runId && state.currentRunId && state.currentRunId !== input.runId) {
    const terminalRunIds = terminal
      ? addTerminalRunId(state.terminalRunIds, input.runId)
      : state.terminalRunIds;
    if (!input.sessionId || input.sessionId === state.currentSessionId) {
      return terminalRunIds !== state.terminalRunIds ? { terminalRunIds } : {};
    }

    const activeRunSessionIds = clearForegroundSession(state, input.sessionId);
    return {
      activeRunSessionIds,
      ...(terminalRunIds !== state.terminalRunIds ? { terminalRunIds } : {})
    };
  }

  if (state.currentTurnId !== null && input.turnId !== state.currentTurnId) {
    return {};
  }

  const sessionId = input.sessionId ?? state.currentSessionId;
  const activeRunSessionIds = clearForegroundSession(state, sessionId);

  const terminalRunIds =
    terminal && input.runId
      ? addTerminalRunId(state.terminalRunIds, input.runId)
      : state.terminalRunIds;
  const clearWaits = terminal || input.clearApprovals;

  return {
    running: false,
    currentRunId: null,
    currentTurnId: null,
    inputTakenRunId: null,
    compacting: false,
    activeRunSessionIds,
    queuedMessages: state.queuedMessages,
    stoppingRunId: input.runId && state.stoppingRunId === input.runId ? null : state.stoppingRunId,
    ...(terminalRunIds !== state.terminalRunIds ? { terminalRunIds } : {}),
    ...(clearWaits ? clearWaitsForRun(state, input, input.clearApprovals === true) : {})
  };
}

function clearWaitsForRun(
  state: State,
  input: { runId?: string | null | undefined; sessionId?: string | null | undefined },
  clearAll = false
): Pick<RunLifecyclePatch, "pendingApprovals" | "pendingConnections" | "focusedApproval"> {
  const pendingApprovals = clearAll
    ? state.pendingApprovals.filter(
        (approval) =>
          approval.source === "deferred" ||
          (approval.sessionId !== undefined && approval.sessionId !== input.sessionId)
      )
    : state.pendingApprovals.filter(
        (approval) => approval.source === "deferred" || !approvalBelongsToRun(approval, input)
      );
  const pendingConnections = clearAll
    ? state.pendingConnections.filter(
        (connection) =>
          connection.decisionDelivery === "deferred" ||
          (connection.sessionId !== undefined && connection.sessionId !== input.sessionId)
      )
    : state.pendingConnections.filter(
        (connection) =>
          connection.decisionDelivery === "deferred" ||
          !connectionBelongsToRun(connection.runId, input)
      );
  const focused = focusedApprovalPending(state, pendingApprovals);
  return {
    pendingApprovals,
    pendingConnections,
    focusedApproval: focused ? state.focusedApproval : null
  };
}

function approvalBelongsToRun(
  approval: ApprovalState,
  input: { runId?: string | null | undefined; sessionId?: string | null | undefined }
): boolean {
  if (approval.sessionId && input.sessionId && approval.sessionId !== input.sessionId) return false;
  return connectionBelongsToRun(approval.runId, input);
}

function connectionBelongsToRun(
  waitRunId: string | undefined,
  input: { runId?: string | null | undefined }
): boolean {
  if (waitRunId && input.runId) return waitRunId === input.runId;
  return true;
}

function clearForegroundSession(state: State, sessionId: string | null | undefined): Set<string> {
  const activeRunSessionIds = new Set(state.activeRunSessionIds);
  if (sessionId) activeRunSessionIds.delete(sessionId);
  return activeRunSessionIds;
}

function addTerminalRunId(previous: Set<string>, runId: string): Set<string> {
  const next = new Set(previous);
  next.add(runId);
  while (next.size > 200) {
    const oldest = next.values().next().value;
    if (!oldest) break;
    next.delete(oldest);
  }
  return next;
}

function matchesCurrentRun(state: State, run: RunStatusSnapshot): boolean {
  if (state.currentSessionId && state.currentSessionId !== run.sessionId) return false;
  if (state.currentRunId && state.currentRunId !== run.runId) return false;
  if (state.currentTurnId !== null && state.currentTurnId !== run.turnId) return false;
  if (state.currentRunId) return true;
  return state.running && state.activeRunSessionIds.has(run.sessionId);
}

function hasMismatchedCurrentTurn(state: State, run: RunStatusSnapshot): boolean {
  if (!state.currentRunId || run.runId !== state.currentRunId) return false;
  if (state.currentSessionId && run.sessionId !== state.currentSessionId) return false;
  return state.currentTurnId !== null && state.currentTurnId !== run.turnId;
}

function turnIdForStartedRun(
  state: State,
  input: { runId: string | null; turnId?: string | null | undefined }
): string | null {
  if (input.turnId) return input.turnId;
  if (input.runId === state.currentRunId) return state.currentTurnId;
  if (state.running && state.currentRunId === null) return state.currentTurnId;
  return null;
}

function activeRunPatch(state: State, run: RunStatusSnapshot): RunLifecyclePatch {
  const runId = run.runId ?? state.currentRunId;
  const preservesOptimisticIdentity = state.running && state.currentRunId === null;
  const currentTurnId =
    run.turnId ??
    (runId === state.currentRunId || preservesOptimisticIdentity ? state.currentTurnId : null);
  return {
    running: true,
    currentRunId: runId,
    currentTurnId,
    ...(run.runId && run.runId !== state.currentRunId ? { compacting: false } : {}),
    ...activateTurnMessages(state, currentTurnId, runId)
  };
}

function activateTurnMessages(
  state: State,
  turnId: string | null,
  runId: string | null
): RunLifecyclePatch {
  if (turnId === null) return {};
  const owner = state.messages.get(turnId);
  const localTranscript =
    owner === undefined || owner.turn === undefined || runId === null
      ? state.localTranscript
      : withLocalOpenedTurn(state.localTranscript, owner, runId);
  if (owner?.turn?.endedAt == null)
    return localTranscript === state.localTranscript ? {} : { localTranscript };
  const messages = new Map(state.messages);
  messages.set(turnId, {
    ...owner,
    turn: { ...owner.turn, endedAt: null, durationMs: null }
  });
  return {
    ...commitTranscript(state, { messages, changed: [turnId] }),
    ...(localTranscript === state.localTranscript ? {} : { localTranscript })
  };
}
