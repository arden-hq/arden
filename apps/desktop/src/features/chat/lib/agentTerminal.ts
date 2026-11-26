import { UI_ROLE } from "@/stores/message-types";
import { agentTaskStatus } from "@/domain/activity/agent";
import { isShellCommandTool } from "@/domain/approval/approvalCommand";
import type { ActivityItem, ApprovalState } from "@/stores/activity-types";
import type { UiMessage } from "@/stores/message-types";
import { parseCallArgs } from "@arden-hq/protocol/views";

type AgentTerminalStatus =
  | "running"
  | "needs approval"
  | "succeeded"
  | "failed"
  | "cancelled"
  | "unknown";

export type AgentTerminalEntry = {
  key: string;
  turnId: string | undefined;
  runId: string | undefined;
  toolCallId: string;
  activityItemId: string;
  arguments: string | undefined;
  command: string | undefined;
  cwd: string | undefined;
  access: "host" | "network" | "sandbox" | undefined;
  status: AgentTerminalStatus;
  output: string | undefined;
  outputTruncated: boolean;
  compact: boolean;
  durationMs: number | undefined;
  exitCode: number | undefined;
  leftRunning: boolean;
};

export function projectAgentTerminals({
  messages,
  pendingApprovals,
  activeRunId,
  activeTurnId,
  terminalRunIds
}: {
  messages: ReadonlyArray<UiMessage>;
  pendingApprovals: ReadonlyArray<ApprovalState>;
  activeRunId?: string | null;
  activeTurnId?: string | null;
  terminalRunIds?: ReadonlySet<string>;
}): AgentTerminalEntry[] {
  return messages.flatMap((message) => {
    if (message.role !== UI_ROLE.activity) return [];
    const turnId = message.turnId;
    const activity = message.activity;
    return activity.items.flatMap((item) => {
      if (!isShellCommandTool(item.kind) || item.toolExecution === "provider") return [];
      const toolCallId = item.toolCallId ?? item.id;
      const runId =
        item.runId ??
        (turnId !== null && turnId === activeTurnId ? (activeRunId ?? undefined) : undefined);
      const approvalPending =
        turnId !== null &&
        turnId === activeTurnId &&
        pendingApprovals.some(
          (approval) =>
            approval.toolId === item.id && (approval.runId === null || approval.runId === runId)
        );
      const status = terminalStatus({
        item,
        activityDone: activity.done,
        activityStopped: activity.label === "Stopped",
        approvalPending,
        activeRunId,
        runId,
        terminalRunIds
      });
      const args = parseArguments(item.args ?? undefined);
      const useLiveOutput = status === "running" || item.result === null;
      return [
        {
          key: JSON.stringify([turnId ?? message.id, toolCallId]),
          turnId: turnId ?? undefined,
          runId: runId ?? undefined,
          toolCallId,
          activityItemId: item.id,
          arguments: item.args ?? undefined,
          command: item.compact ? undefined : args?.command,
          cwd: item.compact ? undefined : args?.working_dir,
          access: item.compact ? undefined : args?.access,
          status,
          output: (useLiveOutput ? (item.liveOutput ?? item.result) : item.result) ?? undefined,
          outputTruncated:
            item.compact === true || (useLiveOutput && item.liveOutputTruncated === true),
          compact: item.compact === true,
          durationMs: item.durationMs ?? undefined,
          exitCode: exitCodeOf(status, item.result ?? undefined),
          leftRunning: item.result?.startsWith("Process running with session ID") === true
        }
      ];
    });
  });
}

function terminalStatus({
  item,
  activityDone,
  activityStopped,
  approvalPending,
  activeRunId,
  runId,
  terminalRunIds
}: {
  item: ActivityItem;
  activityDone: boolean;
  activityStopped: boolean;
  approvalPending: boolean;
  activeRunId: string | null | undefined;
  runId: string | undefined;
  terminalRunIds: ReadonlySet<string> | undefined;
}): AgentTerminalStatus {
  const taskStatus = agentTaskStatus(item);
  if (taskStatus === "cancelled" || (activityStopped && item.result == null)) return "cancelled";
  if (
    taskStatus === "failed" ||
    item.error === true ||
    item.outcome?.status === "failed" ||
    item.outcome?.status === "denied" ||
    item.approval?.decision === "rejected"
  )
    return "failed";
  if (item.outcome?.status === "uncertain" || taskStatus === "interrupted") return "unknown";
  if (item.outcome?.status === "succeeded") return "succeeded";
  if (approvalPending) return "needs approval";
  if (item.status === "executed" || taskStatus === "completed") return "succeeded";
  if (activityDone || runId === undefined || activeRunId !== runId || terminalRunIds?.has(runId))
    return "unknown";
  return "running";
}

function parseArguments(raw: string | undefined):
  | {
      command: string | undefined;
      working_dir: string | undefined;
      access: "host" | "network" | "sandbox" | undefined;
    }
  | undefined {
  const value = parseCallArgs(raw);
  if (!value) return undefined;
  return {
    command: stringField(value.cmd) ?? stringField(value.command),
    working_dir: stringField(value.workdir) ?? stringField(value.working_dir),
    access:
      value.access === "host" || value.access === "network" || value.access === "sandbox"
        ? value.access
        : undefined
  };
}

function stringField(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function exitCodeOf(status: AgentTerminalStatus, result: string | undefined): number | undefined {
  if (status === "succeeded") return result?.startsWith("Process running") ? undefined : 0;
  if (status !== "failed" || result === undefined) return undefined;
  const match = /\[exit code: (\d+)\]/.exec(result);
  return match ? Number(match[1]) : undefined;
}
