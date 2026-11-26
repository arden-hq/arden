import { useAfterFrames } from "@/lib/react/useFrames";
import { useRef, useState } from "react";
import { useTimeout } from "@/lib/react/useTimeout";
import type { ChatSearchChat, ChatSearchResponse } from "@arden-hq/protocol/sessions";
import { chatName } from "@arden-hq/protocol/views";
import { searchChatsApi } from "@/api/sessions";
import { navigateToSession } from "@/actions/navigation";
import { MessageSquare } from "@/components/icons";
import { EmptyLine } from "@/components/ui/EmptyLine";
import { Palette } from "@/components/ui/Palette";
import { PaletteList } from "@/components/ui/PaletteList";
import { ALL_CHATS_MIN_CHARS, snippetSegments } from "@/features/chat/lib/chatFind";
import { carryChatFind } from "@/features/chat/lib/chatFindRequest";
import { formatRelativePast } from "@/lib/format/format";
import { hasBlockingOverlay } from "@/lib/dom/overlayStack";
import { useShortcut } from "@/lib/shell/shortcutLayer";
import { ICON } from "@/lib/theme/icons";
import { useViewStore } from "@/stores/view";

const SEARCH_DEBOUNCE_MS = 150;

type Searched =
  | { readonly kind: "found"; readonly query: string; readonly response: ChatSearchResponse }
  | { readonly kind: "failed"; readonly query: string };

/** Find across all chats: one row per chat (name, newest matching message, date),
 * chats whose name matches first. Opening a row lands on that message with find open. */
export function ChatSearchPalette(): React.JSX.Element {
  const opened = useViewStore((state) => state.chatSearch);
  const openChatSearch = useViewStore((state) => state.openChatSearch);
  const close = useViewStore((state) => state.closeChatSearch);
  const open = opened !== null;

  useShortcut("findInAllChats", (event) => {
    if (!open && hasBlockingOverlay()) return false;
    event.preventDefault();
    if (open) close();
    else openChatSearch();
    return true;
  });

  return (
    <Palette open={open} onClose={close} label="Find in all chats" kind="detailed">
      {opened !== null && <ChatSearchBody initialQuery={opened.query} onClose={close} />}
    </Palette>
  );
}

function ChatSearchBody({
  initialQuery,
  onClose
}: {
  readonly initialQuery: string;
  readonly onClose: () => void;
}) {
  const [query, setQuery] = useState(initialQuery);
  const [searched, setSearched] = useState<Searched | undefined>(undefined);
  const inputRef = useRef<HTMLInputElement>(null);
  const trimmed = query.trim();
  const ready = trimmed.length >= ALL_CHATS_MIN_CHARS;
  // The last results stay up while the next search runs, so rows never blink out.
  const response = ready && searched?.kind === "found" ? searched.response : undefined;

  useAfterFrames(() => inputRef.current?.select(), 1);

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

  const openChat = (chat: ChatSearchChat) => {
    onClose();
    if (chat.match === "name") {
      void navigateToSession(chat.session_id);
      return;
    }
    const opening = navigateToSession(chat.session_id, {
      around: chat.hit.message_id,
      focusMessageId: chat.hit.message_id
    });
    // Find in a chat matches one run of text; carry the word that matched here.
    const [start, end] = chat.hit.ranges[0] ?? [0, 0];
    const word = chat.hit.snippet.slice(start, end) || trimmed;
    carryChatFind({ query: word, messageId: chat.hit.message_id }, opening);
  };

  return (
    <PaletteList
      label="Find in all chats"
      placeholder="Find in all chats…"
      query={query}
      onQueryChange={setQuery}
      inputRef={inputRef}
      listId="chat-search-listbox"
      items={response?.chats ?? []}
      itemKey={(chat) => chat.session_id}
      row={(chat) => {
        const line = chat.match === "message" ? chat.hit : chat.preview;
        return {
          lead: <MessageSquare size={ICON.SM} />,
          label: <Marked text={chatName({ name: chat.session_name })} ranges={chat.name_ranges} />,
          detail: line === null ? undefined : <Marked text={line.snippet} ranges={line.ranges} />,
          meta: formatRelativePast(line?.created_at ?? chat.last_activity)
        };
      }}
      onOpen={openChat}
      empty={<EmptyLine centered>{emptyText(ready, searched, trimmed)}</EmptyLine>}
      foot={
        response?.has_more === true && (
          <EmptyLine centered>More chats match. Add a word to narrow it.</EmptyLine>
        )
      }
    />
  );
}

function emptyText(ready: boolean, searched: Searched | undefined, query: string): string {
  if (!ready) return "Type two letters or more to find chats.";
  if (searched === undefined || searched.query !== query) return "Searching…";
  if (searched.kind === "failed") return "Search failed. Try again.";
  return "Nothing matches.";
}

function Marked({
  text,
  ranges
}: {
  readonly text: string;
  readonly ranges: ReadonlyArray<readonly [start: number, end: number]>;
}) {
  return snippetSegments(text, ranges).map((segment, at) =>
    segment.match ? (
      <mark key={at} className="search-match">
        {segment.text}
      </mark>
    ) : (
      segment.text
    )
  );
}
