import {
  PRESENTATION_TEXT,
  type ApprovalPresentation,
  type ApprovalPresentationField
} from "@arden-hq/protocol/chat";

type Subject = ApprovalPresentation["subject"];
export const noText: Extract<Subject, { kind: typeof PRESENTATION_TEXT.none }> = {
  kind: PRESENTATION_TEXT.none
};

export const textOf = (text: string): Extract<Subject, { kind: typeof PRESENTATION_TEXT.text }> => ({
  kind: PRESENTATION_TEXT.text,
  text
});

export const plainField = (label: string, value: string): ApprovalPresentationField => ({
  label,
  value,
  from: { kind: "none" }
});

export const presentationOf = (
  fields: Partial<ApprovalPresentation> & Pick<ApprovalPresentation, "title">
): ApprovalPresentation => ({
  attachments: [],
  subject: noText,
  fields: [],
  body: { kind: "none" },
  approve_label: noText,
  reject_label: noText,
  note: noText,
  why: noText,
  grant_label: noText,
  grant_rule: noText,
  needs_grant: { kind: "none" },
  editable: { kind: "fixed" },
  image: { kind: "none" },
  ...fields
});
