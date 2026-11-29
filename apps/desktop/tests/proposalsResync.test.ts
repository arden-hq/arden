import { afterAll, beforeAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";

const proposalsApi = { ...(await import("@/api/taskProposals")) };
const asked: Array<{ readonly spaceId?: string }> = [];
void mock.module("@/api/taskProposals", () => ({
  ...proposalsApi,
  fetchTaskProposals: async (scope: { readonly spaceId?: string }) => {
    asked.push(scope);
    return { proposals: [] };
  }
}));
afterAll(() => {
  void mock.module("@/api/taskProposals", () => proposalsApi);
});
const { resyncProposals, useSpaceProposals } = await import("@/stores/proposals");
const { queryClient } = await import("@/lib/data/queryClient");

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost" });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
});
afterAll(async () => {
  await GlobalRegistrator.unregister();
});

test("a chat outside a Space leaves no proposal list for a resync to read", async () => {
  function Reader() {
    useSpaceProposals(null);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(createElement(Reader)));
  const keys = queryClient
    .getQueryCache()
    .findAll({ queryKey: ["proposals"] })
    .map((query) => query.queryKey[1]);
  expect(keys.some((key) => typeof key === "string" && key.length <= "space:".length)).toBe(false);
  expect(await resyncProposals()).toBe(true);
  expect(asked.filter((scope) => scope.spaceId === "")).toEqual([]);
  await act(async () => root.unmount());
});
