import {
  MOBILE_CONVERSATION_ITEM_KIND,
  MOBILE_STATE_LINE_TONE,
  MOBILE_ASK_KIND
} from "@/lib/protocolValues/mobile";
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
import { NOTICE_TIER } from "@/lib/protocolValues/notifications";
import { RECORD_TOLD_STATUS } from "@/lib/protocolValues/events";

export interface NotchSnapshot {
  readonly home: MobileHome;
  readonly spaces: MobileSpaces;
  readonly conversations: ReadonlyMap<string, MobileConversation>;
  readonly running: ReadonlyMap<string, string>;
}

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
  home: { asks: [], letter: null, next_at: null, cursor: 0 },
  spaces: { spaces: [], loose: [], cursor: 0 },
  conversations: new Map(),
  running: new Map()
};

const spaceKey = (id: string): string => `space:${id}`;
const chatKey = (sessionId: string): string => `chat:${sessionId}`;

const askKey = (ask: MobileAsk): string =>
  ask.kind === MOBILE_ASK_KIND.question
    ? `question:${ask.question_id}`
    : `approval:${ask.run_id}:${ask.tool_id}`;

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
        (space.state_line.tone === MOBILE_STATE_LINE_TONE.working
          ? running.get(space.id)
          : undefined) ??
        space.conversation_session_id ??
        undefined,
      working: space.state_line.tone === MOBILE_STATE_LINE_TONE.working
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
    listed: places,
    working: places.filter((place) => place.working),
    asks
  };
}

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
      .filter((space) => space.state_line.tone !== MOBILE_STATE_LINE_TONE.quiet)
      .flatMap((space) => running.get(space.id) ?? space.conversation_session_id ?? [])
  ];
  const known = new Set([...active, ...extra]);
  const quiet = list
    ? spaces.spaces
        .filter((space) => space.state_line.tone === MOBILE_STATE_LINE_TONE.quiet)
        .flatMap((space) => space.conversation_session_id ?? [])
        .filter((id) => !known.has(id))
        .slice(0, QUIET_CHATS_READ_AHEAD)
    : [];
  return { ids: [...known, ...quiet], busy: active.length > 0 };
}

const NEEDS_YOU_NEWS: ReadonlySet<RecordToldEvent["status"]> = new Set(["failed", "posted"]);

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
  if (tier === undefined || (tier === NOTICE_TIER.needsYou && !NEEDS_YOU_NEWS.has(event.status)))
    return undefined;
  return {
    id: event.key,
    sessionId,
    failed: event.status === RECORD_TOLD_STATUS.failed,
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
  const live = conversation?.live_row ?? undefined;
  const reply = conversation?.items.findLast(
    (item) => item.kind === MOBILE_CONVERSATION_ITEM_KIND.reply
  );
  return {
    doing: live === undefined || live.text === "" ? undefined : live.text,
    running: live !== undefined,
    said: reply?.kind === MOBILE_CONVERSATION_ITEM_KIND.reply ? markdownWords(reply.markdown) : ""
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
      item.kind === MOBILE_CONVERSATION_ITEM_KIND.user && item.client_id !== null
        ? [item.client_id]
        : []
    )
  );
  const lines = items.flatMap((item): NotchTalkLine[] => {
    switch (item.kind) {
      case MOBILE_CONVERSATION_ITEM_KIND.user:
        return [{ key: sentKey(item.client_id) ?? item.id, kind: "me", text: item.text }];
      case MOBILE_CONVERSATION_ITEM_KIND.reply:
        return [{ key: item.id, kind: "arden", text: markdownWords(item.markdown) }];
      case MOBILE_CONVERSATION_ITEM_KIND.handoff:
        return [{ key: item.id, kind: "note", text: markdownWords(item.markdown) }];
      case MOBILE_CONVERSATION_ITEM_KIND.sender:
        return [{ key: item.id, kind: "note", text: markdownWords(item.preview) }];
      case MOBILE_CONVERSATION_ITEM_KIND.sent:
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
            item.kind === MOBILE_CONVERSATION_ITEM_KIND.user && item.client_id === message.clientId
        )
  );
  return kept.length === sent.length ? sent : kept;
}
