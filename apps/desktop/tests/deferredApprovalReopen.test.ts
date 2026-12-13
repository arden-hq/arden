import { afterAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type {
  ApprovalNeededEvent,
  ChatProjectionEvent,
  FramedChatProjectionEvent
} from "@arden-hq/protocol";
import {
  ACTIVE_WORK,
  CONTEXT_LIMIT,
  PAGE_BOUNDS,
  RUNTIME_RUN,
  type HistoryResponse,
  type RuntimeApprovalSnapshot,
  type RuntimeConnectionSnapshot
} from "@arden-hq/protocol/chat";
import {
  applySessionDocumentEvents,
  createSessionDocument,
  createSessionStreamEvent
} from "@/session-sync/document";
import type { SessionDocumentContent } from "@/session-sync/documentTypes";
import {
  materializeSessionSyncState,
  materializeSessionSyncTransition
} from "@/session-sync/materializer";
import { createSessionSyncReducer } from "@/session-sync/stateMachine";
import { createSessionSyncState } from "@/session-sync/sessionSyncStates";
import { getState, setState } from "@/stores";

const chatApi = { ...(await import("@/api/chat")) };
const tasks = { ...(await import("@/stores/tasks")) };
const navigation = { ...(await import("@/actions/navigation")) };
const inboxView = { ...(await import("@/actions/inbox-view")) };
const posts: Array<Promise<void>> = [];
const posted: Array<Parameters<typeof chatApi.submitToolResult>[0]> = [];
const grants: unknown[] = [];
let grantWait: Promise<void> | undefined;
const googleGrant = { ...(await import("@/actions/googleGrant")) };
void mock.module("@/actions/googleGrant", () => ({
  ...googleGrant,
  allowGoogleGrant: async (need: unknown) => {
    grants.push(need);
    await grantWait;
  }
}));
void mock.module("@/api/chat", () => ({
  ...chatApi,
  getChatHistoryApi: () => Promise.reject(new Error("no read held")),
  submitToolResult: (input: Parameters<typeof chatApi.submitToolResult>[0]) => {
    posted.push(input);
    return posts.shift() ?? Promise.resolve();
  },
  submitConnectionResultApi: async () => {}
}));
void mock.module("@/actions/inbox-view", () => ({ ...inboxView, fetchInbox: async () => true }));
void mock.module("@/actions/navigation", () => ({
  ...navigation,
  navigateToSession: async (id: string) => getState().setCurrentSession(id)
}));
void mock.module("@/stores/tasks", () => ({ ...tasks, refreshTasks: async () => {} }));
afterAll(() => {
  void mock.module("@/actions/googleGrant", () => googleGrant);
  void mock.module("@/api/chat", () => chatApi);
  void mock.module("@/actions/inbox-view", () => inboxView);
  void mock.module("@/actions/navigation", () => navigation);
  void mock.module("@/stores/tasks", () => tasks);
});
const { respondToApprovalAt, answerApprovalCard } = await import("@/actions/approvals");
const { ApiError } = await import("@/api/core");
const { approvalKey, getApprovalEditsDraft, setApprovalEditsDraft, useApprovalSubmissions } =
  await import("@/domain/approval/approvalEdits");
const { reviewKey, useReviewedApprovals } = await import("@/stores/reviewed-approvals");

const sessionId = "owner-chat";
const route = {
  source_kind: "deferred",
  source_session_id: "automation-chat",
  basis: "automation_creator_v1"
} satisfies ApprovalNeededEvent["decision_route"];

const defaultActions = {
  kind: "permission" as const,
  headline: "Allow “Write file”?",
  primary: { label: "Allow once", decision: "approve" as const },
  reject: { label: "Deny", decision: "reject" as const },
  standing: [],
  alternative: { kind: "none" as const },
  editable: false,
  allows_shortcut: true,
  detail: { kind: "none" as const }
};

const deferredCard: RuntimeApprovalSnapshot = {
  tool_id: "write",
  source: "deferred",
  tool_name: "write_file",
  preview: { kind: "no_preview" },
  diff: { kind: "no_diff" },
  status: "pending",
  requested_at: "2026-11-25T10:00:00.000Z",
  run_id: "automation-run",
  session_id: sessionId,
  action: "write",
  rule_places: [],
  can_attach_folder_to_space: false,
  grant_folder: { kind: "none" },
  card: { kind: "plain" },
  asker: { kind: "chat" },
  actions: defaultActions
};

function history(
  sequence: number,
  pendingApprovals: ReadonlyArray<RuntimeApprovalSnapshot>,
  pendingConnections: ReadonlyArray<RuntimeConnectionSnapshot> = []
): HistoryResponse {
  return {
    messages: [],
    active_work_tail: { kind: ACTIVE_WORK.idle },
    runtime: {
      session_id: sessionId,
      latest_event_seq: sequence,
      checkpoint_seq: sequence,
      active_run: { kind: RUNTIME_RUN.idle },
      blocking_work: false,
      pending_approvals: pendingApprovals,
      pending_connections: pendingConnections
    },
    page: { has_more_before: false, has_more_after: false, bounds: { kind: PAGE_BOUNDS.empty } },
    context_budget: {
      kind: CONTEXT_LIMIT.unresolved,
      model: { kind: "unselected" },
      input_tokens: 0,
      message_count: 0
    },
    turn_shells: [],
    transcript: { rows: [], active_activity_id: null }
  };
}

function openChat(server: ReadonlyArray<RuntimeApprovalSnapshot> = []) {
  const reduce = createSessionSyncReducer<SessionDocumentContent, FramedChatProjectionEvent>({
    applyEvents: applySessionDocumentEvents
  });
  let state = reduce(
    createSessionSyncState<SessionDocumentContent, FramedChatProjectionEvent>({ sessionId }),
    {
      type: "observer_acquired",
      sessionId,
      initialMode: "cold"
    }
  ).state;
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
    send(payload: ChatProjectionEvent) {
      const event = createSessionStreamEvent({
        sessionId,
        event: {
          ...payload,
          session_id: sessionId,
          seq: ++sequence,
          timestamp: sequence,
          replay: false
        }
      });
      const previous = state;
      state = reduce(previous, {
        type: "events_received",
        sessionId,
        generation: previous.generation,
        events: [event]
      }).state;
      materializeSessionSyncTransition({
        sessionId,
        generation: previous.generation,
        frame: { type: "events", events: [event] },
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
      state = reduce(closed, {
        type: "observer_acquired",
        sessionId,
        initialMode: "incremental"
      }).state;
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
      state = reduce(closed, {
        type: "observer_acquired",
        sessionId,
        initialMode: "incremental"
      }).state;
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
  posted.length = 0;
  grants.length = 0;
  grantWait = undefined;
  const saved = getState();
  try {
    await body(openChat(server));
  } finally {
    setState(saved);
    await GlobalRegistrator.unregister();
  }
}

const approvalAsk = (
  fields: Pick<ApprovalNeededEvent, "tool_id" | "name" | "run_id"> &
    Partial<Pick<ApprovalNeededEvent, "action" | "preview" | "decision_route">>
): ApprovalNeededEvent => ({
  type: "approval_needed",
  asked: { kind: "unrecorded" },
  preview: { kind: "no_preview" },
  diff: { kind: "no_diff" },
  session_id: sessionId,
  action: "write",
  rule_places: [],
  can_attach_folder_to_space: false,
  grant_folder: { kind: "none" },
  card: { kind: "plain" },
  decision_route: { source_kind: "run", source_session_id: sessionId, basis: "source_v1" },
  asker: { kind: "chat" },
  actions: defaultActions,
  ...fields
});

const runStarted = (runId: string): ChatProjectionEvent => ({
  type: "RUN_STARTED",
  run_id: runId,
  session_id: sessionId,
  causes: [],
  turn_id: "turn"
});

const runFinished = (runId: string): ChatProjectionEvent => ({
  type: "RUN_FINISHED",
  run_id: runId,
  turn_id: "turn",
  usage: { kind: "unmetered" },
  context: { kind: "unmeasured" },
  message_count: 0
});

const declineOwn = (runId: string, toolId: string): ChatProjectionEvent => ({
  type: "approval_resolved",
  run_id: runId,
  tool_id: toolId,
  approved: false,
  decision_route: { source_kind: "run", source_session_id: sessionId, basis: "source_v1" }
});

const deferredAsk = approvalAsk({
  tool_id: "write",
  name: "write_file",
  run_id: "automation-run",
  decision_route: route
});

const deferredConnection: ChatProjectionEvent = {
  type: "connection_needed",
  session_id: sessionId,
  account: { kind: "default" },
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

test("a competing answer keeps my unsent edits and never marks them as reviewed", async () => {
  const mail = {
    ...deferredCard,
    tool_id: "edit-conflict",
    tool_name: "email_send",
    actions: { ...deferredCard.actions, editable: true }
  };
  await inChat(
    async () => {
      const edits = { subject: "Status", body: "My unsent text" };
      const approval = getState().pendingApprovals[0];
      if (!approval) throw new Error("Missing mail card");
      setApprovalEditsDraft(approval, edits);
      posts.push(Promise.reject(new ApiError({ status: 409, text: "Conflicting resolution" })));
      await answerApprovalCard(approval, "approve", edits);
      expect(useApprovalSubmissions.getState().get(approvalKey(approval))).toMatchObject({
        kind: "error",
        message: expect.stringContaining("Your edits")
      });
      expect(posts).toHaveLength(0);
      expect(getApprovalEditsDraft(approval)).toEqual(edits);
      expect(useReviewedApprovals.getState().byTool.has(reviewKey(approval))).toBe(false);
      expect(
        getState().decisionReceipts.some(
          (receipt) => receipt.address.toolId === mail.tool_id && receipt.state === "answered"
        )
      ).toBe(false);
    },
    { server: [mail] }
  );
});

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
    chat.send(runStarted("run"));
    chat.send(approvalAsk({ tool_id: "write", name: "write_file", run_id: "run" }));
    expect(getState().pendingApprovals).toHaveLength(1);
    chat.send(runFinished("run"));
    chat.send(declineOwn("run", "write"));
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

const answerRetry: ChatProjectionEvent = {
  type: "final_text_superseded",
  run_id: "owner-run",
  message_ids: [],
  state: "retrying"
};

const declined: ChatProjectionEvent = {
  type: "approval_resolved",
  run_id: "automation-run",
  tool_id: "write",
  approved: false,
  decision_route: route
};

test("an older inbox decision cannot answer a replacement card", async () => {
  await inChat(async (chat) => {
    const at = "2026-12-13T05:04:03.000Z";
    chat.send({ ...deferredAsk, asked: { kind: "recorded", at } });
    const address = {
      runId: "automation-run",
      toolId: "write",
      askedAt: "2026-12-13T04:03:02.000Z"
    };
    await expect(respondToApprovalAt(address, true)).rejects.toThrow("This request changed");
    expect(getState().pendingApprovals.map((item) => item.askedAt)).toEqual([at]);
    await respondToApprovalAt({ ...address, askedAt: at }, false);
    expect(getState().pendingApprovals).toEqual([]);
  });
});

test("a sent card declined here stays gone when the chat redraws before the Mac says it was answered", async () => {
  await inChat(async (chat) => {
    chat.send(deferredAsk);
    await respondToApprovalAt({ runId: "automation-run", toolId: "write", askedAt: null }, false);
    expect(getState().pendingApprovals).toEqual([]);
    chat.send(answerRetry);
    expect(getState().pendingApprovals).toEqual([]);
    chat.send(declined);
    expect(getState().pendingApprovals).toEqual([]);
  });
  await inChat(
    async (chat) => {
      await respondToApprovalAt(
        { runId: "automation-run", toolId: "write", askedAt: deferredCard.requested_at },
        false
      );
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
    await respondToApprovalAt({ runId: "automation-run", toolId: "write", askedAt: null }, false);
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

const address = { runId: "automation-run", toolId: "write", askedAt: null };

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

const verifyOutcome =
  "This state-changing tool may have completed before the interruption. Confirm whether it completed; Arden will not run it again automatically.";
const nestedRoute = {
  source_kind: "run",
  source_session_id: "child-chat",
  basis: "agent_delegation_v1"
} satisfies ApprovalNeededEvent["decision_route"];
const nestedShown = () =>
  getState().pendingApprovals.map((card) => [card.runId, card.action, card.sessionId]);

test("a nested agent's live card stays while the viewing chat's own run starts and ends, and the chat's own card goes with its run", async () => {
  await inChat(async (chat) => {
    chat.send(
      approvalAsk({
        tool_id: "write",
        name: "file_write",
        run_id: "child-run",
        action: "verify_outcome",
        preview: { kind: "preview", text: verifyOutcome },
        decision_route: nestedRoute
      })
    );
    chat.send(runStarted("owner-run"));
    chat.send(approvalAsk({ tool_id: "edit", name: "file_write", run_id: "owner-run" }));
    chat.send(runFinished("owner-run"));
    chat.send(declineOwn("owner-run", "edit"));
    expect(nestedShown()).toEqual([["child-run", "verify_outcome", "child-chat"]]);
    chat.reopen();
    expect(nestedShown()).toEqual([["child-run", "verify_outcome", "child-chat"]]);
  });
});

const mailApproval = (id: string): RuntimeApprovalSnapshot => ({
  ...deferredCard,
  tool_id: id,
  tool_name: "email_send",
  actions: {
    ...defaultActions,
    editable: true,
    primary: { label: "Send", decision: "approve" },
    alternative: { kind: "offered", decision: "save_draft", label: "Save draft" },
    detail: {
      kind: "mail",
      from: "me@example.org",
      to: ["mira@example.org"],
      cc: [],
      subject: "Subject",
      body: "Body",
      edit: {
        fields: ["subject", "body"],
        account: "me@example.org",
        body_key: "body",
        subject: "Subject",
        body: "Body",
        omit_attachments: []
      }
    }
  }
});

const selected = () => {
  const approval = getState().pendingApprovals[0];
  if (!approval) throw new Error("Expected a pending approval");
  return approval;
};

test("an edit stays with the exact run, tool and question when a call ID repeats", async () => {
  const first = mailApproval("repeat");
  const replacement = { ...first, requested_at: "2026-11-25T10:03:00.000Z" };
  await inChat(
    async (chat) => {
      const original = selected();
      const edits = { body: "Mira only" };
      setApprovalEditsDraft(original, edits);
      chat.closeAndReopen({ server: [{ ...first, run_id: "different-run" }] });
      expect(getApprovalEditsDraft(selected())).toBeUndefined();
      chat.closeAndReopen({ server: [replacement] });
      expect(getApprovalEditsDraft(selected())).toBeUndefined();
      await answerApprovalCard(original, "approve", edits);
      await answerApprovalCard(original, "save_draft", edits);
      expect(posted).toEqual([]);
      expect(grants).toEqual([]);
      expect(getApprovalEditsDraft(original)).toEqual(edits);
    },
    { server: [first] }
  );
});

test("the alternative uses the selected timestamp, edits, one-time draft choice and draft grant together", async () => {
  const mail = mailApproval("choose-draft");
  await inChat(
    async () => {
      const current = selected();
      const edits = { subject: "Review", body: "My words" };
      setApprovalEditsDraft(current, edits);
      await Promise.all([
        answerApprovalCard(current, "save_draft", edits),
        answerApprovalCard(current, "approve", edits)
      ]);
      expect(grants).toEqual([{ grant: "gmail_drafts", account: "me@example.org" }]);
      expect(posted).toHaveLength(1);
      expect(posted[0]).toMatchObject({
        runId: mail.run_id,
        toolId: mail.tool_id,
        asked: { kind: "at", at: mail.requested_at },
        decision: {
          kind: "approved",
          as: "draft",
          grant: { kind: "once" },
          edits: { kind: "edited", arguments: edits }
        }
      });
      expect(getApprovalEditsDraft(current)).toBeUndefined();
      expect(useReviewedApprovals.getState().byTool.get(reviewKey(current))?.choice).toBe("draft");
    },
    { server: [mail] }
  );
});

test("a disabled alternative never starts consent and leaves Send editable", async () => {
  const mail = mailApproval("blocked-save");
  await inChat(
    async () => {
      const current = selected();
      const patch = { body: "One more edit" };
      setApprovalEditsDraft(current, patch);
      await answerApprovalCard(current, "save_draft", patch);
      expect(grants).toEqual([]);
      expect(posted).toEqual([]);
      await answerApprovalCard(current, "approve", patch);
      expect(posted[0]?.decision).toMatchObject({
        as: "as_asked",
        edits: { kind: "edited", arguments: patch }
      });
    },
    { server: [{ ...mail, actions: { ...mail.actions, alternative: { kind: "none" } } }] }
  );
});

test("a replacement or new edits during Google consent cancel the old submission", async () => {
  for (const replace of [true, false]) {
    const mail = mailApproval(`oauth-${replace}`);
    await inChat(
      async (chat) => {
        const current = selected();
        const before = { body: "Earlier" };
        setApprovalEditsDraft(current, before);
        const gate = Promise.withResolvers<void>();
        grantWait = gate.promise;
        const waiting = answerApprovalCard(current, "save_draft", before);
        expect(grants).toHaveLength(1);
        if (replace)
          chat.closeAndReopen({ server: [{ ...mail, requested_at: "2026-11-25T10:03:00.000Z" }] });
        const after = { body: "Later" };
        setApprovalEditsDraft(selected(), after);
        gate.resolve();
        await waiting;
        expect(posted).toEqual([]);
        expect(getApprovalEditsDraft(selected())).toEqual(after);
      },
      { server: [mail] }
    );
  }
});

test("a late response for an older timestamp leaves the next card and its edits intact", async () => {
  const mail = mailApproval("delayed");
  await inChat(
    async (chat) => {
      const first = selected();
      const edits = { body: "First draft" };
      setApprovalEditsDraft(first, edits);
      const finish = heldPost();
      const waiting = answerApprovalCard(first, "approve", edits);
      await Promise.resolve();
      await Promise.resolve();
      expect(posted).toHaveLength(1);
      chat.closeAndReopen({ server: [{ ...mail, requested_at: "2026-11-25T10:04:00.000Z" }] });
      const later = selected();
      setApprovalEditsDraft(later, { body: "Newer" });
      finish();
      await waiting;
      expect(selected().askedAt).toBe(later.askedAt);
      expect(getApprovalEditsDraft(later)).toEqual({ body: "Newer" });
      expect(getApprovalEditsDraft(first)).toBeUndefined();
    },
    { server: [mail] }
  );
});

test("a failed approval keeps edits and never records a successful decision", async () => {
  const mail = mailApproval("lost-response");
  await inChat(
    async () => {
      const current = selected();
      const edits = { body: "Keep this text" };
      setApprovalEditsDraft(current, edits);
      posts.push(Promise.reject(new ApiError({ status: 503, text: "Unavailable" })));
      await answerApprovalCard(current, "approve", edits);
      expect(getApprovalEditsDraft(current)).toEqual(edits);
      expect(useApprovalSubmissions.getState().get(approvalKey(current))).toMatchObject({
        kind: "error"
      });
      expect(useReviewedApprovals.getState().byTool.has(reviewKey(current))).toBe(false);
    },
    { server: [mail] }
  );
});
