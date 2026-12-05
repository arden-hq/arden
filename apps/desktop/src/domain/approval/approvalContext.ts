import {
  APPROVAL_CARD_DETAIL,
  type ApprovalCardDetail,
  type ApprovalPresentation
} from "@arden-hq/protocol/chat";
import { presentationSays } from "@/domain/approval/approvalFields";
import type { ApprovalState } from "@/stores/activity-types";

type FileChangeDetail = Extract<
  ApprovalCardDetail,
  { readonly kind: typeof APPROVAL_CARD_DETAIL.fileChange }
>;

export interface ApprovalContextParts {
  readonly presentation: ApprovalPresentation | null;
  readonly detail: ApprovalCardDetail;
  readonly fileChange: FileChangeDetail | null;
  readonly previewLine: string;
  readonly pagePatch: string;
  readonly command: boolean;
  readonly said: boolean;
}

export function approvalContextParts(approval: ApprovalState): ApprovalContextParts {
  const { presentation, diff } = approval;
  const detail = approval.actions.detail;
  const isDocument =
    detail.kind === APPROVAL_CARD_DETAIL.mail || detail.kind === APPROVAL_CARD_DETAIL.calendar;
  const fileChange = detail.kind === APPROVAL_CARD_DETAIL.fileChange ? detail : null;
  const previewLine = presentation || fileChange ? "" : (approval.preview ?? "");
  const pagePatch = fileChange ? "" : (diff ?? "");
  const command = detail.kind === APPROVAL_CARD_DETAIL.command;
  const said =
    (presentation !== null && (isDocument || presentationSays(presentation))) ||
    (presentation === null && fileChange !== null) ||
    previewLine !== "" ||
    pagePatch !== "";
  return { presentation, detail, fileChange, previewLine, pagePatch, command, said };
}

export function approvalHasContext(approval: ApprovalState): boolean {
  const parts = approvalContextParts(approval);
  return parts.command ? parts.presentation !== null : parts.said;
}
