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
import { createSessionSyncReducer, createSessionSyncState } from "@/session-sync/stateMachine";
import { getState, setState } from "@/stores";
import { connectionAddress } from "@/stores/decision-receipts";

const chatApi = await import("@/api/chat");
const tasks = await import("@/stores/tasks");
const navigation = await import("@/actions/navigation");
const inboxView = await import("@/actions/inbox-view");
let postArrived: Promise<void> = Promise.resolve();
const posts: Array<Promise<void>> = [];
let resumed: Awaited<ReturnType<typeof chatApi.resumeConnectionsApi>>["resumed"] = [];
let resumeArrived: Promise<void> = Promise.resolve();
const historyReads: Array<() => Promise<HistoryResponse>> = [];
void mock.module("@/api/chat", () => ({
  ...chatApi,
  getChatHistoryApi: () => historyReads.shift()?.() ?? Promise.reject(new Error("no read held")),
  submitToolResult: () => posts.shift() ?? postArrived,
  submitConnectionResultApi: async () => {},
  resumeConnectionsApi: async () => {
    await resumeArrived;
    return { resumed };
  }
}));
void mock.module("@/actions/inbox-view", () => ({ ...inboxView, fetchInbox: async () => true }));
void mock.module("@/actions/navigation", () => ({
  ...navigation,
  navigateToSession: async (id: string) => getState().setCurrentSession(id)
}));
void mock.module("@/stores/tasks", () => ({ ...tasks, refreshTasks: async () => {} }));
const { respondToApprovalAt } = await import("@/actions/approvals");
const { applyNotchDecision } = await import("@/app/notchDecisions");
const { resolveConnection, resumePausedConnections } = await import("@/actions/connections");
const { openRunApprovalAt, reconcileVisibleDecisions } = await import("@/actions/run-approvals");
const { notchDecisionHandlers } = await import("../electron/notch-decisions.cjs");
const freshStore = getState();

const sessionId = "owner-chat";
const route = {
  source_kind: "deferred",
  source_session_id: "automation-chat",
  basis: "automation_creator_v1"
} as const;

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

test("a card the Mac already listed and then sent again shows once after the chat is opened again", async () => {
  await inChat(
    (chat) => {
      expect(cardKeys()).toEqual([["automation-run", "write", "deferred"]]);
      chat.send(deferredAsk);
      chat.reopen();
      expect(cardKeys()).toEqual([["automation-run", "write", "deferred"]]);
    },
    { server: [deferredCard] }
  );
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
});

test("a card the Mac listed and declined here stays gone when the chat redraws before the Mac says so", async () => {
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

test("a card asked again after the Mac said it was answered before the reply came back shows", async () => {
  await inChat(async (chat) => {
    chat.send(deferredAsk);
    let arrive = () => {};
    postArrived = new Promise((resolve) => {
      arrive = resolve;
    });
    const answering = respondToApprovalAt({ runId: "automation-run", toolId: "write" }, false);
    chat.send(declined);
    arrive();
    await answering;
    postArrived = Promise.resolve();
    expect(getState().pendingApprovals).toEqual([]);
    chat.send(deferredAsk);
    expect(cardKeys()).toEqual([["automation-run", "write", "deferred"]]);
    chat.send(answerRetry);
    expect(cardKeys()).toEqual([["automation-run", "write", "deferred"]]);
  });
});

test("a card asked again before the Mac said the first was answered shows", async () => {
  await inChat(async (chat) => {
    chat.send(deferredAsk);
    await respondToApprovalAt({ runId: "automation-run", toolId: "write" }, false);
    chat.send(deferredAsk);
    expect(cardKeys()).toEqual([["automation-run", "write", "deferred"]]);
    chat.send(answerRetry);
    expect(cardKeys()).toEqual([["automation-run", "write", "deferred"]]);
  });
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

test("a card the Mac asks again and lists only in a fresh snapshot shows", async () => {
  await inChat(async (chat) => {
    chat.send(deferredAsk);
    await respondToApprovalAt({ runId: "automation-run", toolId: "write" }, false);
    chat.closeAndReopen({ server: [deferredCard] });
    expect(cardKeys()).toEqual([["automation-run", "write", "deferred"]]);
  });
});

test("a card asked again while the reply was on its way stays when the reply arrives", async () => {
  await inChat(async (chat) => {
    chat.send(deferredAsk);
    let arrive = () => {};
    postArrived = new Promise((resolve) => {
      arrive = resolve;
    });
    const answering = respondToApprovalAt({ runId: "automation-run", toolId: "write" }, false);
    chat.send(declined);
    chat.send(deferredAsk);
    arrive();
    await answering;
    postArrived = Promise.resolve();
    expect(cardKeys()).toEqual([["automation-run", "write", "deferred"]]);
    chat.send(answerRetry);
    expect(cardKeys()).toEqual([["automation-run", "write", "deferred"]]);
  });
});

test("a card answered while another chat was open does not come back from the cache", async () => {
  await inChat(async (chat) => {
    chat.send(deferredAsk);
    getState().setCurrentSession("another-chat");
    await respondToApprovalAt({ runId: "automation-run", toolId: "write" }, false);
    getState().setCurrentSession(sessionId);
    expect(getState().pendingApprovals).toEqual([]);
  });
});

test("a connection request declined here stays gone when the chat redraws before the Mac says so", async () => {
  await inChat(async (chat) => {
    chat.send(deferredConnection);
    const [request] = getState().pendingConnections;
    if (request === undefined) throw new Error("no connection request");
    await resolveConnection(request, false);
    expect(getState().pendingConnections).toEqual([]);
    chat.send(answerRetry);
    expect(getState().pendingConnections).toEqual([]);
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

const nothingAsked = { pendingApprovals: [], pendingConnections: [], listed: [] };

test("a fresh snapshot that lists the card before the reply keeps it", async () => {
  await inChat(async (chat) => {
    chat.send(deferredAsk);
    const reply = heldPost();
    const answering = respondToApprovalAt(address, false);
    chat.closeAndReopen({ server: [deferredCard] });
    reply();
    await answering;
    expect(cardKeys()).toEqual([["automation-run", "write", "deferred"]]);
    chat.send(declined);
    expect(getState().pendingApprovals).toEqual([]);
  });
});

test("a redraw while the answer is on its way does not lose it", async () => {
  await inChat(async (chat) => {
    chat.send(deferredAsk);
    const reply = heldPost();
    const answering = respondToApprovalAt(address, false);
    chat.send(answerRetry);
    reply();
    await answering;
    expect(getState().pendingApprovals).toEqual([]);
    chat.send(answerRetry);
    expect(getState().pendingApprovals).toEqual([]);
  });
});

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

test("a failed answer leaves the card through a redraw", async () => {
  await inChat(async (chat) => {
    chat.send(deferredAsk);
    const reply = heldPost();
    const answering = respondToApprovalAt(address, false).catch(() => "failed");
    reply(new Error("offline"));
    expect(await answering).toBe("failed");
    chat.send(answerRetry);
    expect(cardKeys()).toEqual([["automation-run", "write", "deferred"]]);
  });
});

test("a resumed connection request stays gone when another chat gets a fresh snapshot", async () => {
  await inChat(async (chat) => {
    chat.send(deferredConnection);
    resumed = [{ run_id: "automation-run", tool_id: "send", connection_id: "gmail-work" }];
    await resumePausedConnections();
    resumed = [];
    getState().forgetAnsweredDecisions("another-chat", nothingAsked);
    chat.send(answerRetry);
    expect(getState().pendingConnections).toEqual([]);
  });
});

test("a resumed request no chat here shows leaves nothing that could hide it later", async () => {
  await inChat(async () => {
    resumed = [{ run_id: "other-run", tool_id: "fetch", connection_id: "drive" }];
    await resumePausedConnections();
    resumed = [];
    expect(getState().decisionReceipts).toEqual([]);
  });
});

test("a card answered from another chat stays gone from the cache after its chat's fresh snapshot", async () => {
  await inChat(async (chat) => {
    chat.send(deferredAsk);
    getState().setCurrentSession("another-chat");
    await respondToApprovalAt(address, false);
    getState().forgetAnsweredDecisions(sessionId, nothingAsked);
    getState().setCurrentSession(sessionId);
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

test("a notch answer that failed, or an old one, leaves the card and a newer answer alone", async () => {
  await inChat(async (chat) => {
    chat.send(deferredAsk);
    applyNotchDecision(notch("start", "notch-1"));
    applyNotchDecision(notch("failed", "notch-1"));
    chat.send(answerRetry);
    expect(cardKeys()).toEqual([["automation-run", "write", "deferred"]]);

    applyNotchDecision(notch("start", "notch-2"));
    const reply = heldPost();
    const answering = respondToApprovalAt(address, false);
    applyNotchDecision(notch("answered", "notch-2"));
    reply();
    await answering;
    expect(getState().pendingApprovals).toEqual([]);
    applyNotchDecision({ phase: "answered", runId: "automation-run" });
    applyNotchDecision("answered");
    expect(getState().pendingApprovals).toEqual([]);
  });
});

const childCard: RuntimeApprovalSnapshot = { ...deferredCard, session_id: "child-chat" };

test("a child's card answered from this chat shows again when this chat's fresh snapshot asks again", async () => {
  await inChat(
    async (chat) => {
      await respondToApprovalAt(address, false);
      expect(getState().pendingApprovals).toEqual([]);
      chat.closeAndReopen({ server: [childCard] });
      expect(cardKeys()).toEqual([["automation-run", "write", "deferred"]]);
    },
    { server: [childCard] }
  );
});

test("a connection request asked again while sign-in resume was on its way stays", async () => {
  await inChat(async (chat) => {
    chat.send(deferredConnection);
    let arrive = () => {};
    resumeArrived = new Promise((resolve) => {
      arrive = resolve;
    });
    resumed = [{ run_id: "automation-run", tool_id: "send", connection_id: "gmail-work" }];
    const resuming = resumePausedConnections();
    chat.send(deferredConnection);
    arrive();
    await resuming;
    resumeArrived = Promise.resolve();
    resumed = [];
    expect(getState().pendingConnections.map((request) => request.connectionId)).toEqual([
      "gmail-work"
    ]);
  });
});

test("a first answer that succeeds keeps the card gone when a second one fails", async () => {
  await inChat(async (chat) => {
    chat.send(deferredAsk);
    const first = heldPost();
    const firstAnswer = respondToApprovalAt(address, false);
    const second = heldPost();
    const secondAnswer = respondToApprovalAt(address, false).catch(() => "failed");
    first();
    await firstAnswer;
    expect(getState().pendingApprovals).toEqual([]);
    second(new Error("offline"));
    expect(await secondAnswer).toBe("failed");
    chat.send(answerRetry);
    expect(getState().pendingApprovals).toEqual([]);
  });
});

test("a card settled while its chat was in the background does not come back from the cache", async () => {
  await inChat(async (chat) => {
    chat.send(deferredAsk);
    getState().setCurrentSession("another-chat");
    const reply = heldPost();
    const answering = respondToApprovalAt(address, false);
    chat.snapshotWhileAway({ server: [] });
    reply();
    await answering;
    getState().setCurrentSession(sessionId);
    expect(getState().pendingApprovals).toEqual([]);
  });
});

const gmailWork = { run_id: "automation-run", tool_id: "send", connection_id: "gmail-work" };

const gmailListed = (detail: string): RuntimeConnectionSnapshot => ({
  ...gmailWork,
  session_id: "automation-chat",
  decision_delivery: "deferred",
  integration_id: "gmail",
  label: "Gmail",
  reason: "auth_required",
  detail,
  capability: "send_email",
  action: "oauth",
  settings_tab: "connections",
  required_scopes: [],
  source: "recovery"
});

function heldResume() {
  let arrive: (failure?: Error) => void = () => {};
  resumeArrived = new Promise((resolve, reject) => {
    arrive = (failure) => (failure === undefined ? resolve() : reject(failure));
  });
  return (failure?: Error) => {
    arrive(failure);
    resumeArrived = Promise.resolve();
  };
}

const requestDetails = () =>
  getState().pendingConnections.map((request) => [request.connectionId, request.detail]);

test("a connection request resumed while the chat redraws leaves the chat", async () => {
  await inChat(async (chat) => {
    chat.send(deferredConnection);
    const arrive = heldResume();
    resumed = [gmailWork];
    const resuming = resumePausedConnections();
    chat.send(answerRetry);
    arrive();
    await resuming;
    resumed = [];
    expect(getState().pendingConnections).toEqual([]);
    chat.send(answerRetry);
    expect(getState().pendingConnections).toEqual([]);
  });
});

test("a connection request a background snapshot lists while resume is on its way shows on return", async () => {
  await inChat(async (chat) => {
    chat.send(deferredConnection);
    const arrive = heldResume();
    resumed = [gmailWork];
    const resuming = resumePausedConnections();
    getState().setCurrentSession("another-chat");
    chat.snapshotWhileAway({ server: [], connections: [gmailListed("Gmail asks again.")] });
    arrive();
    await resuming;
    resumed = [];
    getState().setCurrentSession(sessionId);
    expect(requestDetails()).toEqual([["gmail-work", "Gmail asks again."]]);
  });
});

test("a background snapshot adds and refreshes the connection requests a chat shows on return", async () => {
  await inChat(async (chat) => {
    getState().setCurrentSession("another-chat");
    chat.snapshotWhileAway({ server: [], connections: [gmailListed("Connect Gmail.")] });
    getState().setCurrentSession(sessionId);
    expect(requestDetails()).toEqual([["gmail-work", "Connect Gmail."]]);
    getState().setCurrentSession("another-chat");
    chat.snapshotWhileAway({ server: [], connections: [gmailListed("Gmail sign-in expired.")] });
    getState().setCurrentSession(sessionId);
    expect(requestDetails()).toEqual([["gmail-work", "Gmail sign-in expired."]]);
  });
});

test("a resume that fails, or does not name a request, leaves the request asked", async () => {
  await inChat(async (chat) => {
    chat.send(deferredConnection);
    const arrive = heldResume();
    const failing = resumePausedConnections().catch(() => "failed");
    arrive(new Error("offline"));
    expect(await failing).toBe("failed");
    resumed = [];
    await resumePausedConnections();
    expect(getState().decisionReceipts).toEqual([]);
    chat.send(answerRetry);
    expect(requestDetails()).toEqual([["gmail-work", "Connect Gmail to send this."]]);
  });
});

const connectionIds = () => getState().pendingConnections.map((request) => request.connectionId);

test("a connection request asked again live in a chat followed in the background stays after resume and reopen", async () => {
  await inChat(async (chat) => {
    chat.send(deferredConnection);
    const arrive = heldResume();
    resumed = [gmailWork];
    const resuming = resumePausedConnections();
    getState().setCurrentSession("another-chat");
    chat.send(deferredConnection);
    arrive();
    await resuming;
    resumed = [];
    chat.reopen();
    expect(connectionIds()).toEqual(["gmail-work"]);
  });
});

test("a replayed request in a background chat does not cancel the resume, and a live one leaves other answers alone", async () => {
  await inChat(async (chat) => {
    chat.send(deferredConnection);
    chat.send(deferredAsk);
    const arrive = heldResume();
    resumed = [gmailWork];
    const resuming = resumePausedConnections();
    const reply = heldPost();
    const answering = respondToApprovalAt(address, false);
    getState().setCurrentSession("another-chat");
    chat.send({ ...deferredConnection, replay: true });
    arrive();
    await resuming;
    resumed = [];
    chat.send({ ...deferredConnection, connection_id: "drive" });
    reply();
    await answering;
    chat.reopen();
    expect(connectionIds()).toEqual(["drive"]);
    expect(getState().pendingApprovals).toEqual([]);
  });
});

class MainPage {
  constructor(readonly hear: (value: unknown) => void) {}
  readonly listeners = new Map<string, Array<(...args: unknown[]) => void>>();
  on(name: string, listener: (...args: unknown[]) => void) {
    this.listeners.set(name, [...(this.listeners.get(name) ?? []), listener]);
  }
  emit(name: string, ...args: unknown[]) {
    for (const listener of this.listeners.get(name) ?? []) listener(...args);
  }
  send(_channel: string, value: unknown) {
    this.hear(value);
  }
}

test.each([
  ["after", false],
  ["before", true]
] as const)(
  "a notch answer whose start reached the page before it reloaded settles in the reloaded page (it ends %s the page listens)",
  async (_when, endsFirst) => {
  await inChat(async () => {
    const notchPage = {};
    const page = new MainPage(applyNotchDecision);
    const main = { webContents: page, isDestroyed: () => false };
    const relay = notchDecisionHandlers({
      notchContents: () => notchPage,
      getMainWindow: () => main
    });
    const decide = (phase: string) =>
      relay.decide({ sender: notchPage }, { ...notch(phase, "notch-1") });
    relay.listening({ sender: page });
    decide("start");
    page.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
    setState(freshStore);
    const reloaded = openChat([deferredCard]);
    expect(cardKeys()).toEqual([["automation-run", "write", "deferred"]]);
    if (endsFirst) decide("answered");
    relay.listening({ sender: page });
    if (!endsFirst) decide("answered");
    expect(getState().pendingApprovals).toEqual([]);
    reloaded.reopen();
    expect(getState().pendingApprovals).toEqual([]);
    reloaded.send(deferredAsk);
    expect(cardKeys()).toEqual([["automation-run", "write", "deferred"]]);
  });
  }
);

const firstAskedAt = "2026-11-22T01:00:00.000Z";
const askedAgainAt = "2026-11-22T01:00:05.000Z";
const runCard = {
  run_id: "owner-run",
  tool_id: "write",
  session_id: sessionId,
  tool_name: "file_write",
  scope: "state_change",
  status: "pending",
  source: "run"
} as const;
const verifyOutcome =
  "This state-changing tool may have completed before the interruption. Confirm whether it completed; Arden will not run it again automatically.";
const askedAgain: RuntimeApprovalSnapshot = {
  ...runCard,
  action: "verify_outcome",
  preview: verifyOutcome,
  requested_at: askedAgainAt
};

test.each([
  ["the old page heard it asked again", true],
  ["nothing was asked again", false]
] as const)(
  "a notch answer carried across a reload settles only the asking it answered (%s)",
  async (_case, reasked) => {
    await inChat(async (chat) => {
      const notchPage = {};
      const page = new MainPage(applyNotchDecision);
      const relay = notchDecisionHandlers({
        notchContents: () => notchPage,
        getMainWindow: () => ({ webContents: page, isDestroyed: () => false })
      });
      const decide = (phase: string) =>
        relay.decide(
          { sender: notchPage },
          {
            phase,
            attempt: "notch-a",
            runId: "owner-run",
            toolId: "write",
            sessionId,
            askedAt: firstAskedAt
          }
        );
      chat.send({ type: "RUN_STARTED", run_id: "owner-run", turn_id: "turn", timestamp: 1 });
      chat.send({
        type: "approval_needed",
        tool_id: "write",
        name: "file_write",
        run_id: "owner-run",
        action: "approval",
        scope: "state_change",
        content_preview: "Create notes.md"
      });
      relay.listening({ sender: page });
      decide("start");
      if (reasked) {
        chat.send({ type: "approval_resolved", run_id: "owner-run", tool_id: "write", approved: true });
        chat.send({
          type: "approval_needed",
          tool_id: "write",
          name: "file_write",
          run_id: "owner-run",
          action: "verify_outcome",
          scope: "state_change",
          content_preview: verifyOutcome
        });
        expect(getState().pendingApprovals.map((card) => card.action)).toEqual(["verify_outcome"]);
      }
      page.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
      setState(freshStore);
      const reloaded = openChat([
        reasked
          ? askedAgain
          : {
              ...runCard,
              action: "approval",
              preview: "Create notes.md",
              requested_at: firstAskedAt
            }
      ]);
      relay.listening({ sender: page });
      decide("answered");
      expect(getState().pendingApprovals.map((card) => card.action)).toEqual(
        reasked ? ["verify_outcome"] : []
      );
      reloaded.reopen();
      expect(getState().pendingApprovals.map((card) => card.action)).toEqual(
        reasked ? ["verify_outcome"] : []
      );
    });
  }
);

test("a reloaded page that listens before its snapshot shows the card the snapshot lists until the Mac resolves it", async () => {
  await inChat(async () => {
    const notchPage = {};
    const page = new MainPage(applyNotchDecision);
    const relay = notchDecisionHandlers({
      notchContents: () => notchPage,
      getMainWindow: () => ({ webContents: page, isDestroyed: () => false })
    });
    const decide = (phase: string) =>
      relay.decide({ sender: notchPage }, { ...notch(phase, "notch-1") });
    relay.listening({ sender: page });
    decide("start");
    page.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
    setState(freshStore);
    relay.listening({ sender: page });
    const reloaded = openChat([deferredCard]);
    decide("answered");
    expect(cardKeys()).toEqual([["automation-run", "write", "deferred"]]);
    reloaded.send(declined);
    expect(getState().pendingApprovals).toEqual([]);
  });
});

function heldRead() {
  let arrive: (approvals: RuntimeApprovalSnapshot[], connections?: RuntimeConnectionSnapshot[]) => void =
    () => {};
  let begin: () => void = () => {};
  const started = new Promise<void>((resolve) => {
    begin = resolve;
  });
  const reply = new Promise<HistoryResponse>((resolve) => {
    arrive = (approvals, connections = []) => resolve(history(99, approvals, connections));
  });
  historyReads.push(() => {
    begin();
    return reply;
  });
  return Object.assign(arrive, { started });
}

const openedCard = {
  session_id: sessionId,
  run_id: "automation-run",
  tool_call_id: "write",
  destination_session_id: sessionId
};

test("a card answered in the notch while opening it from the Inbox does not come back from the late read", async () => {
  await inChat(async (chat) => {
    chat.send(deferredAsk);
    const arrive = heldRead();
    const opening = openRunApprovalAt(openedCard);
    applyNotchDecision({ ...notch("start", "notch-1"), askedAt: firstAskedAt });
    applyNotchDecision({ ...notch("answered", "notch-1"), askedAt: firstAskedAt });
    arrive([{ ...deferredCard, requested_at: firstAskedAt }]);
    await opening;
    expect(getState().pendingApprovals).toEqual([]);
    chat.reopen();
    expect(getState().pendingApprovals).toEqual([]);
  });
});

test("a card asked again while opening it from the Inbox opens as waiting, not as no longer waiting", async () => {
  await inChat(async (chat) => {
    chat.send(deferredAsk);
    const arrive = heldRead();
    const opening = openRunApprovalAt(openedCard);
    await arrive.started;
    chat.send(declined);
    chat.send(deferredAsk);
    arrive([]);
    expect(await opening).toBe("chat");
    expect(cardKeys()).toEqual([["automation-run", "write", "deferred"]]);
  });
});

const firstCard: RuntimeApprovalSnapshot = {
  ...runCard,
  action: "approval",
  preview: "Create notes.md",
  requested_at: firstAskedAt
};
const runCardShown = () => getState().pendingApprovals.map((card) => [card.action, card.askedAt]);

test("an older read of a card does not undo a newer read that found it asked again", async () => {
  await inChat(
    async (chat) => {
      applyNotchDecision({
        phase: "start",
        attempt: "notch-a",
        runId: "owner-run",
        toolId: "write",
        sessionId,
        askedAt: firstAskedAt
      });
      const older = heldRead();
      const reconciling = reconcileVisibleDecisions(sessionId);
      await older.started;
      const newer = heldRead();
      const opening = openRunApprovalAt({ ...openedCard, run_id: "owner-run" });
      newer([askedAgain]);
      expect(await opening).toBe("chat");
      expect(runCardShown()).toEqual([["verify_outcome", askedAgainAt]]);
      older([firstCard]);
      await reconciling;
      expect(runCardShown()).toEqual([["verify_outcome", askedAgainAt]]);
      applyNotchDecision({
        phase: "answered",
        attempt: "notch-a",
        runId: "owner-run",
        toolId: "write",
        sessionId,
        askedAt: firstAskedAt
      });
      expect(runCardShown()).toEqual([["verify_outcome", askedAgainAt]]);
      chat.send(answerRetry);
      expect(runCardShown()).not.toContainEqual(["approval", firstAskedAt]);
    },
    { server: [firstCard] }
  );
});

test("an answered card that an empty read no longer lists does not come back on a redraw or reopen", async () => {
  await inChat(
    async (chat) => {
      chat.send({ type: "RUN_STARTED", run_id: "owner-run", turn_id: "turn", timestamp: 1 });
      chat.send(deferredConnection);
      await respondToApprovalAt({ runId: "owner-run", toolId: "write" }, true);
      expect(getState().pendingApprovals).toEqual([]);
      const arrive = heldRead();
      const opening = openRunApprovalAt({ ...openedCard, run_id: "owner-run" });
      arrive([], [gmailListed("Connect Gmail to send this.")]);
      expect(await opening).toBe("resolved");
      chat.send(answerRetry);
      expect(getState().pendingApprovals).toEqual([]);
      chat.reopen();
      expect(getState().pendingApprovals).toEqual([]);
      expect(connectionIds()).toEqual(["gmail-work"]);
      chat.send({ type: "approval_resolved", run_id: "owner-run", tool_id: "write", approved: true });
      expect(getState().decisionReceipts).toEqual([]);
      chat.send(answerRetry);
      expect(getState().pendingApprovals).toEqual([]);
      chat.send({
        type: "approval_needed",
        tool_id: "write",
        name: "file_write",
        run_id: "owner-run",
        action: "verify_outcome",
        scope: "state_change",
        content_preview: verifyOutcome
      });
      expect(runCardShown()).toEqual([["verify_outcome", undefined]]);
    },
    { server: [firstCard] }
  );
});

const nestedRoute = {
  source_kind: "run",
  source_session_id: "child-chat",
  basis: "agent_delegation_v1"
} as const;
const nestedFirst: RuntimeApprovalSnapshot = {
  tool_id: "write",
  source: "run",
  tool_name: "file_write",
  status: "pending",
  requested_at: firstAskedAt,
  run_id: "child-run",
  session_id: "child-chat",
  action: "approval",
  scope: "state_change",
  preview: "Create notes.md"
};
const nestedShown = () =>
  getState().pendingApprovals.map((card) => [card.runId, card.action, card.sessionId]);

test.each([
  ["idle", false, true],
  ["running its own other run", true, true],
  ["idle, the card only closed", false, false]
] as const)(
  "a nested agent's card held through a peek shows what the agent asks now when the chat is expanded (viewer %s)",
  async (_viewer, ownRun, reasked) => {
    await inChat(
      async (chat) => {
        chat.send(deferredConnection);
        getState().setCurrentSession("another-chat");
        if (ownRun)
          chat.send({ type: "RUN_STARTED", run_id: "owner-run", turn_id: "turn", timestamp: 1 });
        chat.send({
          type: "approval_resolved",
          run_id: "child-run",
          tool_id: "write",
          approved: true,
          decision_route: nestedRoute
        });
        if (reasked)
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
        chat.reopen();
        expect(nestedShown()).toEqual(
          reasked ? [["child-run", "verify_outcome", "child-chat"]] : []
        );
        expect(connectionIds()).toEqual(["gmail-work"]);
      },
      { server: [nestedFirst] }
    );
  }
);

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

test("every connection request an idle chat's snapshot lists stays: deferred, nested, and its own detached script's", async () => {
  await inChat(async (chat) => {
    chat.snapshotWhileAway({
      server: [],
      connections: [
        { ...gmailListed("Deferred here."), session_id: sessionId },
        { ...gmailListed("Nested."), tool_id: "fetch", session_id: "child-chat", decision_delivery: "blocking" },
        {
          ...gmailListed("Detached script."),
          run_id: "owner-run",
          tool_id: "script",
          session_id: sessionId,
          decision_delivery: "blocking"
        }
      ]
    });
    chat.reopen();
    expect(requestDetails()).toEqual([
      ["gmail-work", "Deferred here."],
      ["gmail-work", "Nested."],
      ["gmail-work", "Detached script."]
    ]);
  });
});

test("a detached script's approval asked while its run was still going outlives that run's end until the Mac closes it", async () => {
  await inChat(async (chat) => {
    chat.send({ type: "RUN_STARTED", run_id: "owner-run", turn_id: "turn", timestamp: 1 });
    chat.send({
      type: "approval_needed",
      tool_id: "script-1:write",
      name: "file_write",
      run_id: "owner-run",
      action: "approval",
      scope: "state_change",
      content_preview: "Create notes.md",
      decision_route: { source_kind: "run", source_session_id: sessionId, basis: "source_v1" }
    });
    chat.send({ type: "RUN_FINISHED", run_id: "owner-run", turn_id: "turn", timestamp: 2 });
    expect(cardKeys()).toEqual([["owner-run", "script-1:write", "run"]]);
    chat.reopen();
    expect(cardKeys()).toEqual([["owner-run", "script-1:write", "run"]]);
    chat.send({ type: "RUN_STARTED", run_id: "next-run", turn_id: "next", timestamp: 3 });
    expect(cardKeys()).toEqual([["owner-run", "script-1:write", "run"]]);
    chat.send({
      type: "approval_resolved",
      run_id: "owner-run",
      tool_id: "script-1:write",
      approved: true,
      decision_route: { source_kind: "run", source_session_id: sessionId, basis: "source_v1" }
    });
    expect(getState().pendingApprovals).toEqual([]);
    chat.reopen();
    expect(getState().pendingApprovals).toEqual([]);
  });
});

test("a run's own verify_outcome card stays after the run ends, as the Mac keeps it pending", async () => {
  await inChat(async (chat) => {
    chat.send({ type: "RUN_STARTED", run_id: "owner-run", turn_id: "turn", timestamp: 1 });
    chat.send({
      type: "approval_needed",
      tool_id: "write",
      name: "file_write",
      run_id: "owner-run",
      action: "verify_outcome",
      scope: "state_change",
      content_preview: verifyOutcome,
      decision_route: { source_kind: "run", source_session_id: sessionId, basis: "source_v1" }
    });
    chat.send({ type: "RUN_FINISHED", run_id: "owner-run", turn_id: "turn", timestamp: 2 });
    expect(runCardShown()).toEqual([["verify_outcome", undefined]]);
    chat.reopen();
    expect(runCardShown()).toEqual([["verify_outcome", undefined]]);
  });
});

test("an idle chat's snapshot keeps its own detached script's approval", async () => {
  await inChat(async (chat) => {
    chat.reopen();
    expect(cardKeys()).toEqual([["owner-run", "script-1:write", "run"]]);
  }, {
    server: [
      {
        ...runCard,
        tool_id: "script-1:write",
        action: "approval",
        preview: "Create notes.md",
        requested_at: firstAskedAt
      }
    ]
  });
});

test("a detached script's connection request asked while its run was still going outlives that run's end", async () => {
  await inChat(async (chat) => {
    chat.send({ type: "RUN_STARTED", run_id: "owner-run", turn_id: "turn", timestamp: 1 });
    chat.send({ ...deferredConnection, run_id: "owner-run", tool_id: "script", decision_route: undefined });
    chat.send({ type: "RUN_FINISHED", run_id: "owner-run", turn_id: "turn", timestamp: 2 });
    expect(requestDetails()).toEqual([["gmail-work", "Connect Gmail to send this."]]);
    chat.reopen();
    expect(requestDetails()).toEqual([["gmail-work", "Connect Gmail to send this."]]);
  });
});

test("a detached script's connection request outlives the chat's later runs and a reinstall, and a run's own request ends with the server's close", async () => {
  await inChat(async (chat) => {
    chat.snapshotWhileAway({
      server: [],
      connections: [
        {
          ...gmailListed("Detached script."),
          run_id: "owner-run",
          tool_id: "script",
          session_id: sessionId,
          decision_delivery: "blocking"
        }
      ]
    });
    chat.send({ type: "RUN_STARTED", run_id: "next-run", turn_id: "next", timestamp: 1 });
    chat.send({ ...deferredConnection, run_id: "next-run", tool_id: "fetch", decision_route: undefined });
    expect(requestDetails()).toEqual([
      ["gmail-work", "Detached script."],
      ["gmail-work", "Connect Gmail to send this."]
    ]);
    chat.send({ type: "run_cancelled", run_id: "next-run", turn_id: "next" });
    chat.send({
      type: "connection_resolved",
      run_id: "next-run",
      tool_id: "fetch",
      connection_id: "gmail-work",
      approved: false
    });
    expect(requestDetails()).toEqual([["gmail-work", "Detached script."]]);
    chat.reopen();
    expect(requestDetails()).toEqual([["gmail-work", "Detached script."]]);
  });
});

test("a nested agent's card answered elsewhere while it opens from the Inbox does not come back from the late source read", async () => {
  await inChat(
    async (chat) => {
      const arrive = heldRead();
      const opening = openRunApprovalAt({
        session_id: "child-chat",
        run_id: "child-run",
        tool_call_id: "write",
        destination_session_id: sessionId
      });
      await arrive.started;
      chat.snapshotWhileAway({ server: [] });
      expect(nestedShown()).toEqual([]);
      arrive([nestedFirst]);
      await opening;
      expect(nestedShown()).toEqual([]);
      chat.reopen();
      expect(nestedShown()).toEqual([]);
    },
    { server: [nestedFirst] }
  );
});

test("a settled read retires only older reads of its own calls, keeps answers, and a failed read cleans only itself", async () => {
  await inChat(async () => {
    const write = { kind: "approval", runId: "owner-run", toolId: "write" } as const;
    const send = connectionAddress({ runId: "owner-run", toolId: "send", connectionId: "gmail-work" });
    const answered = { address: { ...write, askedAt: firstAskedAt }, sessionId, attempt: "a" };
    getState().startDecision(answered);
    getState().answerDecision(answered);
    const reads = () =>
      getState()
        .decisionReceipts.filter((receipt) => receipt.state === "reading")
        .map((receipt) => [receipt.attempt, receipt.address.toolId]);
    getState().startRead({ read: "old", projection: sessionId, calls: [write, send] });
    getState().startRead({ read: "failed", projection: sessionId, calls: [write] });
    getState().startRead({ read: "new", projection: sessionId, calls: [write] });
    getState().startRead({ read: "newest", projection: sessionId, calls: [write] });
    getState().settleRead("failed", undefined);
    expect(reads()).toEqual([
      ["old", "write"],
      ["old", "send"],
      ["new", "write"],
      ["newest", "write"]
    ]);
    getState().settleRead("new", { pendingApprovals: [], pendingConnections: [] });
    expect(reads()).toEqual([
      ["old", "send"],
      ["newest", "write"]
    ]);
    expect(getState().decisionReceipts.filter((receipt) => receipt.state === "answered")).toEqual([
      { ...answered, state: "answered" }
    ]);
    getState().startRead({ read: "elsewhere", projection: "another-chat", calls: [write] });
    getState().forgetAnsweredDecisions(sessionId, nothingAsked);
    expect(reads()).toEqual([["elsewhere", "write"]]);
  });
});

test("a connection request asked again that the Inbox read finds first is not removed by the older resume", async () => {
  await inChat(async (chat) => {
    chat.send(deferredConnection);
    const resumeArrives = heldResume();
    resumed = [gmailWork];
    const resuming = resumePausedConnections();
    const arrive = heldRead();
    const opening = openRunApprovalAt({
      ...openedCard,
      session_id: "automation-chat",
      tool_call_id: "send"
    });
    arrive([], [gmailListed("Gmail asks again.")]);
    expect(await opening).toBe("connection");
    resumeArrives();
    await resuming;
    resumed = [];
    expect(requestDetails()).toEqual([["gmail-work", "Gmail asks again."]]);
  });
});

test("a read that started before a card was asked again does not remove the new asking, and leaves other cards' answers alone", async () => {
  await inChat(
    async (chat) => {
    chat.send(deferredConnection);
    const reply = heldPost();
    const answering = respondToApprovalAt(address, false);
    const arrive = heldRead();
    const reconciling = reconcileVisibleDecisions(sessionId);
    await arrive.started;
    chat.send({ ...deferredConnection, detail: "Connect Gmail again." });
    arrive([{ ...deferredCard, requested_at: firstAskedAt }]);
    await reconciling;
    expect(requestDetails()).toEqual([["gmail-work", "Connect Gmail again."]]);
    reply();
    await answering;
    expect(getState().pendingApprovals).toEqual([]);
    },
    { server: [{ ...deferredCard, requested_at: firstAskedAt }] }
  );
});

test("connection requests the Mac resumed after sign-in stay gone when the chat redraws", async () => {
  await inChat(async (chat) => {
    chat.send(deferredConnection);
    resumed = [{ run_id: "automation-run", tool_id: "send", connection_id: "gmail-work" }];
    await resumePausedConnections();
    resumed = [];
    expect(getState().pendingConnections).toEqual([]);
    chat.send(answerRetry);
    expect(getState().pendingConnections).toEqual([]);
  });
});
