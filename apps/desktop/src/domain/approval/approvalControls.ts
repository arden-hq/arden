import type { ApprovalState } from "@/stores";

export function approvalControls(approval: Pick<ApprovalState, "source">): { extras: boolean } {
  return { extras: approval.source !== "deferred" };
}
