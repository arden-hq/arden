import { UI_ROLE } from "@/stores/types";
import { approvalFromSnapshot } from "@/domain/approval/approvalSnapshot";
import { pendingConnectionFromSnapshot } from "@/domain/approval/connectionSnapshot";
import type {
  HistoryMessage,
  HistoryResponse as ProtocolHistoryResponse,
  ContextBudgetSnapshot,
  SessionRuntimeSnapshot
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
import type {
  ApprovalState,
  CachedSessionState,
  SessionContextBudget,
  SessionUsage,
  UiMessage
} from "@/stores/types";

export type HistoryResponse = ProtocolHistoryResponse;

function sessionContextBudgetFromHistory(
  budget: Pick<ContextBudgetSnapshot, "model" | "hard_limit" | "compaction_trigger">
): SessionContextBudget | null {
  if (budget.model === null || budget.hard_limit === null || budget.compaction_trigger === null)
    return null;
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
    activeTurnId?: string | null;
    isNewestPage?: boolean;
    turnShells?: HistoryResponse["turn_shells"];
    boundaries?: ReadonlyArray<SourcePosition>;
    waitingToolCallIds?: ReadonlySet<string>;
  } = {}
): UiMessage[] {
  const isNewestPage = options.isNewestPage ?? true;
  const activeTurnId = options.activeTurnId ?? null;
  const items = rebuildTranscriptFromHistory(messages, {
    activeRunId,
    activeTurnId,
    isNewestPage,
    ...(options.waitingToolCallIds === undefined
      ? {}
      : { waitingToolCallIds: options.waitingToolCallIds }),
    ...(options.boundaries === undefined ? {} : { boundaries: options.boundaries })
  });
  const turnShells = new Map(
    (options.turnShells ?? []).map((shell) => [shell.turn_id, shell] as const)
  );
  for (const item of items) {
    if (item.turn === undefined || item.turnId === undefined) continue;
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
      if (item.id !== activeTurnId || item.turn === undefined) continue;
      item.turn = { ...item.turn, endedAt: null, durationMs: null };
    }
  }

  return items;
}

function withMissingTurnShellOwners(
  items: UiMessage[],
  messages: ReadonlyArray<HistoryMessage>,
  history: Pick<HistoryResponse, "turn_shells">,
  options: { activeTurnId?: string | null; isActive?: boolean } = {}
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
            const itemRank = item.turnId === undefined ? undefined : turnRank.get(item.turnId);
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
    toolCalls: shell.tool_calls
  };
}

function turnShellOwner(
  shell: NonNullable<HistoryResponse["turn_shells"]>[number],
  options: { activeTurnId?: string | null; isActive?: boolean }
): UiMessage {
  const startedAt = Date.parse(shell.started_at);
  const endedAt = Date.parse(shell.ended_at);
  return {
    id: shell.turn_id,
    role: UI_ROLE.user,
    turnId: shell.turn_id,
    turnShell: true,
    suppressEntryMotion: true,
    content: "",
    sourceIndex: shell.message_start_seq,
    sourceMessageId: shell.turn_id,
    turn:
      options.activeTurnId === shell.turn_id || options.isActive === true
        ? {
            startedAt,
            endedAt: null,
            durationMs: null,
            ...shellWork(shell)
          }
        : {
            startedAt,
            endedAt,
            durationMs: endedAt - startedAt,
            ...shellWork(shell)
          }
  };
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
  const activeRun = activeRunId === null ? undefined : history.runtime.active_run;
  const waitingToolCallIds = new Set(activeRun?.waiting_tool_call_ids ?? []);
  const conversationItems = historyMessagesToUi(messages, activeRunId, {
    activeTurnId,
    isNewestPage,
    turnShells: history.turn_shells,
    waitingToolCallIds
  });
  const activeWork = isNewestPage
    ? validatedActiveWorkTail(history, activeRunId, activeTurnId)
    : null;
  const workItems =
    activeWork === null
      ? []
      : historyMessagesToUi(activeWork.messages, activeRunId, {
          activeTurnId,
          isNewestPage,
          boundaries: turnBoundaries(conversationItems, activeWork.turn_id),
          waitingToolCallIds
        });
  const representedMessages =
    activeWork === null ? messages : [...messages, ...activeWork.messages];
  const mergedItems = [...conversationItems, ...workItems, ...turnErrorRows(history)].sort(
    compareProjectedItems
  );
  const items = withMissingTurnShellOwners(mergedItems, representedMessages, history, {
    activeTurnId: isNewestPage ? activeTurnId : null
  });

  if (activeWork !== null) {
    const owner = items.find(
      (item) => item.turnId === activeWork.turn_id && item.turn !== undefined
    );
    if (owner?.turn) {
      const hasWork = activeWork.messages.length > 0 || owner.turn.hasWork === true;
      owner.turn = {
        ...owner.turn,
        hasWork,
        workBefore: activeWork.page.before ?? null,
        hasEarlierWork: activeWork.page.has_more_before
      };
    }
  }
  return items;
}

function turnErrorRows(history: HistoryResponse): UiMessage[] {
  return (history.turn_shells ?? []).flatMap((shell) =>
    shell.error_message === undefined
      ? []
      : [
          {
            ...turnErrorRow(shell.turn_id, {
              code: shell.error_code,
              message: shell.error_message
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
): HistoryResponse["active_work_tail"] {
  const activeWork = history.active_work_tail;
  if (activeWork === undefined) {
    throw new Error("History response is missing required active_work_tail");
  }
  if (activeWork === null) return null;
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
    if (row.turnId !== turnId || row.sourceIndex === undefined) continue;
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
  return (left.sourcePartIndex ?? -1) - (right.sourcePartIndex ?? -1);
}

export function runtimeView(
  activeForegroundRunId: string | null,
  runtime: SessionRuntimeSnapshot | undefined
): RuntimeView {
  const activeRun = runtime?.active_run;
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

function pendingConnectionsFromRuntime(
  runtime: SessionRuntimeSnapshot | undefined,
  hasForegroundRun: boolean
) {
  if (!runtime) return [];
  return runtime.pending_connections
    .filter(
      (connection) =>
        hasForegroundRun ||
        (connection.session_id !== undefined && connection.session_id !== runtime.session_id)
    )
    .map(pendingConnectionFromSnapshot);
}

export function sessionStateFromSnapshot(input: {
  readonly history: Pick<HistoryResponse, "runtime" | "context_budget">;
  readonly usage: SessionUsage;
  readonly hasForegroundRun: boolean;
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
    pendingConnections: pendingConnectionsFromRuntime(runtime, input.hasForegroundRun),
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
    // `order` is the render-key list — guard against a duplicate id slipping
    // through (it would trigger React's "two children with the same key").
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
      hasForegroundRun: view.hasForegroundRun,
      compacting: false
    })
  };
}

function foregroundActiveRunId(runtime: SessionRuntimeSnapshot | undefined): string | null {
  const activeRun = runtime?.active_run;
  return isForegroundRunStatus(activeRun?.status) ? (activeRun?.run_id ?? null) : null;
}

function foregroundActiveTurnId(runtime: SessionRuntimeSnapshot | undefined): string | null {
  const activeRun = runtime?.active_run;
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
