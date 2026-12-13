import { afterAll, beforeAll, expect, test } from "bun:test";
import type { ChatReplyContext } from "@arden-hq/protocol/chat";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { loadPendingSteers, tryPersistPendingSteers } from "@/stores/pending-steers";

const KEY = "arden.desktop.pendingSteers";
const QUOTE: ChatReplyContext = { messageId: "post-1", role: "assistant", content: "Thursday." };

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost" });
});
afterAll(async () => {
  await GlobalRegistrator.unregister();
});

function stored(version: number, items: unknown[]): void {
  localStorage.setItem(KEY, JSON.stringify({ version, items }));
}

test("a steer saved before explicit nulls comes back the same", () => {
  stored(2, [
    {
      sessionId: "chat",
      clientId: "steer-1",
      turnId: "turn-1",
      content: "also check prices",
      startedAt: 5,
      replyTo: [QUOTE]
    }
  ]);
  const [old] = loadPendingSteers();
  expect(old?.approvalReply).toBeNull();
  expect(old?.message.images).toEqual([]);
  expect(old?.message.sentFrom).toBeNull();
  expect(old?.message.replyTo).toEqual([QUOTE]);
  expect(old?.message.turn?.startedAt).toBe(5);
  const loaded = loadPendingSteers();
  expect(tryPersistPendingSteers(loaded)).toBe(true);
  expect(loadPendingSteers()).toEqual(loaded);
});

test("a steer saved with one reply quote, not a list, is converted on read", () => {
  stored(2, [
    {
      sessionId: "chat",
      clientId: "steer-2",
      approvalReply: { runId: "run-1", toolId: "tool-1", askedAt: "2026-12-12T15:00:00.000Z" },
      content: "yes",
      replyTo: QUOTE
    }
  ]);
  const [old] = loadPendingSteers();
  expect(old?.approvalReply).toEqual({
    runId: "run-1",
    toolId: "tool-1",
    askedAt: "2026-12-12T15:00:00.000Z"
  });
  expect(old?.message.replyTo).toEqual([QUOTE]);
  expect(old?.message.turnId).toBeNull();
});
