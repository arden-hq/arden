import { afterAll, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { ChatGroupMark } from "@/domain/chat/chatGroups";
import type { MessageSegment } from "@/domain/chat/messageSegments";
import type { SenderRun } from "@/domain/chat/senderRuns";
import {
  CHAT_TIME_BREAK_GAP_MS,
  chatTimeBreaks,
  formatChatTimeBreak
} from "@/domain/chat/timeBreaks";
import { chatRowEdges, computeChatEntryGeometry } from "@/features/chat/lib/chatVirtualizer";

const TZ = "UTC";
const LOCALE = "en-US";

function utc(iso: string): number {
  return Date.parse(iso);
}

function mark(at: number | null, until: number | null = null): { readonly groupMark: ChatGroupMark } {
  return {
    groupMark: {
      runId: null,
      continues: false,
      turnId: null,
      at,
      until
    }
  };
}

function buildInput(
  entries: readonly {
    readonly key: string;
    readonly userId?: string | null;
    readonly turnId?: string | null;
    readonly childIds?: readonly string[];
    readonly times: Readonly<Record<string, { readonly at: number | null; readonly until?: number | null }>>;
  }[]
) {
  const segments: MessageSegment[] = entries.map((entry) => ({
    turnId: entry.turnId ?? null,
    userId: entry.userId ?? null,
    childIds: [...(entry.childIds ?? [])]
  }));
  const runs: SenderRun[] = entries.map((entry, index) => ({
    key: entry.key,
    indexes: [index]
  }));
  const display = new Map<string, { readonly groupMark: ChatGroupMark }>();
  for (const entry of entries) {
    for (const [id, stamp] of Object.entries(entry.times)) {
      display.set(id, mark(stamp.at, stamp.until ?? null));
    }
  }
  return { runs, segments, display };
}

test("formatChatTimeBreak formats today, yesterday, same year, and prior year", () => {
  const now = utc("2026-12-10T20:30:00Z");
  const opts = { locale: LOCALE, timeZone: TZ };

  expect(formatChatTimeBreak(utc("2026-12-10T10:15:00Z"), now, opts)).toBe("Today 10:15 AM");
  expect(formatChatTimeBreak(utc("2026-12-10T16:08:00Z"), now, opts)).toBe("Today 4:08 PM");
  expect(formatChatTimeBreak(utc("2026-12-09T21:05:00Z"), now, opts)).toBe("Yesterday 9:05 PM");
  expect(formatChatTimeBreak(utc("2026-12-07T09:33:00Z"), now, opts)).toBe("Mon, Dec 7 9:33 AM");
  expect(formatChatTimeBreak(utc("2026-12-05T07:52:00Z"), now, opts)).toBe("Sat, Dec 5 7:52 AM");
  expect(formatChatTimeBreak(utc("2025-12-05T07:52:00Z"), now, opts)).toBe(
    "Fri, Dec 5, 2025 7:52 AM"
  );
  expect(formatChatTimeBreak(0, now, opts)).toBe("");
  expect(formatChatTimeBreak(Number.NaN, now, opts)).toBe("");
});

test("chatTimeBreaks marks the first run, gaps >= 1 hour, and calendar day changes", () => {
  const input = buildInput([
    {
      key: "turn:1",
      userId: "u1",
      turnId: "t1",
      childIds: ["a1"],
      times: {
        u1: { at: utc("2026-12-10T10:15:00Z") },
        a1: { at: utc("2026-12-10T10:15:10Z"), until: utc("2026-12-10T10:16:00Z") }
      }
    },
    {
      key: "turn:2",
      userId: "u2",
      turnId: "t2",
      times: { u2: { at: utc("2026-12-10T10:45:00Z") } }
    },
    {
      key: "turn:3",
      turnId: "t3",
      childIds: ["a3"],
      times: { a3: { at: utc("2026-12-10T16:08:00Z") } }
    },
    {
      key: "turn:4",
      userId: "u4",
      turnId: "t4",
      times: { u4: { at: utc("2026-12-10T23:55:00Z") } }
    },
    {
      key: "turn:5",
      userId: "u5",
      turnId: "t5",
      times: { u5: { at: utc("2026-12-11T00:05:00Z") } }
    }
  ]);

  const result = chatTimeBreaks(input, CHAT_TIME_BREAK_GAP_MS, TZ);

  expect([...result.entries()]).toEqual([
    ["turn:1", utc("2026-12-10T10:15:00Z")],
    ["turn:3", utc("2026-12-10T16:08:00Z")],
    ["turn:4", utc("2026-12-10T23:55:00Z")],
    ["turn:5", utc("2026-12-11T00:05:00Z")]
  ]);
});

test("chatTimeBreaks measures gaps from previous turn end and skips unstamped runs", () => {
  const input = buildInput([
    {
      key: "turn:long",
      userId: "u1",
      turnId: "t1",
      childIds: ["a1"],
      times: {
        u1: { at: utc("2026-12-10T10:00:00Z") },
        a1: { at: utc("2026-12-10T10:01:00Z"), until: utc("2026-12-10T11:20:00Z") }
      }
    },
    {
      key: "message:status",
      childIds: ["s1"],
      times: { s1: { at: 0 } }
    },
    {
      key: "turn:immediate",
      userId: "u2",
      turnId: "t2",
      times: { u2: { at: utc("2026-12-10T11:22:00Z") } }
    },
    {
      key: "turn:later",
      userId: "u3",
      turnId: "t3",
      times: { u3: { at: utc("2026-12-10T12:22:00Z") } }
    }
  ]);

  const result = chatTimeBreaks(input, CHAT_TIME_BREAK_GAP_MS, TZ);

  expect([...result.entries()]).toEqual([
    ["turn:long", utc("2026-12-10T10:00:00Z")],
    ["turn:later", utc("2026-12-10T12:22:00Z")]
  ]);
});

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost" });
});

afterAll(async () => {
  await GlobalRegistrator.unregister();
});

test("a time break above a row blocks surface joining and keeps the turn gap", () => {
  const makeVisible = (el: HTMLElement, parent: HTMLElement, height = 24) => {
    Object.defineProperty(el, "offsetParent", { configurable: true, get: () => parent });
    Object.defineProperty(el, "offsetHeight", { configurable: true, get: () => height });
    el.getBoundingClientRect = () => new DOMRect(0, 0, 400, height);
  };

  const row1 = document.createElement("div");
  const seg1 = document.createElement("div");
  const bubble1 = document.createElement("article");
  bubble1.setAttribute("data-chat-role", "agent");
  seg1.append(bubble1);
  row1.append(seg1);
  document.body.append(row1);
  makeVisible(row1, document.body, 40);
  makeVisible(seg1, row1, 40);
  makeVisible(bubble1, seg1, 40);

  const row2 = document.createElement("div");
  const seg2 = document.createElement("div");
  const divider = document.createElement("div");
  divider.setAttribute("data-time-break", "");
  const bubble2 = document.createElement("article");
  bubble2.setAttribute("data-chat-role", "agent");
  seg2.append(divider, bubble2);
  row2.append(seg2);
  document.body.append(row2);
  makeVisible(row2, document.body, 72);
  makeVisible(seg2, row2, 72);
  makeVisible(divider, seg2, 32);
  makeVisible(bubble2, seg2, 40);

  const edges = new Map([
    ["row:1", chatRowEdges(row1)],
    ["row:2", chatRowEdges(row2)]
  ]);
  expect(edges.get("row:1")?.bottom).toBe("bubble");
  expect(edges.get("row:2")?.top).toBeNull();

  const geometry = computeChatEntryGeometry(
    [
      { key: "row:1", gapBefore: "none" },
      { key: "row:2", gapBefore: "turn" }
    ],
    edges
  );
  expect(geometry.joinsAfter).toEqual([false, false]);
  expect(geometry.joinsBefore).toEqual([false, false]);
  expect(geometry.gapsBefore).toEqual(["none", "turn"]);

  row1.remove();
  row2.remove();
});
