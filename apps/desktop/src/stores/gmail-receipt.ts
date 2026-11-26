import { GMAIL_SEND, type GmailSendReceipt } from "@arden-hq/protocol/chat";
import { gmailThreadUrl as threadUrl, gmailViewUrl } from "@arden-hq/protocol/google";
import { isRecord } from "@arden-hq/std/json";
import { toolDataOf, type ToolResult } from "@/stores/tool-result-event";
import { toolDisplay } from "@/domain/tool-display";

export interface MailSendProof {
  readonly receipt: GmailSendReceipt;
  readonly accountRef: string | null;
}

export function mailSendProofFromToolResult(
  event: Pick<ToolResult, "name" | "is_error" | "gmail_send" | "data">
): MailSendProof | undefined {
  if (
    toolDisplay(event.name).mail === undefined ||
    event.is_error !== false ||
    event.gmail_send.kind !== GMAIL_SEND.confirmed
  )
    return undefined;
  const data = toolDataOf(event.data);
  const accountRef =
    isRecord(data) && typeof data.account_ref === "string" ? data.account_ref : null;
  return { receipt: event.gmail_send.receipt, accountRef };
}

export interface MailDraftSaved {
  readonly account: string;
}

export function mailDraftFromToolResult(
  event: Pick<ToolResult, "name" | "is_error" | "data">
): MailDraftSaved | undefined {
  if (
    toolDisplay(event.name).mail === undefined ||
    event.is_error !== false ||
    !isRecord(toolDataOf(event.data))
  )
    return undefined;
  const draft = toolDataOf(event.data)?.gmail_draft;
  if (!isRecord(draft) || typeof draft.account !== "string" || typeof draft.draft_id !== "string")
    return undefined;
  return { account: draft.account };
}

export function gmailThreadUrl(proof: MailSendProof): string | null {
  if (proof.accountRef === null) return null;
  return threadUrl(proof.accountRef, proof.receipt.provider_thread_id);
}

export function gmailDraftsUrl(draft: MailDraftSaved): string {
  return gmailViewUrl(draft.account, "drafts");
}
