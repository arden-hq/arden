import { afterAll, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { observeChatSurfaceBoundaries } from "@/features/chat/lib/chatSurfaceBoundaries";

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost" });
});

afterAll(async () => {
  await GlobalRegistrator.unregister();
});

async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

function setVisible(element: HTMLElement, parent: HTMLElement, visible: boolean): void {
  Object.defineProperty(element, "offsetParent", {
    configurable: true,
    get: () => (visible ? parent : null)
  });
  element.style.visibility = visible ? "visible" : "hidden";
}

function createRow(
  roles: readonly {
    readonly role: "user" | "agent" | "system" | "work";
    readonly visible?: boolean;
  }[],
  { joinAbove = false, joinBelow = false } = {}
): { readonly row: HTMLDivElement; readonly surfaces: readonly HTMLDivElement[] } {
  const row = document.createElement("div");
  row.className = "chat-row";
  if (joinAbove) row.setAttribute("data-join-above", "true");
  if (joinBelow) row.setAttribute("data-join-below", "true");
  const phase = document.createElement("div");
  phase.className = "board-phase";
  row.append(phase);
  const surfaces = roles.map(({ role, visible = true }) => {
    const surface = document.createElement("div");
    surface.setAttribute("data-chat-role", role);
    phase.append(surface);
    setVisible(surface, phase, visible);
    return surface;
  });
  document.body.append(row);
  return { row, surfaces };
}

function joinStates(surfaces: readonly HTMLElement[]) {
  return surfaces.map((surface) => ({
    start: surface.hasAttribute("data-chat-join-start"),
    end: surface.hasAttribute("data-chat-join-end")
  }));
}

test("data-join-above and data-join-below mark the first and last visible filled surfaces", async () => {
  const { row, surfaces } = createRow(
    [
      { role: "work" },
      { role: "agent", visible: false },
      { role: "agent" },
      { role: "user" },
      { role: "work" }
    ],
    { joinAbove: true, joinBelow: true }
  );
  const stop = observeChatSurfaceBoundaries(row);
  await flush();
  expect(joinStates(surfaces)).toEqual([
    { start: false, end: false },
    { start: false, end: false },
    { start: true, end: false },
    { start: false, end: true },
    { start: false, end: false }
  ]);
  stop();
  row.remove();
});

test("toggling data-join-above and data-join-below updates surface join attributes", async () => {
  const { row, surfaces } = createRow([{ role: "user" }]);
  const stop = observeChatSurfaceBoundaries(row);
  await flush();
  expect(joinStates(surfaces)).toEqual([{ start: false, end: false }]);

  row.setAttribute("data-join-above", "true");
  await flush();
  expect(joinStates(surfaces)).toEqual([{ start: true, end: false }]);

  row.setAttribute("data-join-below", "true");
  await flush();
  expect(joinStates(surfaces)).toEqual([{ start: true, end: true }]);

  row.removeAttribute("data-join-above");
  row.removeAttribute("data-join-below");
  await flush();
  expect(joinStates(surfaces)).toEqual([{ start: false, end: false }]);

  stop();
  row.remove();
});

test("row edge joins compose with internal surface joins", async () => {
  const { row, surfaces } = createRow([{ role: "agent" }, { role: "agent" }], {
    joinAbove: true,
    joinBelow: true
  });
  const stop = observeChatSurfaceBoundaries(row);
  await flush();
  expect(joinStates(surfaces)).toEqual([
    { start: true, end: true },
    { start: true, end: true }
  ]);

  row.removeAttribute("data-join-above");
  await flush();
  expect(joinStates(surfaces)).toEqual([
    { start: false, end: true },
    { start: true, end: true }
  ]);

  stop();
  row.remove();
});
