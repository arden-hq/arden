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

export function contentExcerpt(content: string, images = 0): string {
  const { text, files } = splitAttachedFiles(content);
  const words = markdownWords(text);
  if (words.length > 0) return words;
  const names = attachedFileNames(files);
  if (names.length > 0 || images === 0) return names;
  return images === 1 ? "Image" : `${images} images`;
}

export function replyExcerpt(replyTo: ChatReplyContext): string {
  return contentExcerpt(replyTo.content);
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
