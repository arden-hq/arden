import { afterAll, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import {
  SPACE_CONVERSATION,
  SPACE_INSTRUCTIONS,
  SPACE_PAGE,
  SPACE_PROACTIVITY,
  type SpaceDetail
} from "@arden-hq/protocol/spaces";
import { PAGE_NEXT, type SpaceWorkPage } from "@arden-hq/protocol/spaces/work";
import { LOAD_PHASE, type RemotePhase } from "@/lib/data/loadView";

const makeDetail = (openTasks: number, tasks: number = openTasks): SpaceDetail => ({
  key: "space-1",
  space_ref: "space-1",
  title: "Project Alpha",
  page: { kind: SPACE_PAGE.unbound },
  instructions: { kind: SPACE_INSTRUCTIONS.unwritten },
  inference: { enabled: true },
  proactivity: SPACE_PROACTIVITY.prepare,
  conversation: { kind: SPACE_CONVERSATION.unopened },
  counts: { open_tasks: openTasks, tasks, chats: 2 }
});

const emptyPage: SpaceWorkPage = {
  items: [],
  events: [],
  comments: [],
  attachments: [],
  runs: [],
  results: [],
  approvals: [],
  next: { kind: PAGE_NEXT.end }
};

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost" });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
});

afterAll(async () => {
  await GlobalRegistrator.unregister();
});

async function renderSection(props: {
  detail: SpaceDetail;
  page: SpaceWorkPage | null;
  phase: RemotePhase;
  retry?: () => void;
}) {
  const { SpaceTasksSection } = await import("@/features/spaces/components/SpacePeekWork");
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      createElement(SpaceTasksSection, {
        detail: props.detail,
        page: props.page,
        phase: props.phase,
        retry: props.retry ?? (() => undefined),
        mutable: true,
        onClose: () => undefined
      })
    );
  });
  return {
    container,
    unmount: async () => {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    }
  };
}

test("SpaceTasksSection renders skeleton loading state without bare loading text or false empty copy when page is absent", async () => {
  const zero = await renderSection({
    detail: makeDetail(0, 0),
    page: null,
    phase: LOAD_PHASE.loading
  });
  try {
    expect(zero.container.querySelector('[role="status"]')?.textContent).toContain("Loading Tasks");
    expect(zero.container.querySelectorAll(".skeleton").length).toBeGreaterThan(0);
    expect(zero.container.textContent).not.toContain("Loading Tasks…");
    expect(zero.container.textContent).not.toContain("No Tasks in this Space");
    expect(zero.container.querySelector("section")).not.toBeNull();
  } finally {
    await zero.unmount();
  }

  const settledOnly = await renderSection({
    detail: makeDetail(0, 3),
    page: null,
    phase: LOAD_PHASE.loading
  });
  try {
    expect(settledOnly.container.querySelector('[role="status"]')?.textContent).toContain(
      "Loading Tasks"
    );
    expect(settledOnly.container.querySelectorAll(".skeleton").length).toBeGreaterThan(0);
    expect(settledOnly.container.textContent).not.toContain("No Tasks in this Space");
    expect(settledOnly.container.querySelector(".space-editorial-rows")).not.toBeNull();
  } finally {
    await settledOnly.unmount();
  }
});

test("SpaceTasksSection renders error state with working retry when page fails to load", async () => {
  let retried = 0;
  const view = await renderSection({
    detail: makeDetail(2),
    page: null,
    phase: LOAD_PHASE.error,
    retry: () => {
      retried += 1;
    }
  });
  try {
    expect(view.container.textContent).toContain("Couldn’t load Tasks.");
    expect(view.container.textContent).not.toContain("No Tasks in this Space");
    const retryButton = [...view.container.querySelectorAll("button")].find((button) =>
      /try again|retry/i.test(button.textContent ?? "")
    );
    expect(retryButton).toBeDefined();
    await act(async () => {
      retryButton?.click();
    });
    expect(retried).toBe(1);
  } finally {
    await view.unmount();
  }
});

test("SpaceTasksSection renders empty state only after a successful empty page response", async () => {
  const view = await renderSection({
    detail: makeDetail(0),
    page: emptyPage,
    phase: LOAD_PHASE.ready
  });
  try {
    expect(view.container.textContent).toContain("No Tasks in this Space");
  } finally {
    await view.unmount();
  }
});
