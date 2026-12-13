import type { MailCard } from "@arden-hq/protocol/sessions/mail";
import type { ApprovalState } from "@/stores/activity-types";
import {
  APPROVAL_CARD_DETAIL,
  EDITABLE_KIND,
  MAIL_EDIT_BODY_KEY,
  MAIL_EDIT_FIELD,
  type MailApprovalEdit,
  type MailEditField
} from "@arden-hq/protocol/chat";
import { type CallArguments } from "@/domain/approval/approvalEdits";
import { sameJson } from "@arden-hq/std/json";

export interface MailWords {
  readonly omit_attachments: ReadonlyArray<number>;
  readonly subject: string;
  readonly body: string;
}

export function mailEditPatch(edit: MailApprovalEdit, words: MailWords): CallArguments | undefined {
  const keyOf = (field: MailEditField) => (field === MAIL_EDIT_FIELD.body ? edit.body_key : field);
  const patch: CallArguments = Object.fromEntries(
    edit.fields.map((field) => [keyOf(field), words[field]] as const)
  );
  const changed = edit.fields.some((field) => !sameJson(edit[field], words[field]));
  return changed ? patch : undefined;
}

const omittedAttachments = (value: unknown): ReadonlyArray<number> =>
  Array.isArray(value)
    ? value.filter(
        (item): item is number => typeof item === "number" && Number.isInteger(item) && item >= 0
      )
    : [];

export function mailWordsWith(edit: MailApprovalEdit, saved: CallArguments | undefined): MailWords {
  const subject = saved?.["subject"];
  const body = saved?.[edit.body_key];
  return {
    omit_attachments:
      saved?.["omit_attachments"] === undefined
        ? edit.omit_attachments
        : omittedAttachments(saved["omit_attachments"]),
    subject:
      edit.fields.includes(MAIL_EDIT_FIELD.subject) && typeof subject === "string"
        ? subject
        : edit.subject,
    body: edit.fields.includes(MAIL_EDIT_FIELD.body) && typeof body === "string" ? body : edit.body
  };
}

export function mailWordsSendable(words: MailWords, edit: MailApprovalEdit | null = null): boolean {
  return edit?.body_key === MAIL_EDIT_BODY_KEY.note || words.body.trim() !== "";
}

export function draftsAwaitingReview(
  cards: readonly MailCard[],
  approvals: readonly ApprovalState[]
): readonly MailCard[] {
  if (cards.length === 0 || approvals.length === 0) return cards;
  const reviewing = new Set<string>();
  for (const approval of approvals) {
    const edit = approval.presentation?.editable;
    if (
      approval.actions.detail.kind !== APPROVAL_CARD_DETAIL.mail ||
      !edit ||
      edit.kind === EDITABLE_KIND.fixed
    )
      continue;
    const ref = edit.arguments["draft_ref"];
    if (typeof ref === "string") reviewing.add(ref);
  }
  return cards.filter((card) => !reviewing.has(card.ref));
}
