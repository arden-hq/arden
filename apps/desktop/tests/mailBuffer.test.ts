import { afterEach, beforeEach, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  mailAddressProblem,
  type MailCard,
  type MailChange
} from "@arden-hq/protocol/sessions/mail";
import { flushMailEdits, mailBuffer } from "@/domain/approval/mailBuffer";

beforeEach(() => GlobalRegistrator.register({ url: "http://localhost" }));
afterEach(async () => {
  await GlobalRegistrator.unregister();
});

const account = "owner@example.com";
const text = { to: "sam@example.org", cc: "", body: "Starting text", subject: "Lunch", account };
const initial: MailCard = {
  ref: "mail~lunch7",
  kind: "message",
  revision: 1,
  content: text,
  state: "draft",
  actions: ["save", "send"],
  gmail: { kind: "local" },
  accounts: [account],
  problem: { kind: "none" }
};
const changed = { ...text, body: "My first edit" };
const finalText = { ...text, body: "Last edit" };
const next = (change: MailChange): MailCard => ({
  ...initial,
  content: change.content,
  revision: change.revision + 1
});

function setup(
  overrides: Partial<Parameters<typeof mailBuffer>[2]> = {},
  first = initial,
  session = "chat"
) {
  const updates: MailCard[] = [];
  const sends: MailChange[] = [];
  const grants: string[] = [];
  const buffer = mailBuffer(session, first, {
    change: async (change) => {
      sends.push(change);
      return next(change);
    },
    updated: (card) => updates.push(card),
    refresh: () => {},
    consent: async (email) => {
      grants.push(email);
    },
    conflict: (e) => e === 409,
    ...overrides
  });
  return { ...buffer, read: buffer.store.getState, updates, sends, grants };
}

test("keeps the most recent keystrokes during an overlapping save, then commits the displayed version once", async () => {
  const gate = Promise.withResolvers<MailCard>();
  const writes: MailChange[] = [];
  const draft = setup({
    change: async (change) => {
      writes.push(change);
      return writes.length === 1 ? gate.promise : { ...next(change), state: "sent" };
    }
  });
  draft.edit(changed);
  const flushing = draft.flush();
  draft.edit(finalText);
  const sending = draft.commit("send");
  const second = draft.commit("send");
  gate.resolve({ ...initial, content: changed, revision: 2 });
  await Promise.all([flushing, sending, second]);
  expect(writes.map((w) => [w.action, w.revision, w.content.body])).toEqual([
    ["edit", 1, "My first edit"],
    ["send", 2, "Last edit"]
  ]);
  expect(draft.read().card.state).toBe("sent");
  expect(draft.grants).toEqual([]);
  expect(localStorage.length).toBe(0);
});

test("restores unfinished typing across restart, keeps versions separate and only drops edits on explicit reload", async () => {
  const closed = setup({
    change: async () => {
      throw new Error("offline");
    }
  });
  closed.edit(changed);
  await closed.flush();
  expect(closed.read().phase.kind).toBe("error");
  expect(setup({}, initial, "another").read().value).toEqual(text);
  expect(setup().read().value).toEqual(changed);
  const latest = { ...initial, revision: 2, content: finalText };
  const restored = setup({}, latest);
  expect(restored.read().phase.kind).toBe("conflict");
  expect(restored.read().value).toEqual(changed);
  await restored.commit("send");
  await restored.flush();
  expect(restored.sends).toEqual([]);
  restored.reload(latest);
  expect(restored.read().value).toEqual(finalText);
  expect(localStorage.length).toBe(0);
});

test("a stale response neither overwrites a newer revision nor clears an edit in another window", async () => {
  const gate = Promise.withResolvers<MailCard>();
  const first = setup({ change: () => gate.promise });
  first.edit(changed);
  const posting = first.flush();
  const other = setup({
    change: async () => {
      throw 409;
    }
  });
  other.edit(finalText);
  await other.flush();
  const second = { ...initial, revision: 2, content: changed };
  first.receive({ ...initial, revision: 3, content: { ...text, body: "Elsewhere" } });
  gate.resolve(second);
  await posting;
  expect(first.read().value.body).toBe("Elsewhere");
  first.receive(second);
  expect(first.read().card.revision).toBe(3);
  const reopened = setup({}, second);
  expect(reopened.read().value).toEqual(finalText);
  expect(reopened.read().phase.kind).toBe("conflict");
});

test("authority or revision changing during OAuth blocks a stale action", async () => {
  for (const replacement of [
    { ...initial, actions: [] },
    { ...initial, accounts: [] },
    { ...initial, revision: 2, content: finalText }
  ]) {
    const gate = Promise.withResolvers<void>();
    const draft = setup({ consent: () => gate.promise });
    draft.edit(changed);
    const sending = draft.commit("save");
    draft.receive(replacement);
    gate.resolve();
    await sending;
    expect(draft.sends).toEqual([]);
    expect(draft.read().value).toEqual(changed);
    expect(draft.read().phase.kind).toBe("conflict");
    draft.reload(replacement);
  }
});

test("a conflict while autosaving prevents a queued send", async () => {
  const gate = Promise.withResolvers<MailCard>();
  const draft = setup({ change: () => gate.promise });
  draft.edit(changed);
  const saving = draft.flush();
  const send = draft.commit("send");
  gate.reject(409);
  await Promise.all([saving, send]);
  expect(draft.read().phase.kind).toBe("conflict");
  expect(draft.read().value).toEqual(changed);
  expect(draft.updates).toHaveLength(0);
});

test("permissions, account ambiguity, and unconfirmed sends fail closed", async () => {
  const blocked = setup({}, { ...initial, actions: ["send"] });
  await blocked.commit("save");
  expect(blocked.grants).toEqual([]);
  expect(blocked.sends).toEqual([]);
  const multi = setup(
    {},
    { ...initial, accounts: [account, "different@example.com"], content: { ...text, account: "" } }
  );
  await multi.commit("send");
  expect(multi.sends).toEqual([]);
  const stopped = setup({}, { ...initial, state: "uncertain" });
  await stopped.commit("send");
  await stopped.commit("save");
  await stopped.commit("discard");
  expect(stopped.sends.map((s) => s.action)).toEqual(["discard"]);
});

test("invalid addresses and oversized edits never leave the editor for Gmail", async () => {
  for (const to of ["a@b,c", "a@b, c@d", "example.com", "a@b\r\nBcc: c@d", "a@b;c", "<a@b>"]) {
    expect(mailAddressProblem({ ...text, to })).toBeDefined();
  }
  expect(
    mailAddressProblem({ ...text, to: " first.last+tag@example.org ", cc: "a@b, c@d" })
  ).toBeUndefined();
  expect(mailAddressProblem({ ...text, cc: "mail@host," })).toBeDefined();
  const draft = setup();
  draft.edit({ ...text, subject: "a".repeat(999) });
  await draft.flush();
  await draft.commit("send");
  expect(draft.sends).toHaveLength(0);
  expect(setup().read().value.subject.length).toBe(999);
});

test("never switches the implied sending account during an outstanding edit", async () => {
  const gate = Promise.withResolvers<MailCard>();
  const original = { ...initial, content: { ...text, account: "" } };
  const draft = setup({ change: () => gate.promise }, original);
  const contents = { ...changed, account: "" };
  draft.edit(contents);
  const first = draft.flush();
  const second = draft.commit("send");
  gate.resolve({
    ...original,
    content: contents,
    revision: 2,
    accounts: ["different@example.org"]
  });
  await Promise.all([first, second]);
  expect(draft.read().phase.kind).toBe("conflict");
  expect(draft.updates).toHaveLength(1);
  expect(draft.sends).toEqual([]);
});

test("a reply keeps all the thread recipients and a new message takes a single To address", async () => {
  const content = { ...text, to: "sam@example.org, jules@example.org", cc: "mira@example.org" };
  const reply = setup({}, { ...initial, kind: "reply_all", content });
  await reply.commit("send");
  expect(reply.sends[0]?.content).toEqual(content);
  const regular = setup({}, { ...initial, content });
  await regular.commit("send");
  expect(regular.sends).toHaveLength(0);
});

test("saves pending edits before a follow-up, including changes typed during the first write", async () => {
  const first = Promise.withResolvers<MailCard>();
  const writes: MailChange[] = [];
  const draft = setup({
    change: async (change) => {
      writes.push(change);
      return writes.length === 1 ? first.promise : next(change);
    }
  });
  const close = draft.connect();
  expect(flushMailEdits("chat")).toBeUndefined();
  draft.edit(changed);
  expect(flushMailEdits("another")).toBeUndefined();
  const pending = draft.flush();
  draft.edit(finalText);
  const beforeFollowUp = flushMailEdits("chat");
  close();
  first.resolve({ ...initial, content: changed, revision: 2 });
  await pending;
  expect(await beforeFollowUp).toBe(true);
  expect(writes.map((w) => [w.action, w.revision, w.content.body])).toEqual([
    ["edit", 1, "My first edit"],
    ["edit", 2, "Last edit"]
  ]);
  expect(flushMailEdits("chat")).toBeUndefined();
});

test("an immediate follow-up waits for the draft edit and does not proceed on conflict", async () => {
  const draft = setup({
    change: async () => {
      throw 409;
    }
  });
  const close = draft.connect();
  draft.edit(finalText);
  expect(await flushMailEdits("chat")).toBe(false);
  expect(draft.read().value).toEqual(finalText);
  expect(draft.read().phase.kind).toBe("conflict");
  expect(await flushMailEdits("chat")).toBe(false);
  expect(flushMailEdits("another")).toBeUndefined();
  close();
  expect(flushMailEdits("chat")).toBeUndefined();
});
