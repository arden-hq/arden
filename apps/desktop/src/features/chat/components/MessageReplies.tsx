import type { ChatReplyContext } from "@arden-hq/protocol/chat";
import { ReplyLine, type ReplySide } from "@/components/layout/ReplyLine";
import { useStore } from "@/stores";
import { navigateToMessage } from "@/actions/navigation";
import { lightReplySource } from "@/features/chat/lib/replySource";
import { useNativeMenu } from "@/lib/menu/nativeContextMenu";
import { copyText } from "@/lib/desktop/clipboard";
import { replyExcerpt } from "@/features/chat/lib/replyQuotes";

function showOriginal(sessionId: string | null, messageId: string, excerpt: string): void {
  if (!sessionId) return;
  void navigateToMessage(sessionId, messageId);
  const { order, messages } = useStore.getState();
  const rowId = order.find((id) => (messages.get(id)?.sourceMessageId ?? id) === messageId);
  const original =
    rowId === undefined
      ? null
      : document.querySelector(`.board-chat__lane [data-id="${CSS.escape(rowId)}"]`);
  if (original) lightReplySource(original, excerpt);
}

function ReplyQuoteLine({ replyTo, side }: { replyTo: ChatReplyContext; side: ReplySide }) {
  const sessionId = useStore((s) => s.currentSessionId);
  const excerpt = replyExcerpt(replyTo);
  const menuRef = useNativeMenu<HTMLButtonElement>((button) => [
    { id: "show-original", label: "Show original", run: () => button.click() },
    { id: "copy-quote", label: "Copy quote", run: () => void copyText(replyTo.content) }
  ]);
  return (
    <ReplyLine
      excerpt={excerpt}
      side={side}
      menuRef={menuRef}
      onActivate={() => showOriginal(sessionId, replyTo.messageId, excerpt)}
    />
  );
}

export function ReplyLines({
  replyTo,
  side
}: {
  replyTo: ReadonlyArray<ChatReplyContext> | undefined;
  side: ReplySide;
}): React.JSX.Element[] | null {
  if (replyTo === undefined || replyTo.length === 0) return null;
  return replyTo.map((quoted) => (
    <ReplyQuoteLine key={`${quoted.messageId}:${quoted.content}`} replyTo={quoted} side={side} />
  ));
}
