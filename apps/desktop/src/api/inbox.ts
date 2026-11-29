import {
  inboxDecoders,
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
import { apiDecoded } from "@/api/core";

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
  return apiDecoded(inboxRoutes.view, inboxDecoders.view);
}

export function markInboxRead(keys: string[] | null): Promise<InboxView> {
  return apiDecoded(inboxRoutes.markRead, inboxDecoders.view, {
    method: "POST",
    body: inboxRequests.markRead(keys === null ? { scope: "all" } : { scope: "items", keys })
  });
}

export function dismissInbox(request: DismissInboxRequest): Promise<InboxView> {
  return apiDecoded(inboxRoutes.dismiss, inboxDecoders.view, {
    method: "POST",
    body: inboxRequests.dismiss(request)
  });
}
