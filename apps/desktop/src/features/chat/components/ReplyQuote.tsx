import type { ChatReplyContext } from "@arden-hq/protocol/chat";
import { Quote } from "@/components/layout/Quote";
import { useStore } from "@/stores";
import { navigateToMessage } from "@/actions/navigation";
import { lightReplySource } from "@/features/chat/lib/replySource";
import { useNativeMenu } from "@/lib/menu/nativeContextMenu";
import { copyText } from "@/lib/desktop/clipboard";
import { replyAuthor, replyExcerpt } from "@/features/chat/components/replyQuoteText";

export function ReplyQuote({
  replyTo,
  placement = "column"
}: {
  replyTo: ChatReplyContext;
  placement?: "column" | "standalone";
}) {
  const sessionId = useStore((s) => s.currentSessionId);
  const excerpt = replyExcerpt(replyTo);
  const menuRef = useNativeMenu<HTMLButtonElement>((button) => [
    { id: "show-original", label: "Show original", run: () => button.click() },
    { id: "copy-quote", label: "Copy quote", run: () => void copyText(replyTo.content) }
  ]);
  return (
    <Quote
      author={replyAuthor(replyTo)}
      excerpt={excerpt}
      placement={placement}
      menuRef={menuRef}
      onActivate={() => {
        if (!sessionId) return;
        void navigateToMessage(sessionId, replyTo.messageId);
        const { order, messages } = useStore.getState();
        const rowId = order.find(
          (id) => (messages.get(id)?.sourceMessageId ?? id) === replyTo.messageId
        );
        const original =
          rowId === undefined
            ? null
            : document.querySelector(`.board-chat__lane [data-id="${CSS.escape(rowId)}"]`);
        if (original) lightReplySource(original, excerpt);
      }}
    />
  );
}
