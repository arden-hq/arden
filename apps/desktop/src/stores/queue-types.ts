import type { ChatSentFrom } from "@arden-hq/protocol/chat";
import { type UiMessageImage, type UserMessage } from "@/stores/message-types";

export const QUEUED_STATUS = {
  pending: "pending",
  sending: "sending",
  failed: "failed"
} as const;

interface QueuedMessageBase {
  clientId: string;
  text: string;
  images: UiMessageImage[];
  sentFrom: ChatSentFrom | null;
  enqueuedAt: number;
}

export type QueuedMessage = QueuedMessageBase &
  (
    | { status: typeof QUEUED_STATUS.pending | typeof QUEUED_STATUS.sending }
    | { status: typeof QUEUED_STATUS.failed; failedReason: string | null }
  );

export interface PendingSteer {
  approvalReply: {
    readonly runId: string;
    readonly toolId: string;
    readonly askedAt: string;
  } | null;
  sessionId: string;
  message: UserMessage;
}
