import { afterAll, beforeAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { ChatSearchResponse } from "@arden-hq/protocol/sessions";

const sessionsApi = { ...(await import("@/api/sessions")) };
const asked: string[] = [];
const response: ChatSearchResponse = {
  chats: [
    {
      session_id: "by-message",
      session_name: { kind: "named", name: "Trip" },
      name_ranges: [],
      last_activity: "2026-11-20T10:00:00.000Z",
      match: "message",
      hit: {
        message_id: "m1",
        snippet: "book the ferry",
        ranges: [[9, 14]],
        created_at: "2026-11-20T09:00:00.000Z"
      }
    },
    {
      session_id: "by-name",
      session_name: { kind: "named", name: "Ferry times" },
      name_ranges: [[0, 5]],
      last_activity: "2026-11-21T10:00:00.000Z",
      match: "name",
      preview: { kind: "none" }
    }
  ],
  has_more: true
};
void mock.module("@/api/sessions", () => ({
  ...sessionsApi,
  searchChatsApi: async (query: string) => {
    asked.push(query);
    return response;
  }
}));
afterAll(() => {
  void mock.module("@/api/sessions", () => sessionsApi);
});
const { useChatSearch } = await import("@/hooks/useChatSearch");

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost" });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
});
afterAll(async () => {
  await GlobalRegistrator.unregister();
});

type Seen = ReturnType<typeof useChatSearch>;

function mount(): {
  readonly show: (query: string, on: boolean) => Promise<void>;
  readonly seen: () => Seen | undefined;
  readonly root: Root;
} {
  let last: Seen | undefined;
  const Probe = ({ query, on }: { readonly query: string; readonly on: boolean }) => {
    last = useChatSearch(query, on);
    return null;
  };
  const root = createRoot(document.createElement("div"));
  return {
    root,
    seen: () => last,
    show: async (query, on) => {
      await act(async () => root.render(createElement(Probe, { query, on })));
    }
  };
}

const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 200));
  });

test("message hits arrive after the pause; chat-name matches come back as titles", async () => {
  asked.length = 0;
  const probe = mount();
  await probe.show("  ferry ", true);
  expect(probe.seen()?.status).toBe("searching");
  await settle();
  expect(asked).toEqual(["ferry"]);
  expect(probe.seen()?.status).toBe("done");
  expect(probe.seen()?.hits.map((chat) => chat.session_id)).toEqual(["by-message"]);
  expect(probe.seen()?.titles.map((chat) => chat.session_id)).toEqual(["by-name"]);
  expect(probe.seen()?.more).toBe(true);
  await act(async () => probe.root.unmount());
});

test("a short query or a closed search asks nothing", async () => {
  asked.length = 0;
  const probe = mount();
  await probe.show("f", true);
  await settle();
  expect(probe.seen()).toEqual({ status: "idle", hits: [], titles: [], more: false });
  await probe.show("ferry", false);
  await settle();
  expect(asked).toEqual([]);
  expect(probe.seen()?.status).toBe("idle");
  await act(async () => probe.root.unmount());
});

test("results of an earlier query are not shown for the next one", async () => {
  const probe = mount();
  await probe.show("ferry", true);
  await settle();
  expect(probe.seen()?.hits.length).toBe(1);
  await probe.show("ferrys", true);
  expect(probe.seen()?.status).toBe("searching");
  expect(probe.seen()?.hits).toEqual([]);
  expect(probe.seen()?.titles).toEqual([]);
  await act(async () => probe.root.unmount());
});

test("hits and titles keep stable array references across re-renders", async () => {
  const probe = mount();
  await probe.show("ferry", true);
  await settle();
  const first = probe.seen();
  await probe.show("ferry", true);
  const second = probe.seen();
  expect(second?.hits).toBe(first?.hits);
  expect(second?.titles).toBe(first?.titles);
  await act(async () => probe.root.unmount());
});
