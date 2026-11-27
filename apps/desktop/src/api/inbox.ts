import {
  inboxRequests,
  inboxRoutes,
  type DismissInboxRequest,
  type InboxApprovalItem,
  type InboxBlockedTaskItem,
  type InboxFailureGroupItem,
  type InboxGroup,
  type InboxPlanLimitItem,
  type InboxItem,
  type InboxView
} from "@arden-hq/protocol/inbox";
import { apiJson } from "@/api/core";

export type {
  DismissInboxRequest,
  InboxApprovalItem,
  InboxBlockedTaskItem,
  InboxFailureGroupItem,
  InboxGroup,
  InboxPlanLimitItem,
  InboxItem,
  InboxView
};

export function fetchInbox(): Promise<InboxView> {
  return apiJson<InboxView>(inboxRoutes.view);
}

export function markInboxRead(keys: string[] | null): Promise<InboxView> {
  return apiJson<InboxView>(inboxRoutes.markRead, {
    method: "POST",
    body: inboxRequests.markRead(keys === null ? { scope: "all" } : { scope: "items", keys })
  });
}

export function dismissInbox(request: DismissInboxRequest): Promise<InboxView> {
  return apiJson<InboxView>(inboxRoutes.dismiss, {
    method: "POST",
    body: inboxRequests.dismiss(request)
  });
}
