import { sendChatMessageApi } from "@/api/chat";
import { refreshSessions } from "@/actions/session-roster";
import type { UiMessageImage } from "@/stores/message-types";
import type { ChatApprovalMode } from "@arden-hq/protocol/chat";

export async function sendSessionChatMessage(
  sessionId: string,
  text: string,
  options: {
    readonly clientId: string;
    readonly approvalMode?: ChatApprovalMode;
    readonly images?: ReadonlyArray<UiMessageImage>;
  }
): Promise<void> {
  if (!text.trim()) return;
  await sendChatMessageApi({
    message: text,
    sessionId,
    clientId: options.clientId,
    ...(options.approvalMode === undefined ? {} : { approvalMode: options.approvalMode }),
    ...(options.images?.length ? { images: options.images } : {})
  });
  refreshSessions().catch(() => undefined);
}
