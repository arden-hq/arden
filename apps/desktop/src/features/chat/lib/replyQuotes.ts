import {
  attachedFileNames,
  CHAT_REPLY_QUOTES_MAX,
  markdownWords,
  splitAttachedFiles,
  type ChatReplyContext
} from "@arden-hq/protocol/chat";
import { useStore } from "@/stores";
import { selectReplyTo, type ReplyQuotes } from "@/stores/composer-draft";
import { showNotice } from "@/lib/toast/toast";

export function replyExcerpt(replyTo: ChatReplyContext): string {
  const { text, files } = splitAttachedFiles(replyTo.content);
  const words = markdownWords(text);
  return words.length > 0 ? words : attachedFileNames(files);
}

export function quoteInReply(quote: ChatReplyContext): void {
  const state = useStore.getState();
  const quotes = selectReplyTo(state) ?? [];
  if (quotes.some((held) => held.messageId === quote.messageId && held.content === quote.content))
    return;
  if (quotes.length >= CHAT_REPLY_QUOTES_MAX) {
    showNotice({ title: `A reply quotes at most ${CHAT_REPLY_QUOTES_MAX} messages` });
    return;
  }
  state.setEditingId(null);
  state.setReplyTo([...quotes, quote]);
}

export function withoutQuote(quotes: ReplyQuotes, index: number): ReplyQuotes | null {
  const rest = quotes.filter((_, at) => at !== index);
  return rest.length === 0 ? null : rest;
}
