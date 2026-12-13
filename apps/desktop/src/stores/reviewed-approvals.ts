import { create } from "zustand";
import type { ApprovalStandingDecision } from "@arden-hq/protocol/chat";
import type { CallArguments } from "@/domain/approval/approvalEdits";
import type { ApprovalState } from "@/stores/activity-types";

export const REVIEW_CHOICE = { allow: "allow", draft: "draft", deny: "deny" } as const;
export type ReviewChoice = (typeof REVIEW_CHOICE)[keyof typeof REVIEW_CHOICE];

export type ReviewGrant =
  | { readonly kind: "once" }
  | { readonly kind: "standing"; readonly decision: ApprovalStandingDecision };

export type ReviewEdits =
  | { readonly kind: "as-asked" }
  | { readonly kind: "edited"; readonly arguments: CallArguments };

export interface ReviewedApproval {
  readonly approval: ApprovalState;
  readonly choice: ReviewChoice;
  readonly grant: ReviewGrant;
  readonly edits: ReviewEdits;
}

export const REVIEW_ONCE: ReviewGrant = { kind: "once" };
export const REVIEW_AS_ASKED: ReviewEdits = { kind: "as-asked" };

const REVIEW_LIMIT = 100;

export function reviewKey(request: Pick<ApprovalState, "runId" | "toolId">): string {
  return JSON.stringify([request.runId, request.toolId]);
}

export const useReviewedApprovals = create<{
  readonly byTool: ReadonlyMap<string, ReviewedApproval>;
}>(() => ({ byTool: new Map() }));

export function holdReview(review: ReviewedApproval): void {
  useReviewedApprovals.setState(({ byTool }) => {
    const next = new Map(byTool);
    next.delete(reviewKey(review.approval));
    next.set(reviewKey(review.approval), review);
    for (const toolId of next.keys()) {
      if (next.size <= REVIEW_LIMIT) break;
      next.delete(toolId);
    }
    return { byTool: next };
  });
}

export function dropReview(review: ReviewedApproval): void {
  useReviewedApprovals.setState(({ byTool }) => {
    if (byTool.get(reviewKey(review.approval)) !== review) return { byTool };
    const next = new Map(byTool);
    next.delete(reviewKey(review.approval));
    return { byTool: next };
  });
}
