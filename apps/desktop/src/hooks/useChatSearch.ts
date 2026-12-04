import { useMemo, useState } from "react";
import {
  CHAT_SEARCH_MATCH,
  type ChatSearchByMessage,
  type ChatSearchByName,
  type ChatSearchChat,
  type ChatSearchResponse
} from "@arden-hq/protocol/sessions";
import { navigateToSession } from "@/actions/navigation";
import { searchChatsApi } from "@/api/sessions";
import { ALL_CHATS_MIN_CHARS, carryChatFind } from "@/lib/chatFind";
import { useTimeout } from "@/lib/react/useTimeout";

const SEARCH_DEBOUNCE_MS = 150;

type Searched =
  | { readonly kind: "found"; readonly query: string; readonly response: ChatSearchResponse }
  | { readonly kind: "failed"; readonly query: string };

export type ChatSearchStatus = "idle" | "searching" | "failed" | "done";

export interface ChatSearch {
  readonly status: ChatSearchStatus;
  readonly hits: readonly ChatSearchByMessage[];
  readonly titles: readonly ChatSearchByName[];
  readonly more: boolean;
}

const NO_HITS: readonly ChatSearchByMessage[] = [];
const NO_TITLES: readonly ChatSearchByName[] = [];

function isMessageHit(chat: ChatSearchChat): chat is ChatSearchByMessage {
  return chat.match === CHAT_SEARCH_MATCH.message;
}

function isTitleHit(chat: ChatSearchChat): chat is ChatSearchByName {
  return chat.match === CHAT_SEARCH_MATCH.name;
}

function statusOf(ready: boolean, searched: Searched | undefined, query: string): ChatSearchStatus {
  if (!ready) return "idle";
  if (searched === undefined || searched.query !== query) return "searching";
  return searched.kind === "failed" ? "failed" : "done";
}

export function useChatSearch(query: string, on: boolean): ChatSearch {
  const [searched, setSearched] = useState<Searched | undefined>(undefined);
  const trimmed = query.trim();
  const ready = on && trimmed.length >= ALL_CHATS_MIN_CHARS;

  useTimeout(
    (signal) => {
      void searchChatsApi(trimmed, signal)
        .then((found): Searched => ({ kind: "found", query: trimmed, response: found }))
        .catch((): Searched => ({ kind: "failed", query: trimmed }))
        .then((next) => {
          if (!signal.aborted) setSearched(next);
        });
    },
    ready ? SEARCH_DEBOUNCE_MS : null,
    { restartOn: [trimmed] }
  );

  const response =
    ready && searched?.kind === "found" && searched.query === trimmed
      ? searched.response
      : undefined;
  const status = statusOf(ready, searched, trimmed);
  const hits = useMemo(
    () => (response === undefined ? NO_HITS : response.chats.filter(isMessageHit)),
    [response]
  );
  const titles = useMemo(
    () => (response === undefined ? NO_TITLES : response.chats.filter(isTitleHit)),
    [response]
  );
  const more = response?.has_more === true;
  return useMemo(() => ({ status, hits, titles, more }), [status, hits, titles, more]);
}

export function openChatHit(chat: ChatSearchByMessage, query: string): void {
  const opening = navigateToSession(chat.session_id, {
    around: chat.hit.message_id,
    focusMessageId: chat.hit.message_id
  });
  const [start, end] = chat.hit.ranges[0] ?? [0, 0];
  const word = chat.hit.snippet.slice(start, end) || query.trim();
  carryChatFind({ query: word, messageId: chat.hit.message_id }, opening);
}
