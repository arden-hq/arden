import type { ApprovalPresentation } from "@arden-hq/protocol/chat";
import { type CallArguments } from "@/domain/approval/approvalEdits";
import { sameJson } from "@arden-hq/std/json";
import { toolDisplay } from "@/domain/tool-display";

type MailHeader =
  | { readonly label: string; readonly kind: "text"; readonly value: string }
  | {
      readonly label: string;
      readonly kind: "recipients";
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

type MailField = keyof MailWords;

export interface MailEdit {
  readonly fields: ReadonlyArray<MailField>;
  readonly bodyKey: "body" | "note";
  readonly requested: CallArguments;
  readonly words: MailWords;
}

const isMailField = (field: string): field is MailField =>
  field === "subject" || field === "body" || field === "omit_attachments";

const bodyKeyOf = (editable: { readonly fields: ReadonlyArray<string> }): "body" | "note" =>
  editable.fields.includes("note") ? "note" : "body";

function readMailEdit(presentation: ApprovalPresentation, subject: string): MailEdit | null {
  const editable = presentation.editable;
  if (editable === undefined) return null;
  const bodyKey = bodyKeyOf(editable);
  const fields = editable.fields
    .map((field) => (field === "note" ? "body" : field))
    .filter(isMailField);
  if (fields.length !== editable.fields.length) return null;
  const asked = editable.arguments[bodyKey];
  const body = bodyKey === "note" && asked === undefined ? "" : asked;
  const askedSubject = editable.arguments["subject"];
  if (typeof body !== "string") return null;
  if (fields.includes("subject") && typeof askedSubject !== "string") return null;
  return {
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
  const keyOf = (field: MailField) => (field === "body" ? edit.bodyKey : field);
  const patch: CallArguments = Object.fromEntries(
    edit.fields.map((field) => [keyOf(field), words[field]] as const)
  );
  const asked = (field: MailField) => {
    const fallback = field === "omit_attachments" ? [] : undefined;
    return edit.requested[keyOf(field)] ?? (field === "body" ? "" : fallback);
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
  return edit?.bodyKey === "note" || words.body.trim() !== "";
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

function fieldValue(presentation: ApprovalPresentation, label: string): string {
  return presentation.fields.find((field) => field.label === label)?.value.trim() ?? "";
}

function recipients(presentation: ApprovalPresentation, label: "To" | "Cc"): string[] {
  return presentation.fields
    .filter((field) => field.label.replace(CONTINUED, "") === label)
    .flatMap((field) => field.value.split(",").map((address) => address.trim()))
    .filter(Boolean);
}

export function readMailApproval(
  toolName: string,
  presentation: ApprovalPresentation | undefined
): MailApproval | null {
  if (toolDisplay(toolName).mail === undefined || !presentation?.body) return null;
  if (presentation.body.label !== "Message") return null;
  const from = fieldValue(presentation, "From");
  const to = recipients(presentation, "To");
  if (from === "" || to.length === 0) return null;
  const cc = recipients(presentation, "Cc");
  const subject = fieldValue(presentation, "Subject");
  return {
    headers: [
      { label: "From", kind: "text", value: from },
      { label: "To", kind: "recipients", addresses: to },
      ...(cc.length === 0 ? [] : [{ label: "Cc", kind: "recipients", addresses: cc } as const]),
      { label: "Subject", kind: "text", value: subject }
    ],
    body: presentation.body.text,
    attachments: presentation.attachments ?? [],
    edit: readMailEdit(presentation, subject)
  };
}
