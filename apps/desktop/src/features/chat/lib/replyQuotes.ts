import { CHAT_REPLY_QUOTES_MAX, type ChatReplyContext } from "@arden-hq/protocol/chat";
import { useStore } from "@/stores";
import { selectReplyTo, type ReplyQuotes } from "@/stores/composer-draft";
import { showNotice } from "@/lib/toast/toast";

/** Add a quote to the reply being written. The same quote is not added twice. */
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
