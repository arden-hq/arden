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
import { INBOX_ITEM_SOURCE } from "@/lib/protocolValues/inbox";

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
    await updateAutomation(taskId, { enabled: true });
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

export async function openInboxItem(item: InboxItem): Promise<void> {
  void markInboxRead([item.key]);
  switch (item.source) {
    case INBOX_ITEM_SOURCE.question:
      await navigateToQuestion(item.question);
      return;
    case INBOX_ITEM_SOURCE.blockedTask:
      openTaskPeek(item.item_id);
      return;
    case INBOX_ITEM_SOURCE.approval:
      await openRunApprovalAt(item);
      return;
    case INBOX_ITEM_SOURCE.failure:
      if (item.run_id) await navigateToRun(item.run_id, { position: "latest" });
      else if (item.automation_task_id)
        await navigateToAutomationTarget(item.automation_task_id, { run: "latest" });
      return;
    case INBOX_ITEM_SOURCE.incident:
      if (await runExists(item.source_run_id))
        await navigateToRun(item.source_run_id, { position: "latest" });
      return;
    case INBOX_ITEM_SOURCE.planLimit:
      useStore.getState().openPanel({ panel: "settings", tab: "usage" });
      return;
  }
}
