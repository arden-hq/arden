import {
  APPROVAL_CARD,
  NEEDS_GRANT,
  PRESENTATION_BODY,
  PRESENTATION_TEXT,
  type ApprovalPresentation,
  type PresentationBody,
  type PresentationText,
  type RuntimeConnectionSnapshot
} from "@arden-hq/protocol/chat";
import {
  APPROVAL_CONNECTION,
  APPROVAL_TEXT,
  type RunApproval,
  type RunApprovalText
} from "@arden-hq/protocol/runs";

export function presentationText(text: PresentationText): string | undefined {
  return text.kind === PRESENTATION_TEXT.text ? text.text : undefined;
}

export function presentationBody(body: PresentationBody): string | undefined {
  return body.kind === PRESENTATION_BODY.body ? body.text : undefined;
}

export function presentationGrant(
  presentation: ApprovalPresentation | null | undefined
): Extract<ApprovalPresentation["needs_grant"], { readonly kind: "needed" }> | undefined {
  return presentation?.needs_grant.kind === NEEDS_GRANT.needed
    ? presentation.needs_grant
    : undefined;
}

export function runApprovalPresentation(approval: RunApproval): ApprovalPresentation | undefined {
  return approval.card.kind === APPROVAL_CARD.presented ? approval.card.presentation : undefined;
}

export function runApprovalConnection(approval: RunApproval): RuntimeConnectionSnapshot | null {
  return approval.connection.kind === APPROVAL_CONNECTION.connection
    ? approval.connection.connection
    : null;
}

export function runApprovalText(text: RunApprovalText): string | undefined {
  return text.kind === APPROVAL_TEXT.text ? text.text : undefined;
}
