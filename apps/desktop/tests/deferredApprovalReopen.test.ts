import { expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { ServerEvent } from "@arden-hq/protocol";
import type {
  HistoryResponse,
  RuntimeApprovalSnapshot,
  RuntimeConnectionSnapshot
} from "@arden-hq/protocol/chat";
import {
  applySessionDocumentEvent,
  createSessionDocument,
  createSessionStreamEvent,
  type SessionDocumentContent
} from "@/session-sync/document";
import {
  materializeSessionSyncState,
  materializeSessionSyncTransition
} from "@/session-sync/materializer";
import { createSessionSyncReducer } from "@/session-sync/stateMachine";
import { createSessionSyncState } from "@/session-sync/sessionSyncStates";
import { getState, setState } from "@/stores";

const chatApi = await import("@/api/chat");
const tasks = await import("@/stores/tasks");
const navigation = await import("@/actions/navigation");
const inboxView = await import("@/actions/inbox-view");
const posts: Array<Promise<void>> = [];
void mock.module("@/api/chat", () => ({
  ...chatApi,
  getChatHistoryApi: () => Promise.reject(new Error("no read held")),
  submitToolResult: () => posts.shift() ?? Promise.resolve(),
  submitConnectionResultApi: async () => {}
}));
void mock.module("@/actions/inbox-view", () => ({ ...inboxView, fetchInbox: async () => true }));
void mock.module("@/actions/navigation", () => ({
  ...navigation,
  navigateToSession: async (id: string) => getState().setCurrentSession(id)
}));
void mock.module("@/stores/tasks", () => ({ ...tasks, refreshTasks: async () => {} }));
const { respondToApprovalAt } = await import("@/actions/approvals");
const { applyNotchDecision } = await import("@/app/notchDecisions");

const sessionId = "owner-chat";
const route = {
  source_kind: "deferred",
  source_session_id: "automation-chat",
  basis: "automation_creator_v1"
} satisfies NonNullable<RuntimeApprovalSnapshot["decision_route"]>;

const deferredCard: RuntimeApprovalSnapshot = {
  tool_id: "write",
  source: "deferred",
  tool_name: "write_file",
  status: "pending",
  run_id: "automation-run",
  session_id: sessionId
};

function history(
  sequence: number,
  pendingApprovals: ReadonlyArray<RuntimeApprovalSnapshot>,
  pendingConnections: ReadonlyArray<RuntimeConnectionSnapshot> = []
): HistoryResponse {
  return {
    messages: [],
    active_work_tail: null,
    runtime: {
      session_id: sessionId,
      latest_event_seq: sequence,
      checkpoint_seq: sequence,
      active_run: null,
      blocking_work: false,
      pending_approvals: pendingApprovals,
      pending_connections: pendingConnections
    },
    page: { has_more_before: false, has_more_after: false },
    context_budget: {
      model: null,
      hard_limit: null,
      compaction_trigger: null,
      input_tokens: 0,
      message_count: 0
    }
  };
}

function openChat(server: ReadonlyArray<RuntimeApprovalSnapshot> = []) {
  const reduce = createSessionSyncReducer<SessionDocumentContent, ServerEvent>({
    applyEvent: applySessionDocumentEvent
  });
  let state = reduce(createSessionSyncState<SessionDocumentContent, ServerEvent>({ sessionId }), {
    type: "observer_acquired",
    sessionId,
    initialMode: "cold"
  }).state;
  let sequence = 0;
  const receiveSnapshot = (
    pendingApprovals: ReadonlyArray<RuntimeApprovalSnapshot>,
    pendingConnections: ReadonlyArray<RuntimeConnectionSnapshot> = []
  ) => {
    const snapshot = {
      sequence,
      document: createSessionDocument({
        history: history(sequence, pendingApprovals, pendingConnections),
        activeEvents: []
      })
    };
    const previous = state;
    state = reduce(previous, {
      type: "snapshot_received",
      sessionId,
      generation: previous.generation,
      snapshot
    }).state;
    materializeSessionSyncTransition({
      sessionId,
      generation: previous.generation,
      frame: { type: "snapshot", snapshot },
      previous,
      current: state
    });
  };
  getState().setCurrentSession(sessionId);
  receiveSnapshot(server);
  return {
    send(payload: ServerEvent) {
      const event = createSessionStreamEvent({
        sessionId,
        event: { ...payload, session_id: sessionId, seq: ++sequence }
      });
      const previous = state;
      state = reduce(previous, {
        type: "event_received",
        sessionId,
        generation: previous.generation,
        event
      }).state;
      materializeSessionSyncTransition({
        sessionId,
        generation: previous.generation,
        frame: { type: "event", event },
        previous,
        current: state
      });
    },
    reopen() {
      getState().setCurrentSession("another-chat");
      getState().setCurrentSession(sessionId);
      materializeSessionSyncState(state);
    },
    closeAndReopen({ server }: { server: ReadonlyArray<RuntimeApprovalSnapshot> }) {
      const closed = reduce(state, { type: "observer_released", sessionId }).state;
      state = reduce(closed, { type: "observer_acquired", sessionId, initialMode: "incremental" }).state;
      getState().setCurrentSession("another-chat");
      getState().setCurrentSession(sessionId);
      materializeSessionSyncState(state);
      sequence += 1;
      receiveSnapshot(server);
    },
    snapshotWhileAway({
      server,
      connections = []
    }: {
      server: ReadonlyArray<RuntimeApprovalSnapshot>;
      connections?: ReadonlyArray<RuntimeConnectionSnapshot>;
    }) {
      const closed = reduce(state, { type: "observer_released", sessionId }).state;
      state = reduce(closed, { type: "observer_acquired", sessionId, initialMode: "incremental" }).state;
      sequence += 1;
      receiveSnapshot(server, connections);
    }
  };
}

async function inChat(
  body: (chat: ReturnType<typeof openChat>) => void | Promise<void>,
  { server = [] }: { server?: ReadonlyArray<RuntimeApprovalSnapshot> } = {}
): Promise<void> {
  GlobalRegistrator.register({ url: "http://localhost" });
  const saved = getState();
  try {
    await body(openChat(server));
  } finally {
    setState(saved);
    await GlobalRegistrator.unregister();
  }
}

const deferredAsk: ServerEvent = {
  type: "approval_needed",
  tool_id: "write",
  name: "write_file",
  run_id: "automation-run",
  decision_route: route
};

const deferredConnection: ServerEvent = {
  type: "connection_needed",
  run_id: "automation-run",
  tool_id: "send",
  integration_id: "gmail",
  connection_id: "gmail-work",
  label: "Gmail",
  reason: "auth_required",
  detail: "Connect Gmail to send this.",
  capability: "send_email",
  action: "oauth",
  settings_tab: "connections",
  required_scopes: [],
  source: "recovery",
  decision_route: route
};

const cardKeys = () =>
  getState().pendingApprovals.map((card) => [card.runId, card.toolId, card.source]);

test("a card another chat sent stays after the chat is opened again", async () => {
  await inChat((chat) => {
    chat.send(deferredAsk);
    const cards = getState().pendingApprovals;
    expect(cardKeys()).toEqual([["automation-run", "write", "deferred"]]);
    chat.reopen();
    expect(getState().pendingApprovals).toEqual(cards);
  });
});

test("a connection request another chat sent stays after the chat is opened again", async () => {
  await inChat((chat) => {
    chat.send(deferredConnection);
    const requests = getState().pendingConnections;
    expect(requests.map((request) => [request.runId, request.decisionDelivery])).toEqual([
      ["automation-run", "deferred"]
    ]);
    chat.reopen();
    expect(getState().pendingConnections).toEqual(requests);
  });
});

test("a sent card that was answered stays gone after the chat is opened again", async () => {
  await inChat((chat) => {
    chat.send(deferredAsk);
    chat.send({
      type: "approval_resolved",
      run_id: "automation-run",
      tool_id: "write",
      approved: true,
      decision_route: route
    });
    expect(getState().pendingApprovals).toEqual([]);
    chat.reopen();
    expect(getState().pendingApprovals).toEqual([]);
  });
});

test("a card of this chat's finished run does not come back when the chat is opened again", async () => {
  await inChat((chat) => {
    chat.send({ type: "RUN_STARTED", run_id: "run", turn_id: "turn", timestamp: 1 });
    chat.send({ type: "approval_needed", tool_id: "write", name: "write_file", run_id: "run" });
    expect(getState().pendingApprovals).toHaveLength(1);
    chat.send({ type: "RUN_FINISHED", run_id: "run", turn_id: "turn", timestamp: 2 });
    chat.send({ type: "approval_resolved", run_id: "run", tool_id: "write", approved: false });
    expect(getState().pendingApprovals).toEqual([]);
    chat.reopen();
    expect(getState().pendingApprovals).toEqual([]);
  });
});

test("a sent connection request that was answered stays gone after the chat is opened again", async () => {
  await inChat((chat) => {
    chat.send(deferredConnection);
    chat.send({
      type: "connection_resolved",
      run_id: "automation-run",
      tool_id: "send",
      connection_id: "gmail-work",
      approved: true,
      decision_route: route
    });
    expect(getState().pendingConnections).toEqual([]);
    chat.reopen();
    expect(getState().pendingConnections).toEqual([]);
  });
});

test("after the chat was closed, the Mac's snapshot decides which sent cards show", async () => {
  await inChat((chat) => {
    chat.send(deferredAsk);
    chat.closeAndReopen({ server: [] });
    expect(getState().pendingApprovals).toEqual([]);
  });
  await inChat((chat) => {
    chat.send(deferredAsk);
    chat.closeAndReopen({ server: [deferredCard] });
    expect(cardKeys()).toEqual([["automation-run", "write", "deferred"]]);
  });
});

const answerRetry: ServerEvent = {
  type: "final_text_superseded",
  run_id: "owner-run",
  message_ids: [],
  state: "retrying"
};

const declined: ServerEvent = {
  type: "approval_resolved",
  run_id: "automation-run",
  tool_id: "write",
  approved: false,
  decision_route: route
};

test("a sent card declined here stays gone when the chat redraws before the Mac says it was answered", async () => {
  await inChat(async (chat) => {
    chat.send(deferredAsk);
    await respondToApprovalAt({ runId: "automation-run", toolId: "write" }, false);
    expect(getState().pendingApprovals).toEqual([]);
    chat.send(answerRetry);
    expect(getState().pendingApprovals).toEqual([]);
    chat.send(declined);
    expect(getState().pendingApprovals).toEqual([]);
  });
  await inChat(
    async (chat) => {
      await respondToApprovalAt({ runId: "automation-run", toolId: "write" }, false);
      expect(getState().pendingApprovals).toEqual([]);
      chat.send(answerRetry);
      expect(getState().pendingApprovals).toEqual([]);
    },
    { server: [deferredCard] }
  );
});

test("a card asked again after the Mac said the first was answered shows", async () => {
  await inChat(async (chat) => {
    chat.send(deferredAsk);
    await respondToApprovalAt({ runId: "automation-run", toolId: "write" }, false);
    chat.send(declined);
    chat.send(deferredAsk);
    expect(cardKeys()).toEqual([["automation-run", "write", "deferred"]]);
    chat.send(answerRetry);
    expect(cardKeys()).toEqual([["automation-run", "write", "deferred"]]);
  });
});

function heldPost() {
  let settle: (failure?: Error) => void = () => {};
  const post = new Promise<void>((resolve, reject) => {
    settle = (failure) => (failure === undefined ? resolve() : reject(failure));
  });
  posts.push(post);
  return settle;
}

const address = { runId: "automation-run", toolId: "write" };

test("a failed answer leaves the card, and a second answer that succeeds removes it", async () => {
  await inChat(async (chat) => {
    chat.send(deferredAsk);
    const first = heldPost();
    const firstAnswer = respondToApprovalAt(address, false).catch(() => "failed");
    const second = heldPost();
    const secondAnswer = respondToApprovalAt(address, false);
    first(new Error("offline"));
    expect(await firstAnswer).toBe("failed");
    expect(cardKeys()).toEqual([["automation-run", "write", "deferred"]]);
    second();
    await secondAnswer;
    expect(getState().pendingApprovals).toEqual([]);
    chat.send(answerRetry);
    expect(getState().pendingApprovals).toEqual([]);
  });
});

const notch = (phase: string, attempt: string) => ({
  phase,
  attempt,
  runId: "automation-run",
  toolId: "write",
  sessionId
});

test("a card answered in the notch leaves the chat and stays gone on a redraw", async () => {
  await inChat((chat) => {
    chat.send(deferredAsk);
    applyNotchDecision(notch("start", "notch-1"));
    expect(cardKeys()).toEqual([["automation-run", "write", "deferred"]]);
    applyNotchDecision(notch("answered", "notch-1"));
    expect(getState().pendingApprovals).toEqual([]);
    chat.send(answerRetry);
    expect(getState().pendingApprovals).toEqual([]);
  });
});

const verifyOutcome =
  "This state-changing tool may have completed before the interruption. Confirm whether it completed; Arden will not run it again automatically.";
const nestedRoute = {
  source_kind: "run",
  source_session_id: "child-chat",
  basis: "agent_delegation_v1"
} satisfies NonNullable<RuntimeApprovalSnapshot["decision_route"]>;
const nestedShown = () =>
  getState().pendingApprovals.map((card) => [card.runId, card.action, card.sessionId]);

test("a nested agent's live card stays while the viewing chat's own run starts and ends, and the chat's own card goes with its run", async () => {
  await inChat(async (chat) => {
    chat.send({
      type: "approval_needed",
      tool_id: "write",
      name: "file_write",
      run_id: "child-run",
      action: "verify_outcome",
      scope: "state_change",
      content_preview: verifyOutcome,
      decision_route: nestedRoute
    });
    chat.send({ type: "RUN_STARTED", run_id: "owner-run", turn_id: "turn", timestamp: 1 });
    chat.send({ type: "approval_needed", tool_id: "edit", name: "file_write", run_id: "owner-run" });
    chat.send({ type: "RUN_FINISHED", run_id: "owner-run", turn_id: "turn", timestamp: 2 });
    chat.send({ type: "approval_resolved", run_id: "owner-run", tool_id: "edit", approved: false });
    expect(nestedShown()).toEqual([["child-run", "verify_outcome", "child-chat"]]);
    chat.reopen();
    expect(nestedShown()).toEqual([["child-run", "verify_outcome", "child-chat"]]);
  });
});
