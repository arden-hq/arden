import {
  EDITABLE_KIND,
  PRESENTATION_BODY,
  type ApprovalPresentation
} from "@arden-hq/protocol/chat";
import { type CallArguments } from "@/domain/approval/approvalEdits";
import { sameJson } from "@arden-hq/std/json";
import { toolDisplay } from "@/domain/tool-display";
import {
  DOCUMENT_FIELD_LABEL,
  type DocumentFieldLabel
} from "@/domain/approval/documentFieldLabel";

export const MAIL_HEADER_KIND = {
  text: "text",
  recipients: "recipients"
} as const;

type MailHeader =
  | {
      readonly label: DocumentFieldLabel;
      readonly kind: typeof MAIL_HEADER_KIND.text;
      readonly value: string;
    }
  | {
      readonly label: DocumentFieldLabel;
      readonly kind: typeof MAIL_HEADER_KIND.recipients;
      readonly addresses: ReadonlyArray<string>;
    };

export interface MailApproval {
  readonly headers: ReadonlyArray<MailHeader>;
  readonly body: string;
  readonly attachments: NonNullable<ApprovalPresentation["attachments"]>;
  readonly edit: MailEdit | null;
}

export interface MailWords {
  readonly omit_attachments: ReadonlyArray<number>;
  readonly subject: string;
  readonly body: string;
}

const MAIL_FIELD = {
  subject: "subject",
  body: "body",
  omitAttachments: "omit_attachments"
} as const satisfies Record<string, keyof MailWords>;

type MailField = (typeof MAIL_FIELD)[keyof typeof MAIL_FIELD];

export interface MailEdit {
  readonly account: string | null;
  readonly fields: ReadonlyArray<MailField>;
  readonly bodyKey: MailEditBodyKey;
  readonly requested: CallArguments;
  readonly words: MailWords;
}

const MAIL_EDIT_BODY_KEY = { body: "body", note: "note" } as const;
type MailEditBodyKey = (typeof MAIL_EDIT_BODY_KEY)[keyof typeof MAIL_EDIT_BODY_KEY];

const MAIL_FIELDS: ReadonlySet<string> = new Set(Object.values(MAIL_FIELD));

const isMailField = (field: string): field is MailField => MAIL_FIELDS.has(field);

const bodyKeyOf = (editable: { readonly fields: ReadonlyArray<string> }): MailEditBodyKey =>
  editable.fields.includes(MAIL_EDIT_BODY_KEY.note)
    ? MAIL_EDIT_BODY_KEY.note
    : MAIL_EDIT_BODY_KEY.body;

function readMailEdit(presentation: ApprovalPresentation, subject: string): MailEdit | null {
  const editable = presentation.editable;
  if (editable.kind === EDITABLE_KIND.fixed) return null;
  const bodyKey = bodyKeyOf(editable);
  const fields = editable.fields
    .map((field) => (field === MAIL_EDIT_BODY_KEY.note ? MAIL_FIELD.body : field))
    .filter(isMailField);
  if (fields.length !== editable.fields.length) return null;
  const asked = editable.arguments[bodyKey];
  const body = bodyKey === MAIL_EDIT_BODY_KEY.note && asked === undefined ? "" : asked;
  const askedSubject = editable.arguments["subject"];
  if (typeof body !== "string") return null;
  if (fields.includes("subject") && typeof askedSubject !== "string") return null;
  return {
    account: editable.kind === EDITABLE_KIND.mailDraft ? editable.account : null,
    fields,
    bodyKey,
    requested: editable.arguments,
    words: {
      subject: typeof askedSubject === "string" ? askedSubject : subject,
      body,
      omit_attachments: omittedAttachments(editable.arguments["omit_attachments"])
    }
  };
}

export function mailEditPatch(edit: MailEdit, words: MailWords): CallArguments | undefined {
  const keyOf = (field: MailField) => (field === MAIL_FIELD.body ? edit.bodyKey : field);
  const patch: CallArguments = Object.fromEntries(
    edit.fields.map((field) => [keyOf(field), words[field]] as const)
  );
  const asked = (field: MailField) => {
    const fallback = field === MAIL_FIELD.omitAttachments ? [] : undefined;
    return edit.requested[keyOf(field)] ?? (field === MAIL_FIELD.body ? "" : fallback);
  };
  const changed = edit.fields.some((field) => !sameJson(asked(field), patch[keyOf(field)]));
  return changed ? patch : undefined;
}

const omittedAttachments = (value: unknown): ReadonlyArray<number> =>
  Array.isArray(value)
    ? value.filter(
        (item): item is number => typeof item === "number" && Number.isInteger(item) && item >= 0
      )
    : [];

export function mailWordsWith(edit: MailEdit, saved: CallArguments | undefined): MailWords {
  const subject = saved?.["subject"];
  const body = saved?.[edit.bodyKey];
  return {
    omit_attachments:
      saved?.["omit_attachments"] === undefined
        ? edit.words.omit_attachments
        : omittedAttachments(saved["omit_attachments"]),
    subject:
      edit.fields.includes("subject") && typeof subject === "string" ? subject : edit.words.subject,
    body: edit.fields.includes("body") && typeof body === "string" ? body : edit.words.body
  };
}

export function mailWordsSendable(words: MailWords, edit: MailEdit | null = null): boolean {
  return edit?.bodyKey === MAIL_EDIT_BODY_KEY.note || words.body.trim() !== "";
}

export function mailApprovalSendable(
  toolName: string,
  presentation: ApprovalPresentation | undefined,
  edits: CallArguments | undefined
): boolean {
  const edit = readMailApproval(toolName, presentation)?.edit ?? null;
  return edit === null || mailWordsSendable(mailWordsWith(edit, edits), edit);
}

const CONTINUED = / \d+$/u;

function fieldValue(presentation: ApprovalPresentation, label: DocumentFieldLabel): string {
  return presentation.fields.find((field) => field.label === label)?.value.trim() ?? "";
}

function recipients(
  presentation: ApprovalPresentation,
  label: typeof DOCUMENT_FIELD_LABEL.to | typeof DOCUMENT_FIELD_LABEL.cc
): string[] {
  return presentation.fields
    .filter((field) => field.label.replace(CONTINUED, "") === label)
    .flatMap((field) => field.value.split(",").map((address) => address.trim()))
    .filter(Boolean);
}

export function readMailApproval(
  toolName: string,
  presentation: ApprovalPresentation | undefined
): MailApproval | null {
  if (toolDisplay(toolName).mail === undefined || presentation === undefined) return null;
  const body = presentation.body;
  if (body.kind !== PRESENTATION_BODY.body || body.label !== DOCUMENT_FIELD_LABEL.message)
    return null;
  const from = fieldValue(presentation, DOCUMENT_FIELD_LABEL.from);
  const to = recipients(presentation, DOCUMENT_FIELD_LABEL.to);
  if (from === "" || to.length === 0) return null;
  const cc = recipients(presentation, DOCUMENT_FIELD_LABEL.cc);
  const subject = fieldValue(presentation, DOCUMENT_FIELD_LABEL.subject);
  return {
    headers: [
      { label: DOCUMENT_FIELD_LABEL.from, kind: "text", value: from },
      { label: DOCUMENT_FIELD_LABEL.to, kind: "recipients", addresses: to },
      ...(cc.length === 0
        ? []
        : [{ label: DOCUMENT_FIELD_LABEL.cc, kind: "recipients", addresses: cc } as const]),
      { label: DOCUMENT_FIELD_LABEL.subject, kind: "text", value: subject }
    ],
    body: body.text,
    attachments: presentation.attachments,
    edit: readMailEdit(presentation, subject)
  };
}
