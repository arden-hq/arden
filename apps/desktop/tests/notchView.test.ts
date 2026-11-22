// Run: bun test tests/notchView.test.ts (from apps/desktop). What the notch shows, and when it opens.
import { expect, test } from "bun:test";
import type { RecordToldEvent } from "@arden-hq/protocol";
import type {
  MobileAsk,
  MobileConversation,
  MobileHome,
  MobileSpaces
} from "@arden-hq/protocol/mobile";
import {
  NOTCH_PANEL_START,
  notchPanelReducer,
  type NotchPanelEvent,
  type NotchPanelState
} from "@/features/notch/lib/notchPanel";
import {
  chatNow,
  finishedOfEvent,
  noticePlace,
  runningChatsOf,
  notchSessions,
  notchView,
  placeOfSession,
  talkLines,
  unlisted
} from "@/features/notch/lib/notchView";

const { notchPlacement, notchWindowStep } = await import("../electron/notch-window.cjs");

type Space = MobileSpaces["spaces"][number];
type LooseChat = MobileSpaces["loose"][number];

const space = (
  id: string,
  tone: Space["state_line"]["tone"],
  text = "",
  conversation: string | null = `${id}-home`
): Space => ({
  id,
  name: `Space ${id}`,
  conversation_session_id: conversation,
  state_line: { tone, text, more: 0 }
});

const loose = (id: string, working: boolean): LooseChat => ({
  session_id: id,
  title: `Chat ${id}`,
  has_unread: false,
  run_status: null,
  working,
  updated_at: "2026-11-19T10:00:00.000Z"
});

const question = (sessionId: string, spaceId: string | null, prompt: string): MobileAsk => ({
  kind: "question",
  question_id: `q-${sessionId}`,
  run_id: `r-${sessionId}`,
  session_id: sessionId,
  space_id: spaceId,
  place: `Place ${sessionId}`,
  asked_at: "2026-11-19T10:00:00.000Z",
  prompt,
  detail: null,
  multiple: false,
  options: []
});

const home = (asks: MobileAsk[] = []): MobileHome => ({
  asks,
  letter: null,
  next_at: null,
  cursor: 7
});

const spaces = (list: Space[], chats: LooseChat[] = []): MobileSpaces => ({
  spaces: list,
  loose: chats,
  cursor: 7
});

const NOW = Date.parse("2026-11-19T12:00:00.000Z");
const ago = (minutes: number): string => new Date(NOW - minutes * 60_000).toISOString();

const conversation = (
  sessionId: string,
  items: MobileConversation["items"],
  live: MobileConversation["live_row"] = null
): MobileConversation => ({
  session_id: sessionId,
  title: `Title ${sessionId}`,
  space_id: null,
  items,
  live_row: live,
  chats: [],
  before: null,
  latest_event_seq: 1
});

const said = (id: string, text: string, clientId: string | null = null) =>
  ({
    kind: "user",
    id,
    client_id: clientId,
    text,
    photos: 0,
    files: [],
    reply_to: null,
    sent_from: null
  }) as const;

const replied = (id: string, markdown: string) => ({ kind: "reply", id, markdown }) as const;

const approval = (sessionId: string, spaceId: string | null): MobileAsk => ({
  kind: "approval",
  run_id: `r-${sessionId}`,
  tool_id: `t-${sessionId}`,
  session_id: sessionId,
  space_id: spaceId,
  place: `Place ${sessionId}`,
  asked_at: "2026-11-19T10:00:00.000Z",
  title: "Send the reply?",
  change: { kind: "summary", text: "Hi." }
});

const view = (input: { asks?: MobileAsk[]; spaces?: Space[]; loose?: LooseChat[] } = {}) =>
  notchView({ home: home(input.asks), spaces: spaces(input.spaces ?? [], input.loose) });

const keys = (places: ReadonlyArray<{ readonly key: string }>) => places.map((place) => place.key);

test("places: every Space in the engine's order; Main's chats are Main's row, not places of their own", () => {
  const shown = view({
    spaces: [space("a", "quiet"), space("b", "working"), space("c", "quiet", "", null)],
    loose: [loose("x", true), loose("y", false)]
  });
  expect(shown.places).toEqual([
    { key: "space:a", name: "Space a", spaceKey: "a", sessionId: "a-home", working: false },
    { key: "space:b", name: "Space b", spaceKey: "b", sessionId: "b-home", working: true },
    { key: "space:c", name: "Space c", spaceKey: "c", sessionId: undefined, working: false }
  ]);
  expect(keys(shown.listed)).toEqual(["space:a", "space:b", "space:c"]);
  expect(keys(shown.working)).toEqual(["space:b"]);
  expect(shown.asks).toEqual([]);
});

test("a working Space opens on the chat that runs in it, not on its own conversation", () => {
  const chats: Parameters<typeof runningChatsOf>[0] = [
    { session_id: "quiet", space_id: "b", run_status: "completed", presentation: null },
    { session_id: "system", space_id: "b", run_status: "running", presentation: { kind: "execution", label: "System" } },
    { session_id: "side", space_id: "b", run_status: "running", presentation: null },
    { session_id: "older", space_id: "b", run_status: "running", presentation: null },
    { session_id: "loose", space_id: null, run_status: "running", presentation: null }
  ];
  const running = runningChatsOf(chats);
  expect([...running]).toEqual([["b", "side"]]);
  const shown = notchView({
    home: home(),
    spaces: spaces([space("a", "quiet"), space("b", "working")]),
    running: new Map([...running, ["a", "ignored"]])
  });
  // The quiet Space keeps its own conversation; the working one opens where the work is.
  expect(shown.places.map((place) => place.sessionId)).toEqual(["a-home", "side"]);
  expect(notchSessions({ home: home(), spaces: spaces([space("b", "working")]), running }, { extra: [], list: false }).ids).toEqual(["side"]);
});

test("a Space that asks does not count as working", () => {
  const shown = view({
    asks: [question("a-home", "a", "Which flight?")],
    spaces: [space("a", "asks", "Which flight?"), space("b", "working")]
  });
  expect(keys(shown.working)).toEqual(["space:b"]);
});

test("an ask stands on its Space under the engine's name for it, or on its own chat", () => {
  const shown = view({
    asks: [question("other", "a", "Which flight?"), approval("x", null), question("gone", "zz", "?")],
    spaces: [space("a", "asks", "Which flight?")],
    loose: [loose("x", true)]
  });
  expect(shown.asks.map((item) => [item.key, item.place])).toEqual([
    [
      "question:q-other",
      { key: "space:a", name: "Place other", spaceKey: "a", sessionId: "other", working: false }
    ],
    [
      "approval:r-x:t-x",
      { key: "chat:x", name: "Place x", spaceKey: undefined, sessionId: "x", working: false }
    ],
    // A Space the engine does not list is not drawn with a mark it does not have.
    [
      "question:q-gone",
      { key: "chat:gone", name: "Place gone", spaceKey: undefined, sessionId: "gone", working: false }
    ]
  ]);
});

test("a finished chat belongs to its Space when it is filed on one, else to itself", () => {
  const snapshot = {
    spaces: spaces([space("a", "quiet"), space("b", "quiet")]),
    conversations: new Map([["side", { ...conversation("side", []), space_id: "b" }]])
  };
  expect(placeOfSession(snapshot, "a-home")).toBe("space:a");
  expect(placeOfSession(snapshot, "side")).toBe("space:b");
  expect(placeOfSession(snapshot, "loose")).toBe("chat:loose");
});

test("the notch reads every waiting or working chat and the one it shows; the quiet ones only while the list is open", () => {
  const snapshot = {
    home: home([question("asker", null, "?")]),
    spaces: spaces(
      [space("w", "working"), space("n", "working", "", null), ...Array.from({ length: 10 }, (_, i) => space(`q${i}`, "quiet"))],
      [loose("x", true), loose("y", false)]
    )
  };
  expect(notchSessions(snapshot, { extra: ["shown"], list: false })).toEqual({
    ids: ["asker", "w-home", "shown"],
    busy: true
  });
  const listed = notchSessions(snapshot, { extra: [], list: true });
  expect(listed.ids).toEqual(["asker", "w-home", ...Array.from({ length: 8 }, (_, i) => `q${i}-home`)]);
  expect(notchSessions({ home: home(), spaces: spaces([space("q", "quiet")]) }, { extra: [], list: false })).toEqual({
    ids: [],
    busy: false
  });
});

test("the setting decides whether the notch window exists", () => {
  expect(notchWindowStep({ shown: false, exists: false })).toBe("keep");
  expect(notchWindowStep({ shown: false, exists: true })).toBe("destroy");
  expect(notchWindowStep({ shown: true, exists: false })).toBe("create");
  expect(notchWindowStep({ shown: true, exists: true })).toBe("keep");
});

test("the short card: what Arden is doing, whether it can be stopped here, and its last line as plain words", () => {
  expect(chatNow(undefined)).toEqual({ doing: undefined, running: false, said: "" });
  expect(
    chatNow(
      conversation("a", [said("u1", "find flights"), replied("r1", "**Three** options so far."), said("u2", "direct")], {
        text: "Reading TAP baggage rules",
        started_at: ago(4)
      })
    )
  ).toEqual({ doing: "Reading TAP baggage rules", running: true, said: "Three options so far." });
  // A turn that runs with nothing to say yet: no line and no bar, but it can be stopped.
  expect(chatNow(conversation("a", [], { text: "", started_at: ago(1) }))).toEqual({
    doing: undefined,
    running: true,
    said: ""
  });
});

test("the chat: every message in order, and a sent message keeps its key when the engine lists it", () => {
  const sent = [{ sessionId: "a", clientId: "c1", text: "and under €200" }];
  const before = conversation("a", [said("u1", "find flights"), replied("r1", "Which **days**?")]);
  expect(talkLines(before, sent)).toEqual([
    { key: "u1", kind: "me", text: "find flights" },
    { key: "r1", kind: "arden", text: "Which days?" },
    { key: "sent:c1", kind: "me", text: "and under €200" }
  ]);
  const after = conversation("a", [...before.items, said("u2", "and under €200", "c1")]);
  // Listed and still held as sent: one bubble, the same key.
  expect(talkLines(after, sent).map((line) => line.key)).toEqual(["u1", "r1", "sent:c1"]);
  expect(talkLines(after, []).map((line) => line.key)).toEqual(["u1", "r1", "sent:c1"]);
  expect(talkLines(undefined, sent)).toEqual([{ key: "sent:c1", kind: "me", text: "and under €200" }]);
});

test("the chat shows what arrived from elsewhere as notes and leaves out the lines for chats Arden sent to", () => {
  const lines = talkLines(
    conversation("a", [
      { kind: "handoff", id: "h1", from_session_id: null, from_title: null, markdown: "From *Taxes*.", at: ago(3) },
      { kind: "sender", id: "s1", sender: "agent", name: "Scout", preview: "Found **3**.", body: "Found 3 files.", failed: false, session_id: null, at: ago(2) },
      { kind: "sent", id: "t1", session_id: "b", title: "Job search" }
    ]),
    []
  );
  expect(lines).toEqual([
    { key: "h1", kind: "note", text: "From Taxes." },
    { key: "s1", kind: "note", text: "Found 3." }
  ]);
});

test("a sent message is dropped from the held ones once the engine lists it", () => {
  const sent = [
    { sessionId: "a", clientId: "c1", text: "one" },
    { sessionId: "a", clientId: "c2", text: "two" }
  ];
  const conversations = new Map([["a", conversation("a", [said("u1", "one", "c1")])]]);
  expect(unlisted(sent, conversations)).toEqual([{ sessionId: "a", clientId: "c2", text: "two" }]);
  // Nothing listed: the same list, so nothing redraws.
  expect(unlisted(sent, new Map())).toBe(sent);
});

const told = (fields: Partial<RecordToldEvent>): RecordToldEvent => ({
  type: "record_told",
  key: "ending:r1",
  record: "ending",
  status: "finished",
  shown: true,
  unread: true,
  title: "Taxes",
  text: "Sorted.",
  chat_session_id: "t",
  ...fields
});

test("finished and failed mean what they mean for the app's notifications", () => {
  const at = { inFront: false };
  expect(finishedOfEvent(told({}), at)).toEqual({ id: "ending:r1", sessionId: "t", failed: false, opens: true });
  expect(finishedOfEvent(told({ status: "failed" }), at)).toEqual({
    id: "ending:r1",
    sessionId: "t",
    failed: true,
    opens: true
  });
  // Another Arden window has the keyboard, or the news is already read: no signal.
  expect(finishedOfEvent(told({}), { inFront: true })?.opens).toBe(false);
  expect(finishedOfEvent(told({ unread: false }), at)?.opens).toBe(false);
  // Not a run that ended in a chat.
  expect(finishedOfEvent(told({ status: "waiting" }), at)).toBeUndefined();
  expect(finishedOfEvent(told({ chat_session_id: null }), at)).toBeUndefined();
  expect(finishedOfEvent(told({ replay: true }), at)).toBeUndefined();
});

test("a post shows in the notch as news that opens its chat", () => {
  const at = { inFront: false };
  const post = told({ key: "post:p1", record: "entity", status: "posted", title: "Work" });
  expect(finishedOfEvent(post, at)).toEqual({ id: "post:p1", sessionId: "t", failed: false, opens: true });
  expect(finishedOfEvent(told({ record: "entity", status: "paused" }), at)).toBeUndefined();
});

const run = (events: NotchPanelEvent[], from: NotchPanelState = NOTCH_PANEL_START) =>
  events.reduce(notchPanelReducer, from);
const over: NotchPanelEvent = { type: "pointer", over: true, empty: false };
const away: NotchPanelEvent = { type: "pointer", over: false };
const open = (...working: string[]): NotchPanelEvent => ({ type: "open", working });

test("the pointer opens the notch by resting on it or by a press, not by crossing it", () => {
  const crossed = run([over]);
  expect(crossed.panel).toEqual({ kind: "closed" });
  expect(crossed.resting).toBe(true);
  expect(run([over, away]).resting).toBe(false);
  expect(run([over, away, { type: "lingered" }]).panel).toEqual({ kind: "closed" });
  expect(run([over, open()]).panel).toEqual({ kind: "list" });
});

test("with nothing to list the pointer finds nothing", () => {
  const state = run([{ type: "pointer", over: true, empty: true }]);
  expect(state.over).toBe(false);
  expect(state.resting).toBe(false);
});

test("nothing runs: the list. Something works: its short card, the one looked at last", () => {
  expect(run([over, open()]).panel).toEqual({ kind: "list" });
  expect(run([over, open("space:a", "space:b")]).panel).toEqual({ kind: "card", place: "space:a", chat: false });
  const switched = run([over, open("space:a", "space:b"), { type: "focus", place: "space:b" }]);
  expect(switched.panel).toEqual({ kind: "card", place: "space:b", chat: false });
  // Closed and opened again: the tab picked last.
  const again = run([away, { type: "lingered" }, over, open("space:a", "space:b")], switched);
  expect(again.panel).toEqual({ kind: "card", place: "space:b", chat: false });
  // That place no longer works: the first one that does.
  expect(run([away, { type: "lingered" }, over, open("space:a")], switched).panel).toEqual({
    kind: "card",
    place: "space:a",
    chat: false
  });
});

test("the tile shows the whole chat; a list row opens it in one press; back returns to the list", () => {
  const card = run([over, open("space:a")]);
  expect(run([{ type: "show-chat" }], card).panel).toEqual({ kind: "card", place: "space:a", chat: true });
  const row = run([over, open(), { type: "open-place", place: "space:b" }]);
  expect(row.panel).toEqual({ kind: "card", place: "space:b", chat: true });
  expect(run([{ type: "back" }], row).panel).toEqual({ kind: "list" });
  expect(run([{ type: "show-chat" }], run([over, open()])).panel).toEqual({ kind: "list" });
});

test("it closes a moment after the pointer leaves, but not while the field has the keys", () => {
  const card = run([over, open("space:a")]);
  expect(run([away, { type: "lingered" }], card).panel).toEqual({ kind: "closed" });
  // The pointer came back within the margin before the moment was over.
  expect(run([away, over, { type: "lingered" }], card).panel).toEqual(card.panel);
  const typing = run([{ type: "typing", on: true }, away, { type: "lingered" }], card);
  expect(typing.panel).toEqual(card.panel);
  expect(run([{ type: "typing", on: false }], typing).panel).toEqual({ kind: "closed" });
  expect(run([over, { type: "typing", on: false }], typing).panel).toEqual(card.panel);
});

test("a notch that closes under a pointer that has not moved does not open again", () => {
  const closed = run([over, open("space:a"), { type: "close" }]);
  expect(closed.panel).toEqual({ kind: "closed" });
  expect(closed.over).toBe(true);
  expect(closed.resting).toBe(false);
  // The pointer leaves and comes back: it rests again.
  expect(run([away, over], closed).resting).toBe(true);
});

test("a new ask opens its card; it stays until the ask is gone, then the next one takes its place", () => {
  const asked = run([{ type: "asks", keys: ["a", "b"] }]);
  expect(asked.panel).toEqual({ kind: "ask", key: "a", met: false });
  // A card nobody touched stays, wherever the pointer is.
  expect(run([{ type: "lingered" }], asked).panel).toEqual({ kind: "ask", key: "a", met: false });
  expect(run([{ type: "asks", keys: ["b"] }], asked).panel).toEqual({ kind: "ask", key: "b", met: false });
  expect(run([{ type: "asks", keys: [] }], asked).panel).toEqual({ kind: "closed" });
});

test("the pointer puts an ask away by coming onto its card and leaving; it does not open by itself again", () => {
  const met = run([{ type: "asks", keys: ["a"] }, over]);
  expect(met.panel).toEqual({ kind: "ask", key: "a", met: true });
  const put = run([away, { type: "lingered" }], met);
  expect(put.panel).toEqual({ kind: "closed" });
  expect(put.waiting).toEqual(["a"]);
  expect(run([{ type: "asks", keys: ["a"] }], put).panel).toEqual({ kind: "closed" });
  // Opened by the owner, it is a card like any other: it closes when the pointer leaves.
  const reopened = run([over, open()], put);
  expect(reopened.panel).toEqual({ kind: "ask", key: "a", met: true });
  expect(run([away, { type: "lingered" }], reopened).panel).toEqual({ kind: "closed" });
});

test("an ask put away with Escape does not open by itself again; opening the notch shows it", () => {
  const away = run([{ type: "asks", keys: ["a"] }, { type: "close" }]);
  expect(away.panel).toEqual({ kind: "closed" });
  expect(run([{ type: "asks", keys: ["a"] }], away).panel).toEqual({ kind: "closed" });
  expect(run([over, open("space:w")], away).panel).toEqual({ kind: "ask", key: "a", met: true });
  // A later ask does open.
  expect(run([{ type: "asks", keys: ["a", "b"] }], away).panel).toEqual({
    kind: "ask",
    key: "b",
    met: false
  });
});

test("an ask waits while the owner types, then opens", () => {
  const typing = run([over, open("space:a"), { type: "typing", on: true }, { type: "asks", keys: ["a"] }]);
  expect(typing.panel).toEqual({ kind: "card", place: "space:a", chat: false });
  expect(typing.waiting).toEqual(["a"]);
  const stopped = run([{ type: "typing", on: false }, { type: "asks", keys: ["a"] }], typing);
  // The pointer is on the notch, so this card closes when it leaves.
  expect(stopped.panel).toEqual({ kind: "ask", key: "a", met: true });
});

test("an answer given here closes the card at once; a sent approval leaves the check", () => {
  const asked = run([{ type: "asks", keys: ["a"] }]);
  const peek = { id: "a", place: "space:b", failed: false };
  const sent = run([{ type: "settled", key: "a", peek }], asked);
  expect(sent.panel).toEqual({ kind: "closed" });
  expect(sent.peek).toEqual(peek);
  expect(sent.waiting).toEqual([]);
  // The engine still lists it for a moment: it does not open again.
  expect(run([{ type: "asks", keys: ["a"] }], sent).panel).toEqual({ kind: "closed" });
  expect(run([{ type: "settled", key: "a", peek: undefined }], asked).peek).toBeUndefined();
});

test("ended work opens its place's short card for a moment, like a notification, with the signal", () => {
  const peek = { id: "k", place: "space:a", failed: false };
  const done = run([{ type: "finished", peek, opens: true }]);
  expect(done.panel).toEqual({ kind: "card", place: "space:a", chat: false, notice: true });
  expect(done.peek).toEqual(peek);
  // The pointer is not on it: it does not wait for the pointer to leave, it closes on its own.
  expect(run([{ type: "lingered" }], done).panel).toEqual(done.panel);
  expect(run([{ type: "notice-elapsed" }], done).panel).toEqual({ kind: "closed" });
  // The pointer came on it: a card like any other, which closes when the pointer leaves.
  const met = run([over], done);
  expect(met.panel).toEqual({ kind: "card", place: "space:a", chat: false });
  expect(run([{ type: "notice-elapsed" }], met).panel).toEqual(met.panel);
  expect(run([away, { type: "lingered" }], met).panel).toEqual({ kind: "closed" });
  // While the owner types elsewhere it stays a signal.
  const typing = { ...NOTCH_PANEL_START, typing: true };
  expect(run([{ type: "finished", peek, opens: true }], typing).panel).toEqual({ kind: "closed" });
  const signal = run([{ type: "finished", peek, opens: true }, { type: "close" }]);
  expect(run([{ type: "peek-elapsed", id: "other" }], signal).peek).toEqual(peek);
  expect(run([{ type: "peek-elapsed", id: "k" }], signal).peek).toBeUndefined();
  // Opening the notch puts the signal away.
  expect(run([over, open("space:a")], signal).peek).toBeUndefined();
  // Not for news the engine would not tell, and not over an open card.
  expect(run([{ type: "finished", peek, opens: false }]).peek).toBeUndefined();
  expect(run([over, open("space:a"), { type: "finished", peek, opens: true }]).peek).toBeUndefined();
});

test("the window sits at the top centre of the display and reads the menu bar's height", () => {
  expect(
    notchPlacement({
      bounds: { x: 0, y: 0, width: 1512, height: 982 },
      workArea: { x: 0, y: 38, width: 1512, height: 944 }
    })
  ).toEqual({
    bounds: { x: 456, y: 0, width: 600, height: 440 },
    geometry: { notchWidth: 185, notchHeight: 38 }
  });
  expect(
    notchPlacement({
      bounds: { x: 1512, y: 0, width: 1920, height: 1080 },
      workArea: { x: 1512, y: 0, width: 1920, height: 1080 }
    }).geometry
  ).toEqual({ notchWidth: 185, notchHeight: 33 });
});

test("a post's notice card shows the post's chat, not the chat that runs in its Space", () => {
  const notice = run([
    {
      type: "finished",
      opens: true,
      peek: { id: "post:p1", place: "space:a", session: "a-home", failed: false }
    }
  ]);
  expect(notice.panel).toEqual({ kind: "card", place: "space:a", chat: false, notice: true, session: "a-home" });
  const met = run([{ type: "pointer", over: true, empty: false }], notice);
  expect(met.panel).toEqual({ kind: "card", place: "space:a", chat: false, session: "a-home" });
});

test("a post's notice finds its Space once the snapshot lists the Space's new chat", () => {
  const notice = { place: "chat:fresh", session: "fresh" };
  const before = { spaces: spaces([space("a", "quiet")]), conversations: new Map() };
  expect(noticePlace(before, notice)).toBe("chat:fresh");
  const after = {
    spaces: spaces([{ ...space("a", "quiet"), conversation_session_id: "fresh" }]),
    conversations: new Map()
  };
  expect(noticePlace(after, notice)).toBe("space:a");
});
