import { afterEach, beforeEach, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  PAGE_BOUNDS,
  REACTION_ACTOR,
  REACTION_WAKE,
  type HistoryPage,
  type MessageReaction,
  type MessageReactionsResponse
} from "@arden-hq/protocol/chat";
import { normalizeReactionEmoji } from "@arden-hq/protocol/chat";
import type { FramedChatProjectionEvent } from "@arden-hq/protocol";
import { SESSION_TYPE, type SessionType } from "@arden-hq/protocol/sessions";
import {
  EMOJI_SECTIONS,
  QUICK_REACTIONS,
  quickReactionChoices,
  searchEmoji
} from "@/components/ui/emojiCatalog";
import { canReactTo, reactToMessage, type ReactionApi } from "@/features/chat/lib/messageReactions";
import { getState, setState } from "@/stores";
import { liveTranscriptFromHistory } from "@/stores/live-transcript";
import { UI_ROLE, type UiMessage } from "@/stores/message-types";
import { assistantRow, userRow } from "@/stores/ui-message";
import {
  applySessionDocumentEvents,
  createSessionDocument,
  createSessionStreamEvent
} from "@/session-sync/document";
import type { SessionDocumentContent } from "@/session-sync/documentTypes";
import { materializeSessionSyncTransition } from "@/session-sync/materializer";
import { createSessionSyncState } from "@/session-sync/sessionSyncStates";
import { createSessionSyncReducer } from "@/session-sync/stateMachine";
import { framed, idleHistory, listedSession, runStarted } from "./chatEventFixtures";

const SESSION = "chat-a";
const AT = "2026-12-12T10:00:00.000Z";

const mine = (emoji: string): MessageReaction => ({
  actor: REACTION_ACTOR.user,
  emoji,
  updated_at: AT
});
const arden = (emoji: string): MessageReaction => ({
  actor: REACTION_ACTOR.assistant,
  emoji,
  updated_at: AT
});

const reply = (reactions: ReadonlyArray<MessageReaction> = []) =>
  assistantRow({ id: "a1", sourceMessageId: "a1", turnId: "turn", content: "Done.", reactions });

const response = (reactions: ReadonlyArray<MessageReaction>): MessageReactionsResponse => ({
  session_id: SESSION,
  message_id: "a1",
  reactions,
  wake: { kind: REACTION_WAKE.none }
});

const page: HistoryPage = {
  has_more_before: false,
  has_more_after: false,
  bounds: { kind: PAGE_BOUNDS.empty }
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function recordingApi(result: Promise<MessageReactionsResponse>) {
  const calls: Array<{ kind: "set" | "clear"; emoji?: string }> = [];
  const ids: string[] = [];
  const api: ReactionApi = {
    set: (_session, id, emoji) => {
      ids.push(id);
      calls.push({ kind: "set", emoji });
      return result;
    },
    clear: (_session, id) => {
      ids.push(id);
      calls.push({ kind: "clear" });
      return result;
    }
  };
  return { api, calls, ids };
}

function reactionsIn(id: string): ReadonlyArray<MessageReaction> | undefined {
  const row: UiMessage | undefined = getState().messages.get(id);
  return row?.role === UI_ROLE.assistant || row?.role === UI_ROLE.user ? row.reactions : undefined;
}

function emojis(id: string) {
  return reactionsIn(id)?.map((r) => `${r.actor}:${r.emoji}`);
}

let saved: ReturnType<typeof getState>;
beforeEach(() => {
  saved = getState();
});
afterEach(() => {
  setState(saved, true);
});

const listed = (sessionType: SessionType) => listedSession(SESSION, sessionType);

function seed(rows: UiMessage[], sessions = [listed(SESSION_TYPE.chat)]) {
  setState({ sessions });
  getState().setCurrentSession(SESSION);
  getState().setHistory(rows, page);
}

const reactable = (id: string) => canReactTo(getState(), id);

test("set shows the reaction at once and settles on the server answer", async () => {
  seed([reply()]);
  const answer = deferred<MessageReactionsResponse>();
  const { api, calls } = recordingApi(answer.promise);
  const done = reactToMessage("a1", "👍", api);
  expect(emojis("a1")).toEqual(["user:👍"]);
  expect(calls).toEqual([{ kind: "set", emoji: "👍" }]);
  answer.resolve(response([{ ...mine("👍"), updated_at: "2026-12-12T10:00:05.000Z" }]));
  await done;
  expect(reactionsIn("a1")).toEqual([{ ...mine("👍"), updated_at: "2026-12-12T10:00:05.000Z" }]);
});

test("a different emoji swaps the reaction", async () => {
  seed([reply([mine("👍")])]);
  const answer = deferred<MessageReactionsResponse>();
  const { api, calls } = recordingApi(answer.promise);
  const done = reactToMessage("a1", "❤️", api);
  expect(emojis("a1")).toEqual(["user:❤️"]);
  answer.resolve(response([mine("❤️")]));
  await done;
  expect(calls).toEqual([{ kind: "set", emoji: "❤️" }]);
  expect(emojis("a1")).toEqual(["user:❤️"]);
});

test("the active emoji clears the reaction", async () => {
  seed([reply([mine("👍")])]);
  const answer = deferred<MessageReactionsResponse>();
  const { api, calls } = recordingApi(answer.promise);
  const done = reactToMessage("a1", "👍", api);
  expect(emojis("a1")).toEqual([]);
  answer.resolve(response([]));
  await done;
  expect(calls).toEqual([{ kind: "clear" }]);
  expect(emojis("a1")).toEqual([]);
});

test("a failed save rolls back to the previous reaction", async () => {
  seed([reply([mine("👍")])]);
  const answer = deferred<MessageReactionsResponse>();
  const { api } = recordingApi(answer.promise);
  const done = reactToMessage("a1", "😂", api);
  expect(emojis("a1")).toEqual(["user:😂"]);
  answer.reject(new Error("offline"));
  await done;
  expect(reactionsIn("a1")).toEqual([mine("👍")]);
});

test("a stale answer does not overwrite a newer reaction", async () => {
  seed([reply()]);
  const first = deferred<MessageReactionsResponse>();
  const second = deferred<MessageReactionsResponse>();
  const firstDone = reactToMessage("a1", "👍", recordingApi(first.promise).api);
  const secondDone = reactToMessage("a1", "🔥", recordingApi(second.promise).api);
  expect(emojis("a1")).toEqual(["user:🔥"]);
  first.reject(new Error("late"));
  await firstDone;
  expect(emojis("a1")).toEqual(["user:🔥"]);
  second.resolve(response([mine("🔥")]));
  await secondDone;
  expect(emojis("a1")).toEqual(["user:🔥"]);
});

test("the user's reaction keeps Arden's reaction on the same row", async () => {
  seed([reply([arden("👀")])]);
  const answer = deferred<MessageReactionsResponse>();
  const done = reactToMessage("a1", "👍", recordingApi(answer.promise).api);
  expect(emojis("a1")).toEqual(["assistant:👀", "user:👍"]);
  answer.reject(new Error("offline"));
  await done;
  expect(emojis("a1")).toEqual(["assistant:👀"]);
});

test("user rows, empty rows and rows without a persisted id are not reactable", async () => {
  seed([
    assistantRow({ id: "a0", sourceMessageId: null, turnId: "turn", content: "Local" }),
    assistantRow({ id: "a1", sourceMessageId: "a1", turnId: "turn", content: "  " }),
    userRow({ id: "u1", sourceMessageId: "u1", turnId: "turn", content: "Hi" })
  ]);
  const { api, calls } = recordingApi(Promise.resolve(response([])));
  for (const id of ["a0", "a1", "u1"]) {
    expect(reactable(id)).toBe(false);
    await reactToMessage(id, "👍", api);
  }
  expect(calls).toEqual([]);
});

const multiPart = (reactions: ReadonlyArray<MessageReaction> = []) => [
  assistantRow({ id: "a1", sourceMessageId: "a1", turnId: "turn", content: "Part one" }),
  assistantRow({
    id: "a1-text-2",
    sourceMessageId: "a1",
    turnId: "turn",
    content: "Part two",
    reactions
  })
];

test("any bubble of a multi-part reply reacts to its message on the last bubble", async () => {
  seed(multiPart());
  expect(reactable("a1")).toBe(true);
  expect(reactable("a1-text-2")).toBe(true);
  const answer = deferred<MessageReactionsResponse>();
  const { api, ids } = recordingApi(answer.promise);
  const done = reactToMessage("a1", "👍", api);
  expect(emojis("a1")).toEqual([]);
  expect(emojis("a1-text-2")).toEqual(["user:👍"]);
  answer.resolve(response([mine("👍")]));
  await done;
  expect(ids).toEqual(["a1"]);
  expect(emojis("a1-text-2")).toEqual(["user:👍"]);
});

test("the last bubble swaps and clears the reply's reaction", async () => {
  seed(multiPart([mine("👍")]));
  const swap = recordingApi(Promise.resolve(response([mine("🔥")])));
  await reactToMessage("a1-text-2", "🔥", swap.api);
  expect(swap.ids).toEqual(["a1"]);
  expect(emojis("a1-text-2")).toEqual(["user:🔥"]);
  const clear = recordingApi(Promise.resolve(response([])));
  await reactToMessage("a1", "🔥", clear.api);
  expect(clear.calls).toEqual([{ kind: "clear" }]);
  expect(emojis("a1-text-2")).toEqual([]);
});

test("a reaction held by an earlier bubble moves to the reply's last bubble", () => {
  seed([
    assistantRow({
      id: "a1",
      sourceMessageId: "a1",
      turnId: "turn",
      content: "Part one",
      reactions: [mine("👍")]
    }),
    assistantRow({ id: "a1-text-2", sourceMessageId: "a1", turnId: "turn", content: "Part two" })
  ]);
  getState().setMessageReactions(SESSION, "a1", [mine("❤️")]);
  expect(emojis("a1")).toEqual([]);
  expect(emojis("a1-text-2")).toEqual(["user:❤️"]);
});

test("a failed multi-part save rolls back on the last bubble", async () => {
  seed(multiPart([mine("👍")]));
  const answer = deferred<MessageReactionsResponse>();
  const done = reactToMessage("a1", "😂", recordingApi(answer.promise).api);
  expect(emojis("a1-text-2")).toEqual(["user:😂"]);
  answer.reject(new Error("offline"));
  await done;
  expect(emojis("a1-text-2")).toEqual(["user:👍"]);
  expect(emojis("a1")).toEqual([]);
});

test("the emoji catalog holds valid, unique reaction emoji", () => {
  const all = EMOJI_SECTIONS.flatMap((section) => section.entries.map((entry) => entry.emoji));
  expect(all.length).toBeGreaterThanOrEqual(220);
  expect(all.length).toBeLessThanOrEqual(260);
  expect(new Set(all).size).toBe(all.length);
  for (const emoji of [...all, ...QUICK_REACTIONS]) expect(normalizeReactionEmoji(emoji)).toBe(emoji);
  for (const emoji of "👍 👎 ❤️ 😂 ❓ 🤔 🔥 📌 🔁 ⏰ 👀 ✅ 🎉 🙏 💯 💡 ⚡ 🚀 🙌 👏 🫡 🫶 🤯 😅 😬 🤷 🧠 📝 ⭐ 🚩 ⚠️ ❌".split(" "))
    expect(all).toContain(emoji);
  expect(QUICK_REACTIONS.every((emoji) => all.includes(emoji))).toBe(true);
});

test("emoji search matches keyword prefixes and offers any typed emoji", () => {
  const found = (query: string) =>
    searchEmoji(query).sections.flatMap((section) => section.entries.map((entry) => entry.emoji));
  expect(found("")).toHaveLength(
    EMOJI_SECTIONS.reduce((sum, section) => sum + section.entries.length, 0)
  );
  expect(found("think")).toContain("🤔");
  expect(found("thumbs")).toEqual(["👍", "👎"]);
  expect(found("Thumbs UP")).toEqual(["👍"]);
  expect(found("qqqzz")).toEqual([]);
  expect(searchEmoji("👍")).toEqual({
    typed: undefined,
    sections: [{ title: "Common", entries: [expect.objectContaining({ emoji: "👍" })] }]
  });
  expect(searchEmoji("❤").sections[0]?.entries[0]?.emoji).toBe("❤️");
  expect(searchEmoji(" 🦩 ")).toEqual({ typed: "🦩", sections: [] });
  expect(searchEmoji("👍👍").typed).toBeUndefined();
});

test("the quick bar adds the current reaction when it is not a quick one", () => {
  expect(quickReactionChoices(undefined)).toEqual(QUICK_REACTIONS);
  expect(quickReactionChoices("🔥")).toEqual(QUICK_REACTIONS);
  expect(quickReactionChoices("🦩")).toEqual([...QUICK_REACTIONS, "🦩"]);
});

test("the picker opens from your reaction pill, filters, and takes any pasted emoji", () => {
  const probe = Bun.spawnSync([process.execPath, "tests/reactionPickerProbe.ts"], {
    cwd: `${import.meta.dir}/..`,
    stdout: "pipe",
    stderr: "pipe"
  });
  expect(probe.stderr.toString()).not.toContain("error:");
  expect(probe.stdout.toString()).toBe(
    JSON.stringify({
    pillLabel: "You reacted with 👍",
    closedBefore: true,
    pillExpanded: "true",
    pillPicker: {
      choices: ["👍", "❤️", "😂", "❓", "👎", "🔥"],
      pressed: [["👍", "Remove 👍 reaction"]]
    },
    bar: {
      choices: ["👍", "❤️", "😂", "❓", "👎", "🔥", "🦩"],
      pressed: [["🦩", "Remove 🦩 reaction"]]
    },
    search: {
      placeholder: "Search emoji",
      focused: true,
      sections: ["Common", "Smileys", "Hands", "Symbols", "Objects"]
    },
    fire: ["🔥", "❤️‍🔥"],
    afterPick: { picked: ["🔥"], closed: 1 },
    pasted: ["🦩"],
    enter: "🦩",
    empty: "No emoji found. Paste one to use it."
  })
  );
});

test("history materialization keeps reactions on user and assistant rows", () => {
  const history = idleHistory({ sessionId: SESSION });
  const rows = [
    userRow({ id: "u1", sourceMessageId: "u1", turnId: "turn", content: "Hi", reactions: [arden("👍")] }),
    reply([mine("❓")])
  ];
  const live = liveTranscriptFromHistory({
    ...history,
    transcript: { rows, active_activity_id: null }
  });
  const user = live.messages.get("u1");
  const assistant = live.messages.get("a1");
  expect(user?.role === UI_ROLE.user ? user.reactions : undefined).toEqual([arden("👍")]);
  expect(assistant?.role === UI_ROLE.assistant ? assistant.reactions : undefined).toEqual([
    mine("❓")
  ]);
});

test("a history reload replaces reactions with the server's", () => {
  seed([reply([mine("👍")])]);
  getState().setHistory([reply([mine("❤️"), arden("🔥")])], page);
  expect(emojis("a1")).toEqual(["user:❤️", "assistant:🔥"]);
  getState().setHistory([reply()], page);
  expect(emojis("a1")).toEqual([]);
});

test("live stream events keep a row's reactions", () => {
  seed([
    userRow({ id: "u1", sourceMessageId: "u1", turnId: "turn", content: "Hi", reactions: [arden("👍")] }),
    reply([mine("❤️")])
  ]);
  getState().applyTranscriptEvents([
    framed(runStarted(SESSION, "run-1", "turn-2"), { sessionId: SESSION, sequence: 1 }),
    framed(
      { type: "TEXT_MESSAGE_START", message_id: "a2", record: { kind: "unowned" } },
      { sessionId: SESSION, sequence: 2 }
    ),
    framed(
      { type: "TEXT_MESSAGE_CONTENT", message_id: "a2", delta: "Next" },
      { sessionId: SESSION, sequence: 3 }
    )
  ]);
  expect(emojis("u1")).toEqual(["assistant:👍"]);
  expect(emojis("a1")).toEqual(["user:❤️"]);
  expect(emojis("a2")).toEqual([]);
  getState().setMessageReactions(SESSION, "a2", [mine("👍")]);
  getState().applyTranscriptEvents([
    framed(
      { type: "TEXT_MESSAGE_CONTENT", message_id: "a2", delta: " step" },
      { sessionId: SESSION, sequence: 4 }
    )
  ]);
  expect(getState().messages.get("a2")?.content).toBe("Next step");
  expect(emojis("a2")).toEqual(["user:👍"]);
});

test("two failed saves in a row roll back to the last saved reaction", async () => {
  seed([reply([mine("👍")])]);
  const first = deferred<MessageReactionsResponse>();
  const second = deferred<MessageReactionsResponse>();
  const firstApi = recordingApi(first.promise);
  const secondApi = recordingApi(second.promise);
  const firstDone = reactToMessage("a1", "😂", firstApi.api);
  const secondDone = reactToMessage("a1", "🔥", secondApi.api);
  expect(emojis("a1")).toEqual(["user:🔥"]);
  await Promise.resolve();
  expect(secondApi.calls).toEqual([]);
  first.reject(new Error("offline"));
  await firstDone;
  expect(emojis("a1")).toEqual(["user:🔥"]);
  expect(secondApi.calls).toEqual([{ kind: "set", emoji: "🔥" }]);
  second.reject(new Error("offline"));
  await secondDone;
  expect(reactionsIn("a1")).toEqual([mine("👍")]);
});

test("a failed save after a saved one rolls back to the saved one", async () => {
  seed([reply()]);
  const first = deferred<MessageReactionsResponse>();
  const second = deferred<MessageReactionsResponse>();
  const firstDone = reactToMessage("a1", "😂", recordingApi(first.promise).api);
  const secondDone = reactToMessage("a1", "🔥", recordingApi(second.promise).api);
  first.resolve(response([mine("😂")]));
  await firstDone;
  expect(emojis("a1")).toEqual(["user:🔥"]);
  second.reject(new Error("offline"));
  await secondDone;
  expect(reactionsIn("a1")).toEqual([mine("😂")]);
});

test("a late answer to an earlier save does not overwrite a third reaction", async () => {
  seed([reply()]);
  const answers = [
    deferred<MessageReactionsResponse>(),
    deferred<MessageReactionsResponse>(),
    deferred<MessageReactionsResponse>()
  ];
  const done = ["👍", "😂", "🔥"].map((emoji, i) =>
    reactToMessage("a1", emoji, recordingApi(answers[i]?.promise ?? Promise.reject()).api)
  );
  answers[0]?.resolve(response([mine("👍")]));
  await done[0];
  answers[1]?.resolve(response([mine("😂")]));
  await done[1];
  expect(emojis("a1")).toEqual(["user:🔥"]);
  answers[2]?.resolve(response([mine("🔥")]));
  await done[2];
  expect(emojis("a1")).toEqual(["user:🔥"]);
});

test("bubbles keep their own ids for quotes and react to their message through reactionMessageId", async () => {
  seed([
    assistantRow({
      id: "a1",
      sourceMessageId: "a1",
      reactionMessageId: "a1",
      turnId: "turn",
      content: "Part one"
    }),
    assistantRow({
      id: "a1-text-2",
      sourceMessageId: "a1-text-2",
      reactionMessageId: "a1",
      turnId: "turn",
      content: "Part two"
    })
  ]);
  expect(getState().messages.get("a1-text-2")?.sourceMessageId).toBe("a1-text-2");
  const { api, ids } = recordingApi(Promise.resolve(response([mine("👍")])));
  await reactToMessage("a1-text-2", "👍", api);
  expect(ids).toEqual(["a1"]);
  expect(emojis("a1")).toEqual([]);
  expect(emojis("a1-text-2")).toEqual(["user:👍"]);
});

test("replies outside an open chat offer no reactions", async () => {
  const { api, calls } = recordingApi(Promise.resolve(response([mine("👍")])));
  for (const sessions of [[listed(SESSION_TYPE.channel)], [listed(SESSION_TYPE.agent)], []]) {
    seed([reply()], sessions);
    expect(reactable("a1")).toBe(false);
    await reactToMessage("a1", "👍", api);
  }
  expect(calls).toEqual([]);
  seed([reply()]);
  expect(reactable("a1")).toBe(true);
});

test("a reactions update reaches replies on older loaded pages and survives a reinstall", async () => {
  GlobalRegistrator.register({ url: "http://localhost" });
  try {
    const reduce = createSessionSyncReducer<SessionDocumentContent, FramedChatProjectionEvent>({
      applyEvents: applySessionDocumentEvents
    });
    const opened = reduce(
      createSessionSyncState<SessionDocumentContent, FramedChatProjectionEvent>({
        sessionId: SESSION
      }),
      { type: "observer_acquired", sessionId: SESSION, initialMode: "cold" }
    ).state;
    const { generation } = opened;
    const latest = assistantRow({ id: "a3", sourceMessageId: "a3", turnId: "t3", content: "New" });
    const history = idleHistory({ sessionId: SESSION });
    const snapshot = {
      sequence: 0,
      document: createSessionDocument({
        history: {
          ...history,
          page: {
            has_more_before: true,
            has_more_after: false,
            bounds: { kind: PAGE_BOUNDS.bounded, before: "a3", after: "a3" }
          },
          transcript: { rows: [latest], active_activity_id: null }
        },
        activeEvents: []
      })
    };
    const installed = reduce(opened, {
      type: "snapshot_received",
      sessionId: SESSION,
      generation,
      snapshot
    }).state;
    setState({ sessions: [listed(SESSION_TYPE.chat)] });
    getState().setCurrentSession(SESSION);
    materializeSessionSyncTransition({
      sessionId: SESSION,
      generation,
      frame: { type: "snapshot", snapshot },
      previous: opened,
      current: installed
    });
    getState().prependHistory(
      [assistantRow({ id: "a1", sourceMessageId: "a1", turnId: "t1", content: "Old" })],
      page
    );
    expect(getState().order).toEqual(["a1", "a3"]);

    const events = [
      framed(
        { type: "message_reactions_updated", message_id: "a1", reactions: [arden("👀")] },
        { sessionId: SESSION, sequence: 1 }
      ),
      framed(
        { type: "message_reactions_updated", message_id: "a3", reactions: [mine("👍")] },
        { sessionId: SESSION, sequence: 2 }
      )
    ].map((event) => createSessionStreamEvent({ sessionId: SESSION, event }));
    const current = reduce(installed, {
      type: "events_received",
      sessionId: SESSION,
      generation,
      events
    }).state;
    materializeSessionSyncTransition({
      sessionId: SESSION,
      generation,
      frame: { type: "events", events },
      previous: installed,
      current
    });
    expect(emojis("a1")).toEqual(["assistant:👀"]);
    expect(emojis("a3")).toEqual(["user:👍"]);

    materializeSessionSyncTransition({
      sessionId: SESSION,
      generation,
      frame: { type: "snapshot", snapshot },
      previous: current,
      current
    });
    expect(getState().order).toEqual(["a1", "a3"]);
    expect(emojis("a1")).toEqual(["assistant:👀"]);
    expect(emojis("a3")).toEqual(["user:👍"]);
  } finally {
    await GlobalRegistrator.unregister();
  }
});
