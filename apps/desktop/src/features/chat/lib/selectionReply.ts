import { afterFrames } from "@/lib/dom/schedule";
import { UI_ROLE } from "@/stores/message-types";
import { useStore } from "@/stores";
import { quoteInReply } from "@/features/chat/lib/replyQuotes";

export interface SelectionReplyTarget {
  range: Range;
  messageId: string;
}

function elementOf(node: Node | null): Element | null {
  if (node instanceof Element) return node;
  return node === null ? null : node.parentElement;
}

export function selectionReplyTarget(
  selection: Selection | null = document.getSelection()
): SelectionReplyTarget | null {
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  const start = elementOf(range.startContainer)?.closest(".board-assistant__prose") ?? null;
  const end = elementOf(range.endContainer)?.closest(".board-assistant__prose") ?? null;
  const article = start?.closest<HTMLElement>(".board-chat__lane article[data-id]") ?? null;
  if (!start || start !== end || !article?.dataset.id) return null;
  return { range, messageId: article.dataset.id };
}

export function replyToSelection(target: SelectionReplyTarget | null): void {
  if (!target) return;
  const text = target.range.toString().replace(/\s+/g, " ").trim();
  const message = useStore.getState().messages.get(target.messageId);
  document.getSelection()?.removeAllRanges();
  if (!message || text.length === 0) return;
  quoteInReply({
    messageId: message.sourceMessageId ?? message.id,
    role: UI_ROLE.assistant,
    content: text
  });
  afterFrames(1, () =>
    document.querySelector<HTMLElement>("#message-input")?.focus({ preventScroll: true })
  );
}
