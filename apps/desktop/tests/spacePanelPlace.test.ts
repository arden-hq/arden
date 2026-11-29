import { afterAll, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { getState, setState } from "@/stores";

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost" });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
});
afterAll(async () => {
  await GlobalRegistrator.unregister();
});

test("the Space panel stays open for updates inside the place it opened over", async () => {
  const { useSpacePanelPlaceMoved } = await import(
    "@/features/spaces/hooks/useSpacePanelPlaceMoved"
  );
  const seen: boolean[] = [];
  function Host({ open }: { readonly open: boolean }) {
    seen.push(useSpacePanelPlaceMoved(open));
    return null;
  }
  const root = createRoot(document.createElement("div"));
  setState({ currentSessionId: null, workspace: { panel: "memory", target: null, current: null } });
  await act(async () => root.render(createElement(Host, { open: true })));
  await act(async () => {
    const workspace = getState().workspace;
    if (workspace?.panel === "memory") setState({ workspace: { ...workspace, current: "page" } });
  });
  expect(seen.at(-1)).toBe(false);
  await act(async () => setState({ workspace: null }));
  expect(seen.at(-1)).toBe(true);
  await act(async () => root.render(createElement(Host, { open: false })));
  expect(seen.at(-1)).toBe(false);
  await act(async () => {
    setState({ currentSessionId: "chat-2" });
    root.render(createElement(Host, { open: true }));
  });
  expect(seen.at(-1)).toBe(false);
  await act(async () => root.unmount());
});
