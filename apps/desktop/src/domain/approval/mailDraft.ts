import type { MailEdit } from "@/domain/approval/approvalMail";
import { toolDisplay } from "@/domain/tool-display";

export function mailDraftAccount(toolName: string, edit: MailEdit): string | null {
  const asked = edit.requested;
  const mail = toolDisplay(toolName).mail;
  if (mail === "reply") {
    const messageRef = asked["message_ref"];
    if (typeof messageRef !== "string") return null;
    const separator = messageRef.lastIndexOf(":");
    const account = messageRef.slice(0, separator);
    return separator > 0 && account.includes("@") ? account : null;
  }
  if (mail !== "send" || asked["html"] === true) return null;
  const account = asked["account_ref"];
  return typeof account === "string" && account.includes("@") ? account : null;
}
