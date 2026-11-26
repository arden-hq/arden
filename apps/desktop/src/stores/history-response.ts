import { UI_ROLE } from "@/stores/message-types";
import { pageBefore } from "@/api/chat";
import { compareOptionalIndex } from "@/lib/compareOptionalIndex";
import { approvalFromSnapshot } from "@/domain/approval/approvalSnapshot";
import { pendingConnectionFromSnapshot } from "@/domain/approval/connectionSnapshot";
import {
  ACTIVE_WORK,
  CONTEXT_LIMIT,
  RUNTIME_RUN,
  TURN_ENDING,
  type ActiveRunSnapshot,
  type HistoryMessage,
  type HistoryResponse as ProtocolHistoryResponse,
  type ContextBudgetSnapshot,
  type SessionRuntimeSnapshot
} from "@arden-hq/protocol/chat";
import { isForegroundRunStatus } from "@arden-hq/protocol/runs";
import { newestHistoryActivityId } from "@/stores/transcript-projection-helpers";
import { rebuildTranscriptFromHistory } from "@/stores/transcript-history";
import { overlayLocalRows } from "@/stores/local-transcript";
import type { SourcePosition } from "@/stores/transcript-history";
import { turnErrorRow } from "@/stores/transcript-projection-helpers";
import { bringsNothingToDraw } from "@/stores/transcript-display";
import {
  blankSessionView,
  normalizeActivityGroups,
  reduceUsageSnapshot,
  type SessionScoped
} from "@/stores/session-cache";
import { createInitialSessionViewState, reduceHistoryLoadSucceeded } from "@/stores/session-view";
import type { ApprovalState } from "@/stores/activity-types";
import type { CachedSessionState } from "@/stores/peek-types";
import type { SessionContextBudget, SessionUsage } from "@/stores/usage-types";
import type { UiMessage } from "@/stores/message-types";
import { turnMeta } from "@/stores/turn-meta";
import { userRow } from "@/stores/ui-message";

export type HistoryResponse = ProtocolHistoryResponse;

type ActiveWorkTail = Extract<
  ProtocolHistoryResponse["active_work_tail"],
  { readonly kind: "running" }
>["work"];

function sessionContextBudgetFromHistory(
  budget: ContextBudgetSnapshot
): SessionContextBudget | null {
  if (budget.kind !== CONTEXT_LIMIT.resolved) return null;
  return {
    model: budget.model,
    hardLimit: budget.hard_limit,
    compactionTrigger: budget.compaction_trigger
  };
}

export interface HistoryProjection {
  activeForegroundRunId: string | null;
  activeForegroundTurnId: string | null;
  activeActivityId: string | null;
  items: UiMessage[];
}

export interface RuntimeView {
  hasForegroundRun: boolean;
  currentRunId: string | null;
  currentTurnId: string | null;
  activeRunId: string | null;
  activeTurnId: string | null;
  blockingWork: boolean;
}

export function historyMessagesToUi(
  messages: ReadonlyArray<HistoryMessage>,
  activeRunId: string | null,
  options: {
    activeTurnId: string | null;
    isNewestPage: boolean;
    turnShells: HistoryResponse["turn_shells"];
    boundaries: ReadonlyArray<SourcePosition>;
    waitingToolCallIds: ReadonlySet<string>;
  }
): UiMessage[] {
  const { activeTurnId, isNewestPage } = options;
  const items = rebuildTranscriptFromHistory(messages, {
    activeRunId,
    activeTurnId,
    isNewestPage,
    waitingToolCallIds: options.waitingToolCallIds,
    boundaries: options.boundaries
  });
  const turnShells = new Map(
    (options.turnShells ?? []).map((shell) => [shell.turn_id, shell] as const)
  );
  for (const item of items) {
    if (item.turn === null || item.turnId === null) continue;
    const shell = turnShells.get(item.turnId);
    if (shell === undefined) continue;
    const shellEnd = Date.parse(shell.ended_at);
    const settledFromShell =
      item.id === item.turnId && Number.isFinite(shellEnd) && shellEnd > item.turn.startedAt
        ? { endedAt: shellEnd, durationMs: shellEnd - item.turn.startedAt }
        : {};
    item.turn = {
      ...item.turn,
      ...settledFromShell,
      ...shellWork(shell)
    };
  }

  if (activeRunId && activeTurnId && isNewestPage) {
    for (const item of items) {
      if (item.id !== activeTurnId || item.turn === null) continue;
      item.turn = { ...item.turn, endedAt: null, durationMs: null };
    }
  }

  return items;
}

function withMissingTurnShellOwners(
  items: UiMessage[],
  messages: ReadonlyArray<HistoryMessage>,
  history: Pick<HistoryResponse, "turn_shells">,
  options: { activeTurnId: string | null }
): UiMessage[] {
  const firstPositionByTurn = new Map<string, number>();
  messages.forEach((message, index) => {
    const position = message.seq ?? index;
    const previous = firstPositionByTurn.get(message.turn_id);
    if (previous === undefined || position < previous) {
      firstPositionByTurn.set(message.turn_id, position);
    }
  });
  const representedTurnIds = [...firstPositionByTurn.entries()]
    .sort((left, right) => left[1] - right[1])
    .map(([turnId]) => turnId);
  const turnRank = new Map(representedTurnIds.map((turnId, index) => [turnId, index] as const));
  const rootedTurnIds = new Set(
    messages
      .filter((message) => message.message_id === message.turn_id)
      .map((message) => message.turn_id)
  );
  const missingShells = new Map(
    (history.turn_shells ?? [])
      .filter((shell) => turnRank.has(shell.turn_id) && !rootedTurnIds.has(shell.turn_id))
      .map((shell) => [shell.turn_id, shell] as const)
  );
  if (missingShells.size === 0) return items;

  const result = [...items];
  for (const turnId of representedTurnIds) {
    const shell = missingShells.get(turnId);
    if (shell === undefined) continue;
    const rank = turnRank.get(turnId);
    const sameTurnIndex = result.findIndex((item) => item.turnId === turnId);
    const insertAt =
      sameTurnIndex >= 0
        ? sameTurnIndex
        : result.findIndex((item) => {
            const itemRank = item.turnId === null ? undefined : turnRank.get(item.turnId);
            return rank !== undefined && itemRank !== undefined && itemRank > rank;
          });
    result.splice(insertAt < 0 ? result.length : insertAt, 0, turnShellOwner(shell, options));
  }
  return result;
}

function shellWork(shell: NonNullable<HistoryResponse["turn_shells"]>[number]) {
  return {
    hasWork: shell.has_work,
    hasToolWork: shell.has_tool_work,
    toolCalls: shell.tool_calls ?? []
  };
}

function turnShellOwner(
  shell: NonNullable<HistoryResponse["turn_shells"]>[number],
  options: { activeTurnId: string | null }
): UiMessage {
  const startedAt = Date.parse(shell.started_at);
  const endedAt = Date.parse(shell.ended_at);
  return userRow({
    id: shell.turn_id,
    turnId: shell.turn_id,
    turnShell: true,
    suppressEntryMotion: true,
    content: "",
    sourceIndex: shell.message_start_seq,
    sourceMessageId: shell.turn_id,
    turn:
      options.activeTurnId === shell.turn_id
        ? { ...turnMeta({ startedAt, endedAt: null, durationMs: null }), ...shellWork(shell) }
        : {
            ...turnMeta({ startedAt, endedAt, durationMs: endedAt - startedAt }),
            ...shellWork(shell)
          }
  });
}

export function projectHistoryResponse(
  history: HistoryResponse,
  isNewestPage: boolean
): HistoryProjection {
  const activeForegroundRunId = foregroundActiveRunId(history.runtime);
  const activeForegroundTurnId = foregroundActiveTurnId(history.runtime);
  const rawItems = projectBoundedHistoryItems({
    history,
    messages: history.messages,
    activeRunId: activeForegroundRunId,
    activeTurnId: activeForegroundTurnId,
    isNewestPage
  });
  const rawActiveActivityId = activeForegroundRunId
    ? newestHistoryActivityId(rawItems, activeForegroundTurnId)
    : null;
  const { items, activeActivityId } = normalizeHistoryItems(rawItems, rawActiveActivityId);
  return {
    activeForegroundRunId,
    activeForegroundTurnId,
    activeActivityId,
    items
  };
}

export function projectBoundedHistoryItems({
  history,
  messages,
  activeRunId,
  activeTurnId,
  isNewestPage
}: {
  history: HistoryResponse;
  messages: ReadonlyArray<HistoryMessage>;
  activeRunId: string | null;
  activeTurnId: string | null;
  isNewestPage: boolean;
}): UiMessage[] {
  const activeRun = activeRunId === null ? undefined : activeRunOf(history.runtime);
  const waitingToolCallIds = new Set(activeRun?.waiting_tool_call_ids ?? []);
  const conversationItems = historyMessagesToUi(messages, activeRunId, {
    activeTurnId,
    isNewestPage,
    turnShells: history.turn_shells,
    boundaries: [],
    waitingToolCallIds
  });
  const activeWork = isNewestPage
    ? validatedActiveWorkTail(history, activeRunId, activeTurnId)
    : null;
  const activeWorkMessages = activeWork === null ? [] : activeWork.messages;
  const workItems =
    activeWork === null
      ? []
      : historyMessagesToUi(activeWork.messages, activeRunId, {
          activeTurnId,
          isNewestPage,
          turnShells: [],
          boundaries: turnBoundaries(conversationItems, activeWork.turn_id),
          waitingToolCallIds
        });
  const representedMessages = [...messages, ...activeWorkMessages];
  const mergedItems = [...conversationItems, ...workItems, ...turnErrorRows(history)].sort(
    compareProjectedItems
  );
  const items = withMissingTurnShellOwners(mergedItems, representedMessages, history, {
    activeTurnId: isNewestPage ? activeTurnId : null
  });

  if (activeWork !== null) {
    const owner = items.find((item) => item.turnId === activeWork.turn_id && item.turn !== null);
    if (owner?.turn) {
      const hasWork = activeWorkMessages.length > 0 || owner.turn.hasWork === true;
      owner.turn = {
        ...owner.turn,
        hasWork,
        workBefore: { known: true, before: pageBefore(activeWork.page) }
      };
    }
  }
  return items;
}

function turnErrorRows(history: HistoryResponse): UiMessage[] {
  return history.turn_shells.flatMap((shell) =>
    shell.ending.kind !== TURN_ENDING.failed
      ? []
      : [
          {
            ...turnErrorRow(shell.turn_id, {
              code: shell.ending.code,
              message: shell.ending.message
            }),
            sourceIndex: shell.message_end_seq,
            sourcePartIndex: Number.MAX_SAFE_INTEGER,
            suppressEntryMotion: true
          }
        ]
  );
}

function validatedActiveWorkTail(
  history: HistoryResponse,
  activeRunId: string | null,
  activeTurnId: string | null
): ActiveWorkTail | null {
  if (history.active_work_tail.kind !== ACTIVE_WORK.running) return null;
  const activeWork = history.active_work_tail.work;
  const snapshotRunId = foregroundActiveRunId(history.runtime);
  const snapshotTurnId = foregroundActiveTurnId(history.runtime);
  if (snapshotRunId === null || snapshotTurnId === null) {
    throw new Error("History active_work_tail requires an active foreground run and turn");
  }
  if (activeWork.turn_id !== snapshotTurnId) {
    throw new Error(
      `History active_work_tail turn ${activeWork.turn_id} does not match active turn ${snapshotTurnId}`
    );
  }
  const mismatchedMessage = activeWork.messages.find(
    (message) => message.turn_id !== snapshotTurnId
  );
  if (mismatchedMessage !== undefined) {
    throw new Error(
      `History active_work_tail message ${mismatchedMessage.message_id} belongs to turn ${mismatchedMessage.turn_id}, not ${snapshotTurnId}`
    );
  }
  if (activeRunId !== snapshotRunId || activeTurnId !== snapshotTurnId) return null;
  return activeWork;
}

export function turnBoundaries(rows: Iterable<UiMessage>, turnId: string): SourcePosition[] {
  const positions: SourcePosition[] = [];
  for (const row of rows) {
    if (row.turnId !== turnId || row.sourceIndex === null) continue;
    if (row.role === UI_ROLE.activity || row.role === UI_ROLE.reasoning) continue;
    if (row.role === UI_ROLE.user && bringsNothingToDraw(row)) continue;
    positions.push({ sourceIndex: row.sourceIndex, sourcePartIndex: row.sourcePartIndex });
  }
  return positions;
}

type ProjectedPosition = Pick<UiMessage, "sourceIndex" | "sourcePartIndex">;

export function compareProjectedItems(left: ProjectedPosition, right: ProjectedPosition): number {
  const leftIndex = left.sourceIndex ?? Number.MAX_SAFE_INTEGER;
  const rightIndex = right.sourceIndex ?? Number.MAX_SAFE_INTEGER;
  if (leftIndex !== rightIndex) return leftIndex - rightIndex;
  return compareOptionalIndex(left.sourcePartIndex, right.sourcePartIndex);
}

export function runtimeView(
  activeForegroundRunId: string | null,
  runtime: SessionRuntimeSnapshot | undefined
): RuntimeView {
  const activeRun = activeRunOf(runtime);
  const hasForegroundRun = runtime
    ? isForegroundRunStatus(activeRun?.status)
    : Boolean(activeForegroundRunId);
  return {
    hasForegroundRun,
    currentRunId: hasForegroundRun ? (activeRun?.run_id ?? activeForegroundRunId) : null,
    currentTurnId: hasForegroundRun ? (activeRun?.turn_id ?? null) : null,
    activeRunId: activeRun?.run_id ?? activeForegroundRunId,
    activeTurnId: activeRun?.turn_id ?? null,
    blockingWork: runtime?.blocking_work ?? false
  };
}

function pendingApprovalsFromRuntime(runtime: SessionRuntimeSnapshot | undefined): ApprovalState[] {
  if (!runtime) return [];
  return runtime.pending_approvals.map(approvalFromSnapshot);
}

function pendingConnectionsFromRuntime(runtime: SessionRuntimeSnapshot | undefined) {
  if (!runtime) return [];
  return runtime.pending_connections.map(pendingConnectionFromSnapshot);
}

export function asksFromRuntime(
  runtime: SessionRuntimeSnapshot
): Pick<SessionScoped, "pendingApprovals" | "pendingConnections"> {
  return {
    pendingApprovals: pendingApprovalsFromRuntime(runtime),
    pendingConnections: pendingConnectionsFromRuntime(runtime)
  };
}

export function sessionStateFromSnapshot(input: {
  readonly history: Pick<HistoryResponse, "runtime" | "context_budget">;
  readonly usage: SessionUsage;
  readonly compacting: boolean;
}): Pick<
  SessionScoped,
  | "usage"
  | "blockingWork"
  | "pendingApprovals"
  | "pendingConnections"
  | "focusedApproval"
  | "compacting"
> {
  const { runtime, context_budget: contextBudget } = input.history;
  return {
    usage: reduceUsageSnapshot(input.usage, {
      contextInputTokens: contextBudget.input_tokens,
      messageCount: contextBudget.message_count,
      contextBudget: sessionContextBudgetFromHistory(contextBudget)
    }),
    blockingWork: runtime?.blocking_work ?? false,
    pendingApprovals: pendingApprovalsFromRuntime(runtime),
    pendingConnections: pendingConnectionsFromRuntime(runtime),
    focusedApproval: null,
    compacting: input.compacting
  };
}

export function cachedSessionFromHistory(
  sessionId: string,
  history: HistoryResponse,
  existing: CachedSessionState | undefined
): CachedSessionState {
  const base = existing ?? blankSessionView();
  const { runtime, page } = history;
  const { activeForegroundRunId, activeActivityId, items } = projectHistoryResponse(
    history,
    page?.has_more_after !== true
  );
  const view = runtimeView(activeForegroundRunId, runtime);
  const map = new Map<string, UiMessage>();
  const order: string[] = [];
  for (const item of items) {
    if (!map.has(item.id)) order.push(item.id);
    map.set(item.id, { ...item, suppressEntryMotion: true });
  }
  const overlaid = overlayLocalRows(base.localTranscript, map, order, {
    previousOrder: base.order,
    activeRunId: view.currentRunId,
    historyComplete: page?.has_more_before === false && page?.has_more_after === false
  });

  const sessionView = reduceHistoryLoadSucceeded(
    { ...createInitialSessionViewState(), currentSessionId: sessionId },
    sessionId,
    page
  );

  return {
    ...base,
    sessionView,
    messages: overlaid.rows,
    order: overlaid.order,
    localTranscript: overlaid.local,
    running: view.hasForegroundRun,
    currentRunId: view.currentRunId,
    currentTurnId: view.currentTurnId,
    activeActivityId,
    ...sessionStateFromSnapshot({
      history,
      usage: base.usage,
      compacting: false
    })
  };
}

function activeRunOf(runtime: SessionRuntimeSnapshot | undefined): ActiveRunSnapshot | undefined {
  return runtime?.active_run.kind === RUNTIME_RUN.active ? runtime.active_run.run : undefined;
}

function foregroundActiveRunId(runtime: SessionRuntimeSnapshot | undefined): string | null {
  const activeRun = activeRunOf(runtime);
  return isForegroundRunStatus(activeRun?.status) ? (activeRun?.run_id ?? null) : null;
}

function foregroundActiveTurnId(runtime: SessionRuntimeSnapshot | undefined): string | null {
  const activeRun = activeRunOf(runtime);
  return isForegroundRunStatus(activeRun?.status) ? (activeRun?.turn_id ?? null) : null;
}

function normalizeHistoryItems(
  items: UiMessage[],
  activeActivityId: string | null
): { items: UiMessage[]; activeActivityId: string | null } {
  const map = new Map<string, UiMessage>();
  const order: string[] = [];
  for (const item of items) {
    map.set(item.id, item);
    order.push(item.id);
  }
  const normalized = normalizeActivityGroups(map, order, activeActivityId);
  return {
    items: normalized.order.flatMap((id) => {
      const item = normalized.messages.get(id);
      return item ? [item] : [];
    }),
    activeActivityId: normalized.activeActivityId
  };
}
