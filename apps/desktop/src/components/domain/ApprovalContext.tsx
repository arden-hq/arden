import type { ComponentProps } from "react";
import { ApprovalSections } from "@/components/layout/ApprovalCardParts";
import { ApprovalFileChangeDetails } from "@/components/ui/ApprovalFileChange";
import { ApprovalMailDetails } from "@/components/ui/ApprovalMail";
import { ApprovalPresentationDetails } from "@/components/ui/ApprovalPresentationDetails";
import { ProseHunkDiff } from "@/components/ui/ProseHunkDiff";
import { approvalContextParts } from "@/domain/approval/approvalContext";
import type { ApprovalState } from "@/stores/activity-types";

type MailEditing = ComponentProps<typeof ApprovalMailDetails>["editing"];

export function ApprovalContext({
  approval,
  mailShowFrom,
  mailEditing
}: {
  approval: ApprovalState;
  mailShowFrom: boolean;
  mailEditing?: MailEditing;
}): React.JSX.Element | null {
  const { presentation, detail, fileChange, previewLine, pagePatch, command, said } =
    approvalContextParts(approval);
  if (command)
    return presentation === null ? null : (
      <ApprovalPresentationDetails detail={detail} presentation={presentation} />
    );
  if (!said) return null;
  return (
    <ApprovalSections kind="details">
      {presentation && (
        <ApprovalPresentationDetails
          detail={detail}
          presentation={presentation}
          mailShowFrom={mailShowFrom}
          mailEditing={mailEditing}
        />
      )}
      {!presentation && fileChange && (
        <ApprovalFileChangeDetails change={fileChange} diff={approval.diff ?? ""} />
      )}
      {previewLine && (
        <p
          data-plate="well"
          className="approval-card__preview font-mono text-fixed-label leading-[calc(1.25/0.875)] text-ink-soft whitespace-pre-wrap [overflow-wrap:anywhere]"
        >
          {previewLine}
        </p>
      )}
      {pagePatch && <ProseHunkDiff patch={pagePatch} maxRows={Number.POSITIVE_INFINITY} />}
    </ApprovalSections>
  );
}
