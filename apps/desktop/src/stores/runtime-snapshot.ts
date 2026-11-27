import { compareOptionalIndex } from "@/lib/compareOptionalIndex";
import { approvalFromSnapshot } from "@/domain/approval/approvalSnapshot";
import { pendingConnectionFromSnapshot } from "@/domain/approval/connectionSnapshot";
import {
  CONTEXT_LIMIT,
  RUNTIME_RUN,
  type ActiveRunSnapshot,
  type ContextBudgetSnapshot,
  type HistoryResponse,
  type SessionRuntimeSnapshot
} from "@arden-hq/protocol/chat";
import { isForegroundRunStatus } from "@arden-hq/protocol/runs";
import { reduceUsageSnapshot, type SessionScoped } from "@/stores/session-cache";
import type { SessionContextBudget, SessionUsage } from "@/stores/types";
import type { UiMessage } from "@/stores/message-types";

export interface RuntimeView {
  hasForegroundRun: boolean;
  currentRunId: string | null;
  currentTurnId: string | null;
  activeRunId: string | null;
  activeTurnId: string | null;
  blockingWork: boolean;
}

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

export function compareProjectedItems(
  left: Pick<UiMessage, "sourceIndex" | "sourcePartIndex">,
  right: Pick<UiMessage, "sourceIndex" | "sourcePartIndex">
): number {
  const leftIndex = left.sourceIndex ?? Number.MAX_SAFE_INTEGER;
  const rightIndex = right.sourceIndex ?? Number.MAX_SAFE_INTEGER;
  if (leftIndex !== rightIndex) return leftIndex - rightIndex;
  return compareOptionalIndex(left.sourcePartIndex, right.sourcePartIndex);
}

function activeRunOf(runtime: SessionRuntimeSnapshot | undefined): ActiveRunSnapshot | undefined {
  return runtime?.active_run.kind === RUNTIME_RUN.active ? runtime.active_run.run : undefined;
}

export function foregroundActiveRunId(runtime: SessionRuntimeSnapshot | undefined): string | null {
  const activeRun = activeRunOf(runtime);
  return isForegroundRunStatus(activeRun?.status) ? (activeRun?.run_id ?? null) : null;
}

export function foregroundActiveTurnId(runtime: SessionRuntimeSnapshot | undefined): string | null {
  const activeRun = activeRunOf(runtime);
  return isForegroundRunStatus(activeRun?.status) ? (activeRun?.turn_id ?? null) : null;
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

export function asksFromRuntime(
  runtime: SessionRuntimeSnapshot
): Pick<SessionScoped, "pendingApprovals" | "pendingConnections"> {
  return {
    pendingApprovals: runtime.pending_approvals.map(approvalFromSnapshot),
    pendingConnections: runtime.pending_connections.map(pendingConnectionFromSnapshot)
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
    pendingApprovals: runtime?.pending_approvals.map(approvalFromSnapshot) ?? [],
    pendingConnections: runtime?.pending_connections.map(pendingConnectionFromSnapshot) ?? [],
    focusedApproval: null,
    compacting: input.compacting
  };
}
