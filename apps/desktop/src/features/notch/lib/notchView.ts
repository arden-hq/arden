import type { RecordTold } from "@/api/automationEvents";
import { markdownWords } from "@arden-hq/protocol/chat";
import type {
  MobileConversationItem,
  MobileAsk,
  MobileConversation,
  MobileHome,
  MobileSpaces
} from "@arden-hq/protocol/mobile";
import { noticeOfEvent, noticeTier, notifyOwner } from "@arden-hq/protocol/notifications";
import { isActiveRunStatus } from "@arden-hq/protocol/runs";
import { SESSION_RUN, spaceIdOf, type SessionListItem } from "@arden-hq/protocol/sessions";
import { isSystemRun } from "@arden-hq/protocol/views";

export interface NotchSnapshot {
  readonly home: MobileHome;
  readonly spaces: MobileSpaces;
  readonly conversations: ReadonlyMap<string, MobileConversation>;
  readonly running: ReadonlyMap<string, string>;
}

export function runningChatsOf(
  sessions: ReadonlyArray<Pick<SessionListItem, "session_id" | "space" | "run" | "presentation">>
): Map<string, string> {
  const running = new Map<string, string>();
  for (const session of sessions) {
    const space = spaceIdOf(session.space);
    if (space === null || running.has(space)) continue;
    if (
      !isSystemRun(session.presentation) &&
      session.run.kind !== SESSION_RUN.none &&
      isActiveRunStatus(session.run.status)
    )
      running.set(space, session.session_id);
  }
  return running;
}

export interface NotchPlace {
  readonly key: string;
  readonly name: string;
  readonly spaceKey: string | undefined;
  readonly sessionId: string | undefined;
  readonly working: boolean;
}

export interface NotchAsk {
  readonly key: string;
  readonly ask: MobileAsk;
  readonly place: NotchPlace;
}

export interface NotchView {
  readonly places: readonly NotchPlace[];
  readonly listed: readonly NotchPlace[];
  readonly working: readonly NotchPlace[];
  readonly asks: readonly NotchAsk[];
}

export const EMPTY_NOTCH_SNAPSHOT: NotchSnapshot = {
  home: { asks: [], cursor: 0 },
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
      sessionId:
        (space.state_line.tone === "working" ? running.get(space.id) : undefined) ??
        conversationOf(space.conversation),
      working: space.state_line.tone === "working"
    }))
  ];
  const asks = home.asks.map((ask) => {
    const askSpaceId = ask.space.kind === "space" ? ask.space.space_id : null;
    const onSpace = spaces.spaces.some((space) => space.id === askSpaceId);
    return {
      key: askKey(ask),
      ask,
      place: {
        key: onSpace && askSpaceId !== null ? spaceKey(askSpaceId) : chatKey(ask.session_id),
        name: ask.place,
        spaceKey: onSpace ? (askSpaceId ?? undefined) : undefined,
        sessionId: ask.session_id,
        working: false
      }
    };
  });
  return {
    places,
    listed: places,
    working: places.filter((place) => place.working),
    asks
  };
}

export function placeOfSession(
  { spaces, conversations }: Pick<NotchSnapshot, "spaces" | "conversations">,
  sessionId: string
): string {
  const filing = conversations.get(sessionId)?.space;
  const filedOn = filing?.kind === "space" ? filing.space_id : undefined;
  const space =
    spaces.spaces.find((candidate) => conversationOf(candidate.conversation) === sessionId) ??
    spaces.spaces.find((candidate) => candidate.id === filedOn);
  return space === undefined ? chatKey(sessionId) : spaceKey(space.id);
}

export function noticePlace(
  snapshot: Pick<NotchSnapshot, "spaces" | "conversations">,
  notice: { readonly place: string | undefined; readonly session?: string | undefined }
): string | undefined {
  return notice.session === undefined ? notice.place : placeOfSession(snapshot, notice.session);
}

const QUIET_CHATS_READ_AHEAD = 8;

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
      .flatMap((space) => running.get(space.id) ?? conversationOf(space.conversation) ?? [])
  ];
  const known = new Set([...active, ...extra]);
  const quiet = list
    ? spaces.spaces
        .filter((space) => space.state_line.tone === "quiet")
        .flatMap((space) => conversationOf(space.conversation) ?? [])
        .filter((id) => !known.has(id))
        .slice(0, QUIET_CHATS_READ_AHEAD)
    : [];
  return { ids: [...known, ...quiet], busy: active.length > 0 };
}

const NEEDS_YOU_NEWS: ReadonlySet<RecordTold["status"]> = new Set(["failed", "posted"]);

export function finishedOfEvent(
  event: RecordTold,
  { inFront }: { readonly inFront: boolean }
):
  | {
      readonly id: string;
      readonly sessionId: string;
      readonly failed: boolean;
      readonly opens: boolean;
    }
  | undefined {
  if (event.replay || event.chat.kind !== "chat") return undefined;
  const sessionId = event.chat.session_id;
  const record = noticeOfEvent(event);
  const tier = noticeTier(record);
  if (tier === undefined || (tier === "needs_you" && !NEEDS_YOU_NEWS.has(event.status)))
    return undefined;
  return {
    id: event.key,
    sessionId,
    failed: event.status === "failed",
    opens: notifyOwner({ record, level: "everything", inFront })
  };
}

export interface NotchSent {
  readonly sessionId: string;
  readonly clientId: string;
  readonly text: string;
}

export function chatNow(conversation: MobileConversation | undefined): {
  readonly doing: string | undefined;
  readonly running: boolean;
  readonly said: string;
} {
  const live = conversation?.live.kind === "running" ? conversation.live : undefined;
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

export function talkLines(
  conversation: MobileConversation | undefined,
  sent: readonly NotchSent[]
): NotchTalkLine[] {
  const items = conversation?.items ?? [];
  const listed = new Set(
    items.flatMap((item) =>
      item.kind === "user" && item.client.kind === "tracked" ? [item.client.client_id] : []
    )
  );
  const lines = items.flatMap((item): NotchTalkLine[] => {
    switch (item.kind) {
      case "user":
        return [{ key: sentKey(item.client) ?? item.id, kind: "me", text: item.text }];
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

const sentKey = (
  client: Extract<MobileConversationItem, { kind: "user" }>["client"]
): string | undefined => (client.kind === "tracked" ? `sent:${client.client_id}` : undefined);

const conversationOf = (
  conversation: MobileSpaces["spaces"][number]["conversation"]
): string | undefined => (conversation.kind === "opened" ? conversation.session_id : undefined);

export function unlisted(
  sent: readonly NotchSent[],
  conversations: NotchSnapshot["conversations"]
): readonly NotchSent[] {
  const kept = sent.filter(
    (message) =>
      !conversations
        .get(message.sessionId)
        ?.items.some(
          (item) =>
            item.kind === "user" &&
            item.client.kind === "tracked" &&
            item.client.client_id === message.clientId
        )
  );
  return kept.length === sent.length ? sent : kept;
}
