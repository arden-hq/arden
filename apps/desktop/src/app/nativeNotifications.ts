import { LINK } from "@/lib/protocolValues/misc";
import type { AutomationEvent, RecordTold } from "@/api/automationEvents";
import { stripCitationMarkers } from "@arden-hq/protocol/chat";
import {
  noticeLedger,
  noticeOfEvent,
  notifyOwner,
  type NoticeRecord
} from "@arden-hq/protocol/notifications";
import { notificationsBridge } from "@/lib/desktop/bridge";
import { subscribeAutomationEvents } from "@/lib/data/automationEventTaps";
import { useStore } from "@/stores";
import { automationsRemote } from "@/stores/server-lists";
import { markInboxRead, openInboxItem } from "@/actions/inbox";
import { fetchInbox } from "@/actions/inbox-view";
import { openRunApprovalAt } from "@/actions/run-approvals";
import { navigateToAutomationTarget, navigateToSession } from "@/actions/navigation";
import { openTaskPeek } from "@/stores/tasks";
import { inboxLookupOf, rowMeta, rowTitle } from "@/features/inbox";
import { inlineLabel } from "@/lib/markdown/inlineMarkup";
import { itemKeys, waitingItems } from "@/lib/notifications/notificationRules";
import type { ApprovalTarget } from "@/lib/notifications/approvalTarget";
import { isRecord } from "@arden-hq/std/json";
import { reportActionFailure } from "@/lib/format/actionFailure";
import { showNotice } from "@/lib/toast/toast";
import { firstLine } from "@arden-hq/std/text";
import { useSubscription } from "@/lib/react/useSubscription";
import { DOCUMENT_VISIBILITY_STATE } from "@/lib/desktop/bridgeValues";
import { AUTOMATION_EVENT_TYPE_2, RECORD_TOLD_STATUS } from "@/lib/protocolValues/events";
import { INBOX_ITEM_SOURCE } from "@/lib/protocolValues/inbox";

const targets = new Map<string, () => void>();
const MAX_TARGETS = 60;
const ledger = noticeLedger();

function ardenInFront(): boolean {
  return document.visibilityState === DOCUMENT_VISIBILITY_STATE.visible && document.hasFocus();
}

function notify(
  record: NoticeRecord,
  title: string,
  body: string,
  open: () => void,
  approval: ApprovalTarget | null = null
) {
  const bridge = notificationsBridge();
  if (!bridge || !ledger.take(record.key)) return;
  const level = useStore.getState().prefs.notificationLevel;
  if (!notifyOwner({ record, level, inFront: ardenInFront() })) return;
  targets.set(record.key, open);
  for (const stale of [...targets.keys()].slice(0, Math.max(0, targets.size - MAX_TARGETS)))
    targets.delete(stale);
  void bridge
    .show({
      id: record.key,
      title: stripCitationMarkers(title),
      body: stripCitationMarkers(body),
      approval
    })
    .catch(() => undefined);
}

function lookup() {
  const state = useStore.getState();
  return inboxLookupOf({
    sessions: state.sessions,
    spaces: state.spaces.overview?.spaces ?? [],
    automations: automationsRemote.get() ?? []
  });
}

function wording(event: RecordTold): { title: string; body: string } | undefined {
  const name = inlineLabel(event.title);
  switch (event.status) {
    case RECORD_TOLD_STATUS.finished:
    case RECORD_TOLD_STATUS.done:
      if (event.automation.kind === LINK.automation)
        return { title: `${name || "An automation"} finished`, body: "Open to see what it did." };
      if (event.task.kind === LINK.task) return { title: "Task done", body: name };
      return { title: name || "Arden replied", body: "Arden finished and replied." };
    case RECORD_TOLD_STATUS.failed:
      return { title: `${name || "A run"} failed`, body: inlineLabel(firstLine(event.text)) };
    case RECORD_TOLD_STATUS.blocked:
      return { title: `${name || "A run"} is blocked`, body: inlineLabel(firstLine(event.text)) };
    case RECORD_TOLD_STATUS.paused:
      return {
        title: `${name || "An automation"} paused`,
        body: inlineLabel(firstLine(event.text))
      };
    case RECORD_TOLD_STATUS.posted:
      return { title: name, body: inlineLabel(event.text) };
    case RECORD_TOLD_STATUS.cancelled:
    case RECORD_TOLD_STATUS.silent:
    case RECORD_TOLD_STATUS.waiting:
      return undefined;
  }
}

function openRecorded(event: RecordTold): void {
  if (event.task.kind === LINK.task) openTaskPeek(event.task.item_id);
  else if (event.chat.kind === LINK.chat) void navigateToSession(event.chat.session_id);
  else if (event.automation.kind === LINK.automation)
    void navigateToAutomationTarget(event.automation.automation_id, { run: "latest" });
}

function noteEvent(event: AutomationEvent): void {
  if (event.type !== AUTOMATION_EVENT_TYPE_2.recordTold || event.replay) return;
  const said = wording(event);
  if (said !== undefined)
    notify(noticeOfEvent(event), said.title, said.body, () => openRecorded(event));
}

function approvalOf(value: unknown): ApprovalTarget | null {
  if (!isRecord(value)) return null;
  const { session_id, run_id, tool_call_id } = value;
  if (typeof session_id !== "string" || typeof run_id !== "string") return null;
  if (typeof tool_call_id !== "string") return null;
  if (session_id === "" || run_id === "" || tool_call_id === "") return null;
  return { session_id, run_id, tool_call_id };
}

async function openApprovalNotification(target: ApprovalTarget): Promise<void> {
  try {
    if (!(await fetchInbox())) return;
    const item = useStore
      .getState()
      .inbox.view?.groups.flatMap((group) => group.items)
      .find(
        (candidate) =>
          candidate.source === INBOX_ITEM_SOURCE.approval &&
          candidate.session_id === target.session_id &&
          candidate.run_id === target.run_id &&
          candidate.tool_call_id === target.tool_call_id
      );
    if (item?.source !== INBOX_ITEM_SOURCE.approval) {
      showNotice(
        { title: "Approval no longer waiting" },
        `approval-resolved:${target.run_id}:${target.tool_call_id}`
      );
      return;
    }
    await openRunApprovalAt(item);
    await markInboxRead([item.key]);
  } catch (error) {
    showNotice(
      {
        title: "Couldn’t open approval",
        detail: reportActionFailure("open approval", error),
        status: { word: "failed", tone: "danger" }
      },
      `approval-open-failed:${target.run_id}:${target.tool_call_id}`
    );
  }
}

export function useNativeNotifications(): void {
  useSubscription(() => {
    const bridge = notificationsBridge();
    if (!bridge) return;
    const unsubscribeOpen = bridge.onOpen((opened) => {
      if (!isRecord(opened) || typeof opened.id !== "string") return;
      const { id } = opened;
      const approval = approvalOf(opened.approval);
      if (approval !== null) {
        targets.delete(id);
        void openApprovalNotification(approval);
        return;
      }
      targets.get(id)?.();
      targets.delete(id);
    });
    let seeded = false;
    const check = (view: ReturnType<typeof useStore.getState>["inbox"]["view"]) => {
      if (view === null) return;
      if (!seeded) {
        seeded = true;
        for (const key of itemKeys(view)) ledger.take(`inbox:${key}`);
        return;
      }
      for (const item of waitingItems(view)) {
        const body = rowMeta(item, lookup())
          .map((part) => inlineLabel(part.text))
          .join(", ");
        notify(
          { kind: "ask", key: `inbox:${item.key}` },
          inlineLabel(rowTitle(item)),
          body,
          () => void openInboxItem(item),
          item.source === INBOX_ITEM_SOURCE.approval
            ? {
                session_id: item.session_id,
                run_id: item.run_id,
                tool_call_id: item.tool_call_id
              }
            : null
        );
      }
    };
    check(useStore.getState().inbox.view);
    const unsubscribeInbox = useStore.subscribe((state, previous) => {
      if (state.inbox.view !== previous.inbox.view) check(state.inbox.view);
    });
    const unsubscribeEvents = subscribeAutomationEvents(noteEvent);
    return () => {
      unsubscribeOpen();
      unsubscribeInbox();
      unsubscribeEvents();
    };
  }, []);
}
