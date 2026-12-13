import { Children, type ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";
import { APPROVAL_CARD_DETAIL } from "@arden-hq/protocol/chat";
import { DECISION_WORD } from "@arden-hq/protocol/permissions";
import { ApprovalContext } from "@/components/domain/ApprovalContext";
import { approvalHasContext } from "@/domain/approval/approvalContext";
import { DoneActionCard, type DoneActionReview } from "@/components/domain/DoneActionCards";
import { InlineError } from "@/components/ui/InlineError";
import { mailWordsWith } from "@/domain/approval/approvalMail";
import { doneActionOf, reviewedDoneAction } from "@/domain/approval/doneAction";
import { useStore, type ActivityItem, type ApprovalState } from "@/stores";
import { approvalsAwaitingDecision } from "@/stores/decision-receipts";
import {
  reviewKey,
  useReviewedApprovals,
  type ReviewedApproval
} from "@/stores/reviewed-approvals";

const activityKey = (item: ActivityItem) =>
  reviewKey({ runId: item.runId, toolId: item.toolCallId ?? item.id });

const NO_IDS: readonly string[] = [];

export function WorkResults({
  items,
  children,
  messageId
}: {
  items: readonly ActivityItem[];
  children?: ReactNode;
  messageId?: string | undefined;
}): React.JSX.Element | null {
  const reviews = useReviewedApprovals(
    useShallow((state) => items.map((item) => state.byTool.get(activityKey(item))))
  );
  const reviewedIds = items.flatMap((item, index) =>
    reviews[index] === undefined ? [] : [activityKey(item)]
  );
  const asked = useStore(
    useShallow((state) => {
      if (reviewedIds.length === 0) return NO_IDS;
      const awaiting = approvalsAwaitingDecision(state.pendingApprovals, state.decisionReceipts);
      return reviewedIds.filter((id) => awaiting.some((approval) => reviewKey(approval) === id));
    })
  );
  const done = items.flatMap((item, index) => {
    const review = reviews[index];
    if (asked.includes(activityKey(item))) return [];
    const told = doneActionOf(item);
    if (told !== null) return [{ item, action: told, review, fresh: false }];
    if (review === undefined || item.approval !== null) return [];
    const reviewed = reviewedDoneAction(item, review.choice);
    return reviewed === null ? [] : [{ item, action: reviewed, review, fresh: true }];
  });
  const parts = Children.toArray([
    children,
    items.some(resultMissing) && (
      <InlineError key="failure">Some steps didn't finish. Completed results are kept.</InlineError>
    )
  ]);
  const outcome =
    parts.length === 0 ? null : (
      <div className="board-work-outcome" data-id={messageId}>
        {parts}
      </div>
    );
  if (done.length === 0) return outcome;
  return (
    <>
      {outcome}
      {done.map(({ item, action, review, fresh }) => (
        <DoneActionCard
          key={activityKey(item)}
          action={action}
          fresh={fresh}
          review={review === undefined ? undefined : receiptReview(review)}
        />
      ))}
    </>
  );
}

function reviewedState({ approval, edits }: ReviewedApproval): ApprovalState {
  const detail = approval.actions.detail;
  if (detail.kind !== APPROVAL_CARD_DETAIL.mail || detail.edit === null || edits.kind !== "edited")
    return approval;
  const words = mailWordsWith(detail.edit, edits.arguments);
  const presentation =
    approval.presentation === null
      ? null
      : {
          ...approval.presentation,
          attachments: approval.presentation.attachments.filter(
            (file) => !(file.kind === "file" && words.omit_attachments.includes(file.index))
          )
        };
  return {
    ...approval,
    presentation,
    actions: {
      ...approval.actions,
      detail: { ...detail, subject: words.subject, body: words.body }
    }
  };
}

function receiptReview(review: ReviewedApproval): DoneActionReview | undefined {
  const approval = reviewedState(review);
  const { grant } = review;
  const standing =
    grant.kind === "once"
      ? undefined
      : approval.actions.standing.find((option) => option.decision === grant.decision)?.label;
  const context = approvalHasContext(approval) ? (
    <ApprovalContext approval={approval} mailShowFrom />
  ) : undefined;
  if (context === undefined && standing === undefined) return undefined;
  return {
    context,
    standing: standing === undefined ? undefined : `${DECISION_WORD.alwaysAllow}: ${standing}`
  };
}

function resultMissing(item: ActivityItem): boolean {
  return item.error === true && item.result == null;
}
