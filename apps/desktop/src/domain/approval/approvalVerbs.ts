import { DECISION_WORD } from "@arden-hq/protocol/permissions";
import type { ApprovalPresentation } from "@arden-hq/protocol/chat";
import { quoted } from "@arden-hq/std/count";
import type { FileChangeApproval } from "@/domain/approval/approvalFileChange";

export function approvalHeadline({
  verifiesOutcome,
  fileChange,
  title,
  toolLabel
}: {
  verifiesOutcome: boolean;
  fileChange: FileChangeApproval | null;
  title: string | undefined;
  toolLabel: string;
}): string {
  if (verifiesOutcome) return "Did this tool complete?";
  if (fileChange) return `${fileChange.verb} ${fileChange.name}?`;
  return title || `${DECISION_WORD.allow} ${quoted(toolLabel)}?`;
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
