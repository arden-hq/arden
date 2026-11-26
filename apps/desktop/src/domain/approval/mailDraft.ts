import type { MailEdit } from "@/domain/approval/approvalMail";
import { toolDisplay } from "@/domain/tool-display";
import { TOOL_DISPLAY_MAIL } from "@/lib/protocolValues/tools";

export function mailDraftAccount(toolName: string, edit: MailEdit): string | null {
  const asked = edit.requested;
  const mail = toolDisplay(toolName).mail;
  if (mail === TOOL_DISPLAY_MAIL.reply) {
    const messageRef = asked["message_ref"];
    if (typeof messageRef !== "string") return null;
    const separator = messageRef.lastIndexOf(":");
    const account = messageRef.slice(0, separator);
    return separator > 0 && account.includes("@") ? account : null;
  }
  if (mail !== TOOL_DISPLAY_MAIL.send || asked["html"] === true) return null;
  const account = asked["account_ref"];
  return typeof account === "string" && account.includes("@") ? account : null;
}
