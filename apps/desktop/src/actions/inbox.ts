import { useStore } from "@/stores";
import { openTaskPeek } from "@/stores/tasks";
import {
  dismissInbox as dismissInboxApi,
  markInboxRead as markInboxReadApi,
  type DismissInboxRequest,
  type InboxGroup,
  type InboxItem
} from "@/api/inbox";
import { isApiStatus } from "@/api/core";
import { fetchRunDetail } from "@/api/runs";
import { openRunApprovalAt } from "@/actions/run-approvals";
import { getState } from "@/stores";
import { fetchInbox } from "@/actions/inbox-view";
import { updateAutomation } from "@/actions/automations";
import {
  navigateToAutomationTarget,
  navigateToQuestion,
  navigateToRun
} from "@/actions/navigation";

export async function markInboxRead(keys: string[] | null): Promise<void> {
  const s = getState();
  if (keys !== null && keys.length === 0) return;
  s.inboxMarkedRead(keys, new Date().toISOString());
  try {
    getState().inboxLoaded(await markInboxReadApi(keys));
  } catch {
    await fetchInbox();
  }
}

export async function dismissInboxItem(item: InboxItem): Promise<void> {
  await dismissInbox([item.key], { scope: "items", keys: [item.key] });
}

export async function dismissInboxGroup(group: InboxGroup): Promise<void> {
  await dismissInbox(
    group.items.map((item) => item.key),
    { scope: "group", group_key: group.key }
  );
}

async function dismissInbox(
  optimisticKeys: string[] | null,
  request: DismissInboxRequest
): Promise<void> {
  getState().inboxDismissed(optimisticKeys);
  try {
    getState().inboxLoaded(await dismissInboxApi(request));
  } catch {
    await fetchInbox();
  }
}

export async function resumePausedAutomation(taskId: string): Promise<void> {
  try {
    await updateAutomation(taskId, { changes: [{ kind: "enabled", enabled: true }] });
  } finally {
    await fetchInbox();
  }
}

async function runExists(runId: string): Promise<boolean> {
  try {
    await fetchRunDetail(runId);
    return true;
  } catch (error) {
    if (isApiStatus(error, 404)) return false;
    throw error;
  }
}

function failureRunId(item: Extract<InboxItem, { source: "failure" }>): string | null {
  const origin = item.origin;
  if (origin.kind === "workflow") return origin.run_id;
  return origin.run.kind === "started" ? origin.run.run_id : null;
}

export async function openInboxItem(item: InboxItem): Promise<void> {
  void markInboxRead([item.key]);
  switch (item.source) {
    case "question":
      await navigateToQuestion(item.question);
      return;
    case "blocked_task":
      openTaskPeek(item.item_id);
      return;
    case "approval":
      await openRunApprovalAt(item);
      return;
    case "failure": {
      const runId = failureRunId(item);
      if (runId !== null) await navigateToRun(runId, { position: "latest" });
      else if (item.origin.kind === "automation")
        await navigateToAutomationTarget(item.origin.automation_task_id, { run: "latest" });
      return;
    }
    case "incident":
      if (await runExists(item.source_run_id))
        await navigateToRun(item.source_run_id, { position: "latest" });
      return;
    case "plan_limit":
      useStore.getState().openPanel({ panel: "settings", tab: "usage", target: null });
      return;
  }
}
