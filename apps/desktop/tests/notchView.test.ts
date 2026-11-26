import { expect, test } from "bun:test";
import type { RuntimeRunStatus, SessionPresentation } from "@arden-hq/protocol";
import type { SessionListItem, SessionSpace } from "@arden-hq/protocol/sessions";
import type {
  MobileAsk,
  MobileConversation,
  MobileConversationItem,
  MobileFiling,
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
  runningChatsOf,
  notchSessions,
  notchView,
  talkLines
} from "@/features/notch/lib/notchView";

type Space = MobileSpaces["spaces"][number];
type LooseChat = MobileSpaces["loose"][number];
type ToldFrame = Parameters<typeof finishedOfEvent>[0];
type SessionRun = SessionListItem["run"];

const space = (
  id: string,
  tone: Space["state_line"]["tone"],
  text = "",
  conversation: string | null = `${id}-home`
): Space => ({
  id,
  name: `Space ${id}`,
  conversation:
    conversation === null ? { kind: "unopened" } : { kind: "opened", session_id: conversation },
  state_line: { tone, text, more: 0 }
});

const loose = (id: string, working: boolean): LooseChat => ({
  session_id: id,
  title: `Chat ${id}`,
  has_unread: false,
  run: { kind: "unrun" },
  working,
  updated_at: "2026-11-19T10:00:00.000Z"
});

const filing = (spaceId: string | null): MobileFiling =>
  spaceId === null ? { kind: "loose" } : { kind: "space", space_id: spaceId };

const question = (sessionId: string, spaceId: string | null, prompt: string): MobileAsk => ({
  kind: "question",
  question_id: `q-${sessionId}`,
  run_id: `r-${sessionId}`,
  session_id: sessionId,
  space: filing(spaceId),
  place: `Place ${sessionId}`,
  asked_at: "2026-11-19T10:00:00.000Z",
  prompt,
  detail: { kind: "plain" },
  multiple: false,
  options: []
});

const home = (asks: MobileAsk[] = []): MobileHome => ({
  asks,
  letter: { kind: "awaiting" },
  next: { kind: "paused" },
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
  live: MobileConversation["live"] = { kind: "idle" }
): MobileConversation => ({
  session_id: sessionId,
  title: `Title ${sessionId}`,
  space: { kind: "loose" },
  items,
  live,
  chats: [],
  before: { kind: "beginning" },
  latest_event_seq: 1
});

const said = (
  id: string,
  text: string,
  clientId: string | null = null
): Extract<MobileConversationItem, { kind: "user" }> =>
  ({
    kind: "user",
    id,
    client: clientId === null ? { kind: "untracked" } : { kind: "tracked", client_id: clientId },
    text,
    photos: 0,
    files: [],
    reply_to: { kind: "fresh" },
    sent_from: { kind: "typed" }
  });

const replied = (id: string, markdown: string) => ({ kind: "reply", id, markdown }) as const;

const approval = (sessionId: string, spaceId: string | null): MobileAsk => ({
  kind: "approval",
  run_id: `r-${sessionId}`,
  tool_id: `t-${sessionId}`,
  session_id: sessionId,
  space: filing(spaceId),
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

  const inSpace = (spaceId: string): SessionSpace => ({ kind: "space", space_id: spaceId });
  const settled = (status: RuntimeRunStatus): SessionRun => ({
    kind: "settled",
    run_id: "run",
    status
  });
  const active: SessionRun = { kind: "active", run_id: "run", turn_id: "turn", status: "running" };
  const topic: SessionPresentation = { kind: "conversation", role: "topic" };
  const systemRun: SessionPresentation = {
    kind: "execution",
    label: "System",
    title: "System",
    owner: { kind: "none" }
  };
test("a working Space opens on the chat that runs in it, not on its own conversation", () => {
  const chats: Parameters<typeof runningChatsOf>[0] = [
    { session_id: "quiet", space: inSpace("b"), run: settled("completed"), presentation: topic },
    { session_id: "system", space: inSpace("b"), run: active, presentation: systemRun },
    { session_id: "side", space: inSpace("b"), run: active, presentation: topic },
    { session_id: "older", space: inSpace("b"), run: active, presentation: topic },
    { session_id: "loose", space: { kind: "none" }, run: active, presentation: topic }
  ];
  const running = runningChatsOf(chats);
  expect([...running]).toEqual([["b", "side"]]);
  const shown = notchView({
    home: home(),
    spaces: spaces([space("a", "quiet"), space("b", "working")]),
    running: new Map([...running, ["a", "ignored"]])
  });
  expect(shown.places.map((place) => place.sessionId)).toEqual(["a-home", "side"]);
  expect(notchSessions({ home: home(), spaces: spaces([space("b", "working")]), running }, { extra: [], list: false }).ids).toEqual(["side"]);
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
    [
      "question:q-gone",
      { key: "chat:gone", name: "Place gone", spaceKey: undefined, sessionId: "gone", working: false }
    ]
  ]);
});

test("the short card: what Arden is doing, whether it can be stopped here, and its last line as plain words", () => {
  expect(chatNow(undefined)).toEqual({ doing: undefined, running: false, said: "" });
  expect(
    chatNow(
      conversation("a", [said("u1", "find flights"), replied("r1", "**Three** options so far."), said("u2", "direct"), replied("r2", "**Two** are direct.")], {
        kind: "running",
        text: "Reading TAP baggage rules",
        started_at: ago(4)
      })
    )
  ).toEqual({ doing: "Reading TAP baggage rules", running: true, said: "Two are direct." });
  expect(chatNow(conversation("a", [], { kind: "running", text: "", started_at: ago(1) }))).toEqual({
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
  expect(talkLines(after, sent).map((line) => line.key)).toEqual(["u1", "r1", "sent:c1"]);
  expect(talkLines(after, []).map((line) => line.key)).toEqual(["u1", "r1", "sent:c1"]);
  expect(talkLines(undefined, sent)).toEqual([{ key: "sent:c1", kind: "me", text: "and under €200" }]);
});

test("the chat shows what arrived from elsewhere as notes and leaves out the lines for chats Arden sent to", () => {
  const lines = talkLines(
    conversation("a", [
      { kind: "handoff", id: "h1", from_session_id: "taxes", from_title: { kind: "unnamed" }, markdown: "From *Taxes*.", at: ago(3) },
      { kind: "sender", id: "s1", sender: { kind: "agent", name: "Scout", chat: { kind: "unlinked" } }, preview: "Found **3**.", body: "Found 3 files.", failed: false, at: ago(2) },
      { kind: "sent", id: "t1", chat: { kind: "linked", session_id: "b" }, title: "Job search" }
    ]),
    []
  );
  expect(lines).toEqual([
    { key: "h1", kind: "note", text: "From Taxes." },
    { key: "s1", kind: "note", text: "Found 3." }
  ]);
});

const told = (fields: Partial<ToldFrame>): ToldFrame => ({
  seq: 1,
  timestamp: 1,
  replay: false,
  type: "record_told",
  key: "ending:r1",
  record: "ending",
  status: "finished",
  shown: true,
  unread: true,
  title: "Taxes",
  text: "Sorted.",
  chat: { kind: "chat", session_id: "t" },
  automation: { kind: "none" },
  task: { kind: "none" },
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
  expect(finishedOfEvent(told({}), { inFront: true })?.opens).toBe(false);
  expect(finishedOfEvent(told({ unread: false }), at)?.opens).toBe(false);
  expect(finishedOfEvent(told({ status: "waiting" }), at)).toBeUndefined();
  expect(finishedOfEvent(told({ chat: { kind: "none" } }), at)).toBeUndefined();
  expect(finishedOfEvent(told({ replay: true }), at)).toBeUndefined();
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

test("nothing runs: the list. Something works: its short card, the one looked at last", () => {
  expect(run([over, open()]).panel).toEqual({ kind: "list" });
  expect(run([over, open("space:a", "space:b")]).panel).toEqual({ kind: "card", place: "space:a", chat: false });
  const switched = run([over, open("space:a", "space:b"), { type: "focus", place: "space:b" }]);
  expect(switched.panel).toEqual({ kind: "card", place: "space:b", chat: false });
  const again = run([away, { type: "lingered" }, over, open("space:a", "space:b")], switched);
  expect(again.panel).toEqual({ kind: "card", place: "space:b", chat: false });
  expect(run([away, { type: "lingered" }, over, open("space:a")], switched).panel).toEqual({
    kind: "card",
    place: "space:a",
    chat: false
  });
});

test("it closes a moment after the pointer leaves, but not while the field has the keys", () => {
  const card = run([over, open("space:a")]);
  expect(run([away, { type: "lingered" }], card).panel).toEqual({ kind: "closed" });
  expect(run([away, over, { type: "lingered" }], card).panel).toEqual(card.panel);
  const typing = run([{ type: "typing", on: true }, away, { type: "lingered" }], card);
  expect(typing.panel).toEqual(card.panel);
  expect(run([{ type: "typing", on: false }], typing).panel).toEqual({ kind: "closed" });
  expect(run([over, { type: "typing", on: false }], typing).panel).toEqual(card.panel);
});

test("a new ask opens its card; it stays until the ask is gone, then the next one takes its place", () => {
  const asked = run([{ type: "asks", keys: ["a", "b"] }]);
  expect(asked.panel).toEqual({ kind: "ask", key: "a", met: false });
  expect(run([{ type: "lingered" }], asked).panel).toEqual({ kind: "ask", key: "a", met: false });
  expect(run([{ type: "asks", keys: ["b"] }], asked).panel).toEqual({ kind: "ask", key: "b", met: false });
  expect(run([{ type: "asks", keys: [] }], asked).panel).toEqual({ kind: "closed" });
  const gone = run([{ type: "close" }, { type: "asks", keys: [] }], asked);
  expect(run([{ type: "asks", keys: ["a"] }], gone).panel).toEqual({ kind: "ask", key: "a", met: false });
});

test("the pointer puts an ask away by coming onto its card and leaving; it does not open by itself again", () => {
  const met = run([{ type: "asks", keys: ["a"] }, over]);
  expect(met.panel).toEqual({ kind: "ask", key: "a", met: true });
  const put = run([away, { type: "lingered" }], met);
  expect(put.panel).toEqual({ kind: "closed" });
  expect(put.waiting).toEqual(["a"]);
  expect(run([{ type: "asks", keys: ["a"] }], put).panel).toEqual({ kind: "closed" });
  const reopened = run([over, open()], put);
  expect(reopened.panel).toEqual({ kind: "ask", key: "a", met: true });
  expect(run([away, { type: "lingered" }], reopened).panel).toEqual({ kind: "closed" });
});

test("an answer given here closes the card at once; a sent approval leaves the check", () => {
  const asked = run([{ type: "asks", keys: ["a"] }]);
  const peek = { id: "a", place: "space:b", failed: false };
  const sent = run([{ type: "settled", key: "a", peek }], asked);
  expect(sent.panel).toEqual({ kind: "closed" });
  expect(sent.peek).toEqual(peek);
  expect(sent.waiting).toEqual([]);
  expect(run([{ type: "asks", keys: ["a"] }], sent).panel).toEqual({ kind: "closed" });
  expect(run([{ type: "settled", key: "a", peek: undefined }], asked).peek).toBeUndefined();
  const two = run([{ type: "asks", keys: ["a", "b"] }]);
  const other = run([{ type: "settled", key: "b", peek }], two);
  expect(other.panel).toEqual({ kind: "ask", key: "a", met: false });
  expect(other.waiting).toEqual(["a"]);
  expect(other.peek).toBeUndefined();
});

test("ended work opens its place's short card for a moment, like a notification, with the signal", () => {
  const peek = { id: "k", place: "space:a", failed: false };
  const done = run([{ type: "finished", peek, opens: true }]);
  expect(done.panel).toEqual({ kind: "card", place: "space:a", chat: false, notice: true });
  expect(done.peek).toEqual(peek);
  expect(run([{ type: "lingered" }], done).panel).toEqual(done.panel);
  expect(run([{ type: "notice-elapsed" }], done).panel).toEqual({ kind: "closed" });
  const met = run([over], done);
  expect(met.panel).toEqual({ kind: "card", place: "space:a", chat: false });
  expect(run([{ type: "notice-elapsed" }], met).panel).toEqual(met.panel);
  expect(run([away, { type: "lingered" }], met).panel).toEqual({ kind: "closed" });
  const typing = { ...NOTCH_PANEL_START, typing: true };
  expect(run([{ type: "finished", peek, opens: true }], typing).panel).toEqual({ kind: "closed" });
  const signal = run([{ type: "finished", peek, opens: true }, { type: "close" }]);
  expect(run([{ type: "peek-elapsed", id: "other" }], signal).peek).toEqual(peek);
  expect(run([{ type: "peek-elapsed", id: "k" }], signal).peek).toBeUndefined();
  expect(run([over, open("space:a")], signal).peek).toBeUndefined();
  expect(run([{ type: "finished", peek, opens: false }]).peek).toBeUndefined();
  expect(run([over, open("space:a"), { type: "finished", peek, opens: true }]).peek).toBeUndefined();
});
