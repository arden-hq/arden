import type { RecordToldEvent } from "@arden-hq/protocol";
import { markdownWords } from "@arden-hq/protocol/chat";
import type {
  MobileAsk,
  MobileConversation,
  MobileHome,
  MobileSpaces
} from "@arden-hq/protocol/mobile";
import { noticeOfEvent, noticeTier, notifyOwner } from "@arden-hq/protocol/notifications";
import { isActiveRunStatus } from "@arden-hq/protocol/runs";
import type { SessionListItem } from "@arden-hq/protocol/sessions";
import { isSystemRun } from "@arden-hq/protocol/views";

/** What the engine's phone views say now. */
export interface NotchSnapshot {
  readonly home: MobileHome;
  readonly spaces: MobileSpaces;
  /** The conversations the notch has read, by chat. */
  readonly conversations: ReadonlyMap<string, MobileConversation>;
  /**
   * The chat that runs in each working Space, by Space id. The engine calls a Space working
   * when any chat in it runs, which is often not the Space's own conversation; the notch
   * shows the one that runs, so its card says what Arden is doing.
   */
  readonly running: ReadonlyMap<string, string>;
}

/** The chat that runs in each Space, by Space id: the most recent one, as the engine lists them. */
export function runningChatsOf(
  sessions: ReadonlyArray<
    Pick<SessionListItem, "session_id" | "space_id" | "run_status" | "presentation">
  >
): Map<string, string> {
  const running = new Map<string, string>();
  for (const session of sessions) {
    const space = session.space_id;
    if (space == null || running.has(space)) continue;
    if (!isSystemRun(session) && isActiveRunStatus(session.run_status))
      running.set(space, session.session_id);
  }
  return running;
}

/** A Space, or a chat on no Space: what a tile, a tab and a list row stand for. */
export interface NotchPlace {
  /** `space:<id>` or `chat:<session id>`. */
  readonly key: string;
  readonly name: string;
  /** The Space whose mark it wears; undefined for a chat on no Space. */
  readonly spaceKey: string | undefined;
  /** The chat it opens; undefined for a Space that has no conversation yet. */
  readonly sessionId: string | undefined;
  readonly working: boolean;
}

export interface NotchAsk {
  readonly key: string;
  readonly ask: MobileAsk;
  /** Where it was asked, under the name the engine gives it. */
  readonly place: NotchPlace;
}

export interface NotchView {
  /** Every Space, then every chat on no Space, in the engine's order. */
  readonly places: readonly NotchPlace[];
  /** The rows of the list: every Space. A chat on no Space is not listed (owner, 2026-11-20). */
  readonly listed: readonly NotchPlace[];
  /** The places that work now. */
  readonly working: readonly NotchPlace[];
  /** Every ask, in the order the engine lists them. */
  readonly asks: readonly NotchAsk[];
}

export const EMPTY_NOTCH_SNAPSHOT: NotchSnapshot = {
  home: { asks: [], letter: null, next_at: null, cursor: 0 },
  spaces: { spaces: [], loose: [], cursor: 0 },
  conversations: new Map(),
  running: new Map()
};

const spaceKey = (id: string): string => `space:${id}`;
const chatKey = (sessionId: string): string => `chat:${sessionId}`;

const askKey = (ask: MobileAsk): string =>
  ask.kind === "question" ? `question:${ask.question_id}` : `approval:${ask.run_id}:${ask.tool_id}`;

export function notchView({
  home,
  spaces,
  running = new Map()
}: Pick<NotchSnapshot, "home" | "spaces"> & Partial<Pick<NotchSnapshot, "running">>): NotchView {
  const places: NotchPlace[] = [
    ...spaces.spaces.map((space) => ({
      key: spaceKey(space.id),
      name: space.name,
      spaceKey: space.id,
      // A working Space opens on the chat that runs in it.
      sessionId:
        (space.state_line.tone === "working" ? running.get(space.id) : undefined) ??
        space.conversation_session_id ??
        undefined,
      working: space.state_line.tone === "working"
    })),
    ...spaces.loose.map((chat) => ({
      key: chatKey(chat.session_id),
      name: chat.title,
      spaceKey: undefined,
      sessionId: chat.session_id,
      working: chat.working
    }))
  ];
  const asks = home.asks.map((ask) => {
    const onSpace = spaces.spaces.some((space) => space.id === ask.space_id);
    return {
      key: askKey(ask),
      ask,
      place: {
        key: onSpace && ask.space_id !== null ? spaceKey(ask.space_id) : chatKey(ask.session_id),
        name: ask.place,
        spaceKey: onSpace ? (ask.space_id ?? undefined) : undefined,
        sessionId: ask.session_id,
        working: false
      }
    };
  });
  return {
    places,
    listed: places.slice(0, spaces.spaces.length),
    working: places.filter((place) => place.working),
    asks
  };
}

/** The place a chat belongs to: its Space when it is filed on one, else the chat itself. */
export function placeOfSession(
  { spaces, conversations }: Pick<NotchSnapshot, "spaces" | "conversations">,
  sessionId: string
): string {
  const filedOn = conversations.get(sessionId)?.space_id;
  const space =
    spaces.spaces.find((candidate) => candidate.conversation_session_id === sessionId) ??
    spaces.spaces.find((candidate) => candidate.id === filedOn);
  return space === undefined ? chatKey(sessionId) : spaceKey(space.id);
}

/** How many quiet chats are read ahead while the list is open, so a row opens onto a ready chat. */
const QUIET_READ = 8;

/**
 * The chats whose conversation the notch reads: every one that waits or works, `extra`,
 * and, while the list is open, the first few quiet ones. `busy` says something waits or
 * works, so the views are read often.
 */
export function notchSessions(
  {
    home,
    spaces,
    running = new Map()
  }: Pick<NotchSnapshot, "home" | "spaces"> & Partial<Pick<NotchSnapshot, "running">>,
  { extra, list }: { readonly extra: readonly string[]; readonly list: boolean }
): { readonly ids: string[]; readonly busy: boolean } {
  const active = [
    ...home.asks.map((ask) => ask.session_id),
    ...spaces.spaces
      .filter((space) => space.state_line.tone !== "quiet")
      .flatMap((space) => running.get(space.id) ?? space.conversation_session_id ?? []),
    ...spaces.loose.filter((chat) => chat.working).map((chat) => chat.session_id)
  ];
  const known = new Set([...active, ...extra]);
  const quiet = list
    ? spaces.spaces
        .filter((space) => space.state_line.tone === "quiet")
        .flatMap((space) => space.conversation_session_id ?? [])
        .filter((id) => !known.has(id))
        .slice(0, QUIET_READ)
    : [];
  return { ids: [...known, ...quiet], busy: active.length > 0 };
}

/**
 * A `record_told` event as the notch's news: undefined when it is not a run that
 * finished or failed in a chat. `opens` is the engine's rule for the app's own
 * notifications (`notifyOwner`), so the notch and a notification agree.
 */
export function finishedOfEvent(
  event: RecordToldEvent,
  { inFront }: { readonly inFront: boolean }
):
  | {
      readonly id: string;
      readonly sessionId: string;
      readonly failed: boolean;
      readonly opens: boolean;
    }
  | undefined {
  const sessionId = event.chat_session_id;
  if (event.replay === true || sessionId == null) return undefined;
  const record = noticeOfEvent(event);
  const tier = noticeTier(record);
  if (tier === undefined || (tier === "needs_you" && event.status !== "failed")) return undefined;
  return {
    id: event.key,
    sessionId,
    failed: event.status === "failed",
    opens: notifyOwner({ record, level: "everything", inFront })
  };
}

/** A message the owner sent from the notch, shown at once and until the engine lists it. */
export interface NotchSent {
  readonly sessionId: string;
  readonly clientId: string;
  readonly text: string;
}

/** The short card's words for a chat: what Arden is doing now, and the last thing it said. */
export function chatNow(conversation: MobileConversation | undefined): {
  /** The running turn's live line; undefined when nothing runs in this chat. */
  readonly doing: string | undefined;
  /** A turn runs in this chat, so it can be stopped here. */
  readonly running: boolean;
  readonly said: string;
} {
  const live = conversation?.live_row ?? undefined;
  const reply = conversation?.items.findLast((item) => item.kind === "reply");
  return {
    doing: live === undefined || live.text === "" ? undefined : live.text,
    running: live !== undefined,
    said: reply?.kind === "reply" ? markdownWords(reply.markdown) : ""
  };
}

export interface NotchTalkLine {
  readonly key: string;
  readonly kind: "me" | "arden" | "note";
  readonly text: string;
}

/**
 * A conversation as the notch's lines, oldest first. The owner's message keeps one key from
 * the moment it is sent to the moment the engine lists it, so its bubble is never redrawn.
 * A line for a chat Arden sent to (`sent`) is left out: it says nothing that is not in the reply.
 */
export function talkLines(
  conversation: MobileConversation | undefined,
  sent: readonly NotchSent[]
): NotchTalkLine[] {
  const items = conversation?.items ?? [];
  const listed = new Set(
    items.flatMap((item) =>
      item.kind === "user" && item.client_id !== null ? [item.client_id] : []
    )
  );
  const lines = items.flatMap((item): NotchTalkLine[] => {
    switch (item.kind) {
      case "user":
        return [{ key: sentKey(item.client_id) ?? item.id, kind: "me", text: item.text }];
      case "reply":
        return [{ key: item.id, kind: "arden", text: markdownWords(item.markdown) }];
      case "handoff":
        return [{ key: item.id, kind: "note", text: markdownWords(item.markdown) }];
      case "sender":
        return [{ key: item.id, kind: "note", text: markdownWords(item.preview) }];
      case "sent":
        return [];
    }
  });
  return [
    ...lines,
    ...sent
      .filter((message) => !listed.has(message.clientId))
      .map((message) => ({
        key: `sent:${message.clientId}`,
        kind: "me" as const,
        text: message.text
      }))
  ];
}

const sentKey = (clientId: string | null): string | undefined =>
  clientId === null ? undefined : `sent:${clientId}`;

/** The sent messages the engine does not list yet. */
export function unlisted(
  sent: readonly NotchSent[],
  conversations: NotchSnapshot["conversations"]
): readonly NotchSent[] {
  const kept = sent.filter(
    (message) =>
      !conversations
        .get(message.sessionId)
        ?.items.some((item) => item.kind === "user" && item.client_id === message.clientId)
  );
  return kept.length === sent.length ? sent : kept;
}
