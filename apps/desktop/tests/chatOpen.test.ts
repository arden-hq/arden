import { afterAll, beforeAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement, Fragment } from "react";
import { createRoot } from "react-dom/client";
import type { SessionListItem } from "@arden-hq/protocol/sessions";
import { getState, setState } from "@/stores";
import { selectSessionSpaceKey } from "@/stores/session-space";

const sessionsApi = { ...(await import("@/api/sessions")) };
const proposalsApi = { ...(await import("@/api/taskProposals")) };
const toastModule = { ...(await import("@/lib/toast/toast")) };
const toasts: Array<{ readonly title: string; readonly detail?: string | undefined }> = [];
const listed: Array<readonly SessionListItem[]> = [];
let lists = 0;
void mock.module("@/api/sessions", () => ({
  ...sessionsApi,
  listSessionsPageApi: async () => {
    lists += 1;
    return { sessions: listed.shift() ?? [], next: { kind: "end" } };
  }
}));
void mock.module("@/api/taskProposals", () => ({
  ...proposalsApi,
  fetchTaskProposals: () => new Promise<never>(() => {})
}));
void mock.module("@/lib/toast/toast", () => ({
  ...toastModule,
  showToast: (toast: { readonly title: string; readonly detail?: string }) =>
    void toasts.push({ title: toast.title, detail: toast.detail })
}));
afterAll(() => {
  void mock.module("@/lib/toast/toast", () => toastModule);
  void mock.module("@/api/sessions", () => sessionsApi);
  void mock.module("@/api/taskProposals", () => proposalsApi);
});
const { holdSessionRow, SessionUnavailableError } = await import("@/actions/session-roster");
const { goToNewSessionHome, switchSession } = await import("@/actions/sessions");
const { navigateToSession, openChatUnguarded } = await import("@/actions/navigation");
const { useProposalRows, useSpaceProposals } = await import("@/stores/proposals");

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost" });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
});
afterAll(async () => {
  await GlobalRegistrator.unregister();
});

const row = (sessionId: string, spaceId: string): SessionListItem => ({
  session_id: sessionId,
  public_ref: `ref-${sessionId}`,
  started_at: "2026-10-03T09:44:42.142Z",
  last_activity: "2026-10-03T09:55:28.662Z",
  name: { kind: "named", name: "Older chat" },
  message_count: 4,
  space: { kind: "space", space_id: spaceId },
  chat_model: { kind: "inherited" },
  session_type: "chat",
  origin_automation: { kind: "none" },
  parent: { kind: "none" },
  presentation: { kind: "conversation", role: "topic" },
  current_activity: { kind: "idle" },
  has_unread: false,
  run: { kind: "none" },
  checkpoint_seq: 1,
  latest_event_seq: 1,
  pending_approvals_count: 0,
  pending_connections_count: 0,
  triage: { kind: "none" },
  fork: { kind: "none" },
  thread_source: { kind: "none" },
  summary: { kind: "none" },
  agent_workspace: { kind: "none" },
  origin: "ordinary"
});

test("a chat outside the loaded roster is read in before it opens, so its Space is known", async () => {
  getState().setSessions([]);
  listed.push([row("older", "space-lab")]);
  await holdSessionRow("older");
  expect(selectSessionSpaceKey(getState(), "older")).toBe("space-lab");
  const before = lists;
  await holdSessionRow("older");
  expect(lists).toBe(before);
});

test("opening a chat the server no longer has fails instead of waiting on its Space", async () => {
  getState().setSessions([]);
  setState({ currentSessionId: null });
  listed.push([]);
  await expect(switchSession("gone")).rejects.toBeInstanceOf(SessionUnavailableError);
  expect(getState().currentSessionId).toBeNull();
});

test("every way of opening a chat by hand tells the person a gone chat is gone and never rejects", async () => {
  for (const open of [openChatUnguarded, navigateToSession]) {
    getState().setSessions([]);
    setState({ currentSessionId: null });
    toasts.length = 0;
    listed.push([]);
    await open("gone");
    expect(toasts).toEqual([
      { title: "Couldn’t open that page", detail: "That chat is no longer available." }
    ]);
    expect(getState().currentSessionId).toBeNull();
  }
});

test("a background agent's chat without a Space is held, not reported gone", async () => {
  getState().setSessions([]);
  listed.push([
    {
      ...row("agent-chat", "unused"),
      space: { kind: "none" },
      session_type: "agent",
      parent: {
        kind: "agent",
        session_id: "parent-chat",
        run_id: "run-1",
        parent_turn_id: null,
        tool_call_id: "call-1",
        step: { kind: "none" }
      }
    }
  ]);
  await holdSessionRow("agent-chat");
  expect(selectSessionSpaceKey(getState(), "agent-chat")).toBeNull();
});

test("only actions open a chat directly; UI goes through a navigation entry that reports failures", async () => {
  const offenders: string[] = [];
  for await (const file of new Bun.Glob("src/**/*.{ts,tsx}").scan(".")) {
    if (file.startsWith("src/actions/")) continue;
    if (/\bswitchSession\b/.test(await Bun.file(file).text())) offenders.push(file);
  }
  expect(offenders).toEqual([]);
});

test("a Space's proposal read starting during render writes no other component's state", async () => {
  const errors: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => void errors.push(args.map(String).join(" "));
  function Rows() {
    useProposalRows([]);
    return null;
  }
  function SpaceReader() {
    useSpaceProposals("space-render");
    return null;
  }
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(createElement(Rows)));
    await act(async () =>
      root.render(createElement(Fragment, null, createElement(Rows), createElement(SpaceReader)))
    );
    await act(async () => root.unmount());
  } finally {
    console.error = original;
  }
  expect(errors.filter((text) => text.includes("Cannot update a component"))).toEqual([]);
});

test("switching chats updates pendingSessionId immediately for the sidebar and skips superseded commits", async () => {
  const saved = getState();
  const sessionA = row("chat-a", "space-a");
  const sessionB = row("chat-b", "space-b");
  const sessionC = row("chat-c", "space-c");
  getState().setSessions([sessionA, sessionB, sessionC]);
  setState({ currentSessionId: sessionA.session_id, pendingSessionId: null });

  const first = switchSession(sessionB.session_id).catch(() => undefined);
  expect(getState().pendingSessionId).toBe(sessionB.session_id);
  expect(getState().currentSessionId).toBe(sessionA.session_id);

  const second = switchSession(sessionC.session_id).catch(() => undefined);
  expect(getState().pendingSessionId).toBe(sessionC.session_id);
  expect(getState().currentSessionId).toBe(sessionA.session_id);

  try {
    await first;
    expect(getState().currentSessionId).not.toBe(sessionB.session_id);

    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(getState().currentSessionId).toBe(sessionC.session_id);
    expect(getState().pendingSessionId).toBeNull();
  } finally {
    goToNewSessionHome();
    await second;
    setState(saved);
  }
});
