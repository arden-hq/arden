import type { ApprovalState } from "@/stores";
import { DECISION_ROUTE_SOURCE_KIND } from "@/lib/protocolValues/chat";

export function approvalControls(approval: Pick<ApprovalState, "source">): { extras: boolean } {
  return { extras: approval.source !== DECISION_ROUTE_SOURCE_KIND.deferred };
}
