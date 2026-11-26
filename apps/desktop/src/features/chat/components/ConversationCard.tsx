import type { ConversationExtensionKey } from "@/stores/tool-result-extensions";
import { CARDS, type ConversationCardOf } from "@/features/chat/components/conversationCards";
import { ChatGroupSource } from "@/domain/chat/ChatGroupSource";
import { useStore } from "@/stores";
import { transcriptDisplayMeta } from "@/stores/transcript-display";

export function ConversationCardView<K extends ConversationExtensionKey>({
  card,
  messageId
}: {
  readonly card: ConversationCardOf<K>;
  readonly messageId: string;
}): React.ReactNode {
  const message = useStore((state) => state.messages.get(messageId));
  const content = CARDS[card.key](card);
  if (message === undefined) return content;
  return (
    <ChatGroupSource mark={transcriptDisplayMeta(message).groupMark}>{content}</ChatGroupSource>
  );
}
