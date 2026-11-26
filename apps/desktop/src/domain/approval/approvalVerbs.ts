import type { ApprovalPresentation } from "@arden-hq/protocol/chat";
import type { ApprovalState } from "@/stores/activity-types";

export function approvalHeadline(approval: Pick<ApprovalState, "actions">): string {
  return approval.actions.headline;
}

export function presentationSays(presentation: ApprovalPresentation): boolean {
  return (
    Boolean(presentation.subject) ||
    presentation.fields.length > 0 ||
    Boolean(presentation.body) ||
    Boolean(presentation.image) ||
    (presentation.attachments?.length ?? 0) > 0
  );
}
