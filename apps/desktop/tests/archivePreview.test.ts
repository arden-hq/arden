import { afterEach, beforeEach, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  ACTIVE_WORK,
  ACTOR_NAME,
  AGENT_RESULT_ROW,
  AUTOMATION_ROW,
  COMMUNICATION_ROW,
  CONNECTION_ROW,
  FORWARDED_FROM,
  FROM_CHAT,
  INTERACTION_PREVIEW,
  MESSAGE_CLIENT,
  PAGE_BOUNDS,
  REASONING_ROW,
  RUNTIME_RUN,
  SENDER_ADDRESS,
  SENDER_CAUSE,
  STEER_STAMP,
  TEXT_PHASE,
  TRANSCRIPT_ROLE,
  UPDATE_ROW,
  type HistoryMessage,
  type TranscriptRow
} from "@arden-hq/protocol/chat";
import {
  FIRST_LINE,
  SESSION_MODEL,
  SESSION_NAME,
  SESSION_PARENT,
  SESSION_SPACE,
  SESSION_TYPE,
  type ArchivedSession
} from "@arden-hq/protocol/sessions";
import { INTERACTION_KIND, INTERACTION_SOURCE, ROLE } from "@arden-hq/std/message-vocabulary";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { projectHistoryTranscript } from "../../server/src/chat/transcript-history.ts";

const historyReplies = new Map<string, unknown>();
let originalFetch: typeof globalThis.fetch;
let originalActEnvironment: unknown;
let hadOriginalArdenDesktop = false;
let originalArdenDesktop: unknown;

beforeEach(() => {
  originalFetch = globalThis.fetch;
  originalActEnvironment = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  historyReplies.clear();
  GlobalRegistrator.register({ url: "http://localhost" });
  hadOriginalArdenDesktop = Object.prototype.hasOwnProperty.call(window, "ardenDesktop");
  originalArdenDesktop = Reflect.get(window, "ardenDesktop");
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  Reflect.set(window, "ardenDesktop", {
    service: {
      access: async () => ({
        status: "ready",
        serverUrl: "http://127.0.0.1:41998",
        capability: "test-capability"
      }),
      state: async () => ({
        status: "ready",
        revision: 1,
        suspended: false,
        detail: null,
        migration: null
      }),
      onState: () => () => {}
    }
  });
  Reflect.set(globalThis, "fetch", async (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const cursor = url.searchParams.get("cursor") ?? "latest";
    return new Response(JSON.stringify(historyReplies.get(cursor) ?? null), {
      status: 200,
      headers: { "content-type": "application/json" }
    });
  });
});

afterEach(async () => {
  historyReplies.clear();
  globalThis.fetch = originalFetch;
  if (originalActEnvironment === undefined) {
    Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  } else {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", originalActEnvironment);
  }
  if (hadOriginalArdenDesktop) {
    Reflect.set(window, "ardenDesktop", originalArdenDesktop);
  } else {
    Reflect.deleteProperty(window, "ardenDesktop");
  }
  await GlobalRegistrator.unregister();
});

function userRow(id: string, content: string): TranscriptRow {
  return {
    id,
    content,
    turnId: id,
    sourceIndex: 1,
    sourcePartIndex: null,
    sourceMessageId: id,
    turn: null,
    suppressEntryMotion: true,
    role: TRANSCRIPT_ROLE.user,
    replyTo: null,
    sentFrom: null,
    images: [],
    sender: null,
    startsTurn: true,
    agentResult: null,
    communication: null,
    update: null,
    questionAnswerId: null,
    continuesWork: false,
    connection: null,
    fromChat: null,
    forwardedFrom: null,
    turnShell: false,
    reactions: []
  };
}

function projectServerRows(messages: ReadonlyArray<HistoryMessage>): ReadonlyArray<TranscriptRow> {
  const firstId = messages[0]?.message_id ?? "";
  const lastId = messages.at(-1)?.message_id ?? "";
  return projectHistoryTranscript({
    messages,
    active_work_tail: { kind: ACTIVE_WORK.idle },
    runtime: {
      session_id: "arch-1",
      latest_event_seq: messages.length,
      checkpoint_seq: messages.length,
      active_run: { kind: RUNTIME_RUN.idle },
      blocking_work: false,
      pending_approvals: [],
      pending_connections: []
    },
    page: {
      has_more_before: false,
      has_more_after: false,
      bounds: { kind: PAGE_BOUNDS.bounded, before: firstId, after: lastId }
    },
    turn_shells: []
  }).rows;
}

function assistantRow(id: string, content: string): TranscriptRow {
  return {
    id,
    content,
    turnId: "t-1",
    sourceIndex: 2,
    sourcePartIndex: 0,
    sourceMessageId: id,
    turn: null,
    suppressEntryMotion: true,
    role: TRANSCRIPT_ROLE.assistant,
    replyTo: null,
    assistantPhase: null,
    replacesAnswer: false,
    beingFixed: false,
    reactionMessageId: id,
    reactions: [],
    singleBubble: false
  };
}

function reasoningRow(id: string, content: string): TranscriptRow {
  return {
    id,
    content,
    turnId: "t-1",
    sourceIndex: 2,
    sourcePartIndex: 0,
    sourceMessageId: id,
    turn: null,
    suppressEntryMotion: true,
    role: TRANSCRIPT_ROLE.reasoning
  };
}

function historyPayload(
  rows: ReadonlyArray<TranscriptRow>,
  page: {
    readonly has_more_before: boolean;
    readonly bounds:
      | { readonly kind: "empty" }
      | { readonly kind: "bounded"; readonly before: string; readonly after: string };
  }
) {
  return {
    active_work_tail: { kind: "idle" },
    runtime: {
      session_id: "arch-1",
      latest_event_seq: 4,
      checkpoint_seq: 4,
      active_run: { kind: "idle" },
      blocking_work: false,
      pending_approvals: [],
      pending_connections: []
    },
    page: {
      has_more_before: page.has_more_before,
      has_more_after: false,
      bounds: page.bounds
    },
    context_budget: {
      kind: "unresolved",
      model: { kind: "unselected" },
      input_tokens: 0,
      message_count: rows.length
    },
    turn_shells: [],
    transcript: {
      rows,
      active_activity_id: null
    }
  };
}

const archivedSession: ArchivedSession = {
  session_id: "arch-1",
  public_ref: "arch-1",
  started_at: "2026-12-01T11:00:00.000Z",
  last_activity: "2026-12-01T11:30:00.000Z",
  name: { kind: SESSION_NAME.named, name: "Archived notes" },
  first_line: { kind: FIRST_LINE.line, text: "First prompt" },
  message_count: 4,
  space: { kind: SESSION_SPACE.none },
  chat_model: { kind: SESSION_MODEL.inherited },
  session_type: SESSION_TYPE.chat,
  origin_automation: { kind: "none" },
  parent: { kind: SESSION_PARENT.none },
  archived_at: "2026-12-01T12:00:00.000Z"
};

async function waitFor(predicate: () => boolean): Promise<void> {
  for (let i = 0; i < 100; i += 1) {
    if (predicate()) return;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
}

test("ArchivePreview renders user and assistant rows from transcript.rows and paginates earlier pages", async () => {
  historyReplies.set(
    "latest",
    historyPayload(
      [
        userRow("u-2", "Latest question\n\nAttached: /tmp/report.pdf"),
        reasoningRow("r-2", "Hidden internal reasoning"),
        assistantRow("a-2", "Latest answer \uE200cite\uE202turn1search0\uE201")
      ],
      {
        has_more_before: true,
        bounds: { kind: "bounded", before: "u-2", after: "a-2" }
      }
    )
  );
  historyReplies.set(
    "u-2",
    historyPayload([userRow("u-1", "Earlier question"), assistantRow("a-1", "Earlier answer")], {
      has_more_before: false,
      bounds: { kind: "bounded", before: "u-1", after: "a-1" }
    })
  );

  const { ArchivePreview } = await import("@/features/settings/components/archive/ArchivePreview");
  const { queryClient } = await import("@/lib/data/queryClient");
  queryClient.clear();

  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => {
      root.render(
        createElement(ArchivePreview, {
          target: { kind: "chat", session: archivedSession },
          spaceNames: new Map(),
          archivedChats: [archivedSession],
          onBack: () => {},
          onOpenTarget: () => {}
        })
      );
    });
    await waitFor(() => (host.textContent ?? "").includes("Latest question"));

    expect(host.textContent).toContain("Latest question");
    expect(host.textContent).toContain("Latest answer");
    expect(host.textContent).not.toContain("Hidden internal reasoning");
    expect(host.textContent).not.toContain("Attached: /tmp/report.pdf");
    expect(host.textContent).not.toContain("turn1search0");

    const loadEarlierButton = [...host.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Load earlier messages")
    );
    expect(loadEarlierButton).toBeDefined();
    await act(async () => {
      loadEarlierButton?.click();
    });
    await waitFor(() => (host.textContent ?? "").includes("Earlier question"));

    const text = host.textContent ?? "";
    expect(text).toContain("Earlier question");
    expect(text).toContain("Earlier answer");
    expect(text.indexOf("Earlier question")).toBeLessThan(text.indexOf("Latest question"));
  } finally {
    await act(async () => root.unmount());
    host.remove();
    queryClient.clear();
  }
});

test("ArchivePreview renders server-projected automation and attributed interaction turns properly", async () => {
  const projectedRows = projectServerRows([
    {
      message_id: "auto-turn-1",
      turn_id: "auto-turn-1",
      role: ROLE.interaction,
      content: "Summarize overnight inbox activity",
      seq: 1,
      created_at: "2026-12-01T11:00:00.000Z",
      client: { kind: MESSAGE_CLIENT.untracked },
      applied: { kind: STEER_STAMP.unstamped },
      context: [],
      reply_to: [],
      compact: false,
      forwarded_from: { kind: FORWARDED_FROM.original },
      from_chat: { kind: FROM_CHAT.direct },
      connection: { kind: CONNECTION_ROW.none },
      communication: { kind: COMMUNICATION_ROW.none },
      update: { kind: UPDATE_ROW.none },
      agent_result: { kind: AGENT_RESULT_ROW.none },
      automation: {
        kind: AUTOMATION_ROW.automation,
        task_id: "auto-1",
        name: "Morning digest",
        prompt: "Summarize overnight inbox activity",
        context_mode: "fresh"
      },
      kind: INTERACTION_KIND.event,
      from: {
        source: INTERACTION_SOURCE.automation,
        id: "auto-1",
        name: { kind: ACTOR_NAME.named, text: "Morning digest" }
      },
      to: { kind: SENDER_ADDRESS.unaddressed },
      preview: { kind: INTERACTION_PREVIEW.unpreviewed },
      caused_by: { kind: SENDER_CAUSE.untraced }
    },
    {
      message_id: "auto-reply-1",
      turn_id: "auto-turn-1",
      role: ROLE.assistant,
      content: "Three urgent items arrived overnight.",
      seq: 2,
      created_at: "2026-12-01T11:00:05.000Z",
      client: { kind: MESSAGE_CLIENT.untracked },
      applied: { kind: STEER_STAMP.unstamped },
      context: [],
      reply_to: [],
      compact: false,
      reasoning: { kind: REASONING_ROW.none },
      tool_calls: [],
      output_parts: [
        {
          type: "text",
          text: "Three urgent items arrived overnight.",
          phase: TEXT_PHASE.unmarked,
          source_index: 0
        }
      ],
      automation: { kind: AUTOMATION_ROW.none },
      reactions: [],
      single_bubble: false
    },
    {
      message_id: "wf-turn-1",
      turn_id: "wf-turn-1",
      role: ROLE.interaction,
      content: "**Workflow report** completed cleanly.",
      seq: 3,
      created_at: "2026-12-01T11:05:00.000Z",
      client: { kind: MESSAGE_CLIENT.untracked },
      applied: { kind: STEER_STAMP.unstamped },
      context: [],
      reply_to: [],
      compact: false,
      forwarded_from: { kind: FORWARDED_FROM.original },
      from_chat: { kind: FROM_CHAT.direct },
      connection: { kind: CONNECTION_ROW.none },
      communication: { kind: COMMUNICATION_ROW.none },
      update: { kind: UPDATE_ROW.none },
      agent_result: { kind: AGENT_RESULT_ROW.none },
      automation: { kind: AUTOMATION_ROW.none },
      kind: INTERACTION_KIND.message,
      from: {
        source: INTERACTION_SOURCE.workflow,
        id: "wf-1",
        name: { kind: ACTOR_NAME.named, text: "Nightly sync" }
      },
      to: { kind: SENDER_ADDRESS.unaddressed },
      preview: { kind: INTERACTION_PREVIEW.unpreviewed },
      caused_by: { kind: SENDER_CAUSE.untraced }
    }
  ]);

  expect(projectedRows.some((row) => row.role === TRANSCRIPT_ROLE.automation)).toBe(true);
  expect(
    projectedRows.some((row) => row.role === TRANSCRIPT_ROLE.user && row.sender !== null)
  ).toBe(true);

  historyReplies.set(
    "latest",
    historyPayload(projectedRows, {
      has_more_before: false,
      bounds: { kind: "bounded", before: "auto-turn-1", after: "wf-turn-1" }
    })
  );

  const { ArchivePreview } = await import("@/features/settings/components/archive/ArchivePreview");
  const { queryClient } = await import("@/lib/data/queryClient");
  queryClient.clear();

  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => {
      root.render(
        createElement(ArchivePreview, {
          target: { kind: "chat", session: archivedSession },
          spaceNames: new Map(),
          archivedChats: [archivedSession],
          onBack: () => {},
          onOpenTarget: () => {}
        })
      );
    });
    await waitFor(() => (host.textContent ?? "").includes("Workflow report"));

    const text = host.textContent ?? "";
    expect(text).toContain("Summarize overnight inbox activity");
    expect(text).toContain("Three urgent items arrived overnight.");
    expect(text).toContain("Workflow report completed cleanly.");
    expect(text).not.toContain("**Workflow report**");
    expect(text.indexOf("Summarize overnight inbox activity")).toBeLessThan(
      text.indexOf("Three urgent items arrived overnight.")
    );
    expect(host.querySelectorAll('[data-message-bubble="user"]').length).toBe(0);
    expect(host.querySelectorAll('[data-message-bubble="assistant"]').length).toBe(3);
    expect(host.querySelector("strong")?.textContent).toBe("Workflow report");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    queryClient.clear();
  }
});
