import type { UiMessage } from "@/stores/message-types";

export interface MessageSourceFocus {
  readonly phase: MessageSourceFocusPhase;
  readonly sessionId: string;
  readonly messageId: string;
  readonly rowId: string | null;
  readonly nonce: number;
}

type MessageSourceFocusPhase = "loading" | "ready" | "settled";

export type SourceIndexedMessage = Pick<UiMessage, "sourceMessageId">;

export function messageInSourceFocus(
  id: string,
  message: SourceIndexedMessage | null | undefined,
  focus: MessageSourceFocus | null | undefined,
  currentSessionId: string | null | undefined
): boolean {
  if (!message || !focus || currentSessionId !== focus.sessionId) return false;
  if (focus.rowId !== null) return id === focus.rowId;
  return message.sourceMessageId === focus.messageId;
}

export function firstMessageIdInSourceFocus<T extends SourceIndexedMessage>(
  order: string[],
  messages: Map<string, T>,
  focus: MessageSourceFocus | null | undefined,
  currentSessionId: string | null | undefined
): string | null {
  if (!focus || currentSessionId !== focus.sessionId) return null;
  if (focus.rowId !== null && order.includes(focus.rowId)) return focus.rowId;
  for (const id of order) {
    if (messages.get(id)?.sourceMessageId === focus.messageId) return id;
  }
  return null;
}
