import type { FormEvent, ReactNode } from "react";
import type { ApprovalDecision } from "@/actions/approvals";
import { ApprovalDecisionRow } from "@/components/domain/ApprovalDecisionRow";
import { ApprovalSections } from "@/components/layout/ApprovalCardParts";
import { CardHead } from "@/components/ui/CardParts";
import type { ApprovalState } from "@/stores";

function ApprovalCardHeading({
  approval,
  fallbackTitle
}: {
  approval: ApprovalState;
  fallbackTitle: string;
}): React.JSX.Element {
  return (
    <div className="approval-card__heading">
      <CardHead
        title={
          <h3 className="chat-card-title text-ink">
            {approval.presentation?.title ?? fallbackTitle}
          </h3>
        }
      />
    </div>
  );
}

export function SecretApprovalCard({
  approval,
  fallbackTitle,
  disabled,
  canApprove,
  allowDisabled,
  onSubmit,
  onDecision,
  children
}: {
  approval: ApprovalState;
  fallbackTitle: string;
  disabled: boolean;
  canApprove?: boolean | undefined;
  allowDisabled?: boolean | undefined;
  onSubmit?: ((event: FormEvent) => void) | undefined;
  onDecision: (decision: ApprovalDecision) => void;
  children: ReactNode;
}): React.JSX.Element {
  const body = (
    <>
      <ApprovalCardHeading approval={approval} fallbackTitle={fallbackTitle} />
      <ApprovalDecisionRow
        approval={approval}
        disabled={disabled}
        canApprove={canApprove}
        allowDisabled={allowDisabled}
        context={<ApprovalSections kind="secret">{children}</ApprovalSections>}
        onDecision={onDecision}
      />
    </>
  );
  if (onSubmit !== undefined) {
    return (
      <form className="site-secret-card" onSubmit={onSubmit} autoComplete="off">
        {body}
      </form>
    );
  }
  return <div className="site-secret-card">{body}</div>;
}
