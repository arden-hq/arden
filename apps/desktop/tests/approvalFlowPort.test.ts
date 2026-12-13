import { afterAll, describe, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { TOOL_DISPLAY_BY_NAME } from "@arden-hq/protocol/tools";
import {
  APPROVAL_ACTION_KIND,
  APPROVAL_ALTERNATIVE,
  APPROVAL_CARD_DETAIL
} from "@arden-hq/protocol/chat";
import type { ActivityItem, ApprovalState } from "@/stores/activity-types";
import { getState } from "@/stores";
import { approvalsAwaitingDecision } from "@/stores/decision-receipts";
import {
  reduceAnsweredForgotten,
  reduceDecisionAnswered,
  reduceDecisionFailed,
  reduceDecisionStarted
} from "@/stores/run-asks";
import {
  dropReview,
  holdReview,
  reviewKey,
  REVIEW_AS_ASKED,
  REVIEW_CHOICE,
  REVIEW_ONCE,
  useReviewedApprovals,
  type ReviewedApproval
} from "@/stores/reviewed-approvals";
import { clearChatDock, writeChatDock } from "@/features/chat/lib/messageShared";

const ownedDom = !GlobalRegistrator.isRegistered;
if (ownedDom) GlobalRegistrator.register();
afterAll(() => {
  if (ownedDom) void GlobalRegistrator.unregister();
});

void mock.module("@/api/settings", () => ({
  listToolsApi: async () => ({
    tools: [
      { name: "gmail_send", displayName: "Send email", display: [{ fact: "mail", value: "send" }] },
      {
        name: "calendar_create",
        displayName: "Create event",
        display: [{ fact: "card", value: "calendar" }]
      }
    ],
    unlisted: TOOL_DISPLAY_BY_NAME
  })
}));
const { readToolCatalog } = await import("@/domain/tool-display");
await readToolCatalog();
const { DONE_TOOL, reviewedDoneAction } = await import("@/domain/approval/doneAction");
const { activityItemOf } = await import("@/stores/activity-item");

function makeApproval(overrides: Partial<ApprovalState> = {}): ApprovalState {
  return {
    toolId: "tool-1",
    toolName: "gmail_send",
    runId: "run-1",
    sessionId: "sess-1",
    askedAt: "2026-12-05T10:42:00.000Z",
    source: "run",
    status: "pending",
    path: "",
    diff: null,
    preview: "",
    action: "mail.send",
    rulePlaces: [],
    canAttachFolderToSpace: false,
    work: null,
    presentation: null,
    actions: {
      kind: APPROVAL_ACTION_KIND.permission,
      headline: "Send email",
      primary: { decision: "approve", label: "Send" },
      reject: { decision: "reject", label: "Deny" },
      standing: [],
      alternative: { kind: APPROVAL_ALTERNATIVE.none },
      editable: false,
      allows_shortcut: true,
      detail: { kind: APPROVAL_CARD_DETAIL.none }
    },
    ...overrides
  };
}

describe("optimistic approval dismissal", () => {
  test("hides approval on answering, survives mid-flight snapshots, and rolls back on failure", () => {
    const approval = makeApproval();
    const base = { ...getState(), pendingApprovals: [approval], decisionReceipts: [] };
    const attempt = {
      address: {
        kind: "approval" as const,
        runId: "run-1",
        toolId: "tool-1",
        askedAt: approval.askedAt ?? null
      },
      sessionId: "sess-1",
      attempt: "attempt-1"
    };

    expect(approvalsAwaitingDecision(base.pendingApprovals, base.decisionReceipts)).toHaveLength(1);

    const answering = { ...base, ...reduceDecisionStarted(base, attempt) };
    expect(
      approvalsAwaitingDecision(answering.pendingApprovals, answering.decisionReceipts)
    ).toHaveLength(0);

    const afterSnapshot = {
      ...answering,
      ...reduceAnsweredForgotten(answering, "sess-1", {
        pendingApprovals: [approval],
        pendingConnections: [],
        listed: [attempt.address]
      })
    };
    expect(
      approvalsAwaitingDecision(afterSnapshot.pendingApprovals, afterSnapshot.decisionReceipts)
    ).toHaveLength(0);

    const failed = { ...afterSnapshot, ...reduceDecisionFailed(afterSnapshot, attempt) };
    expect(
      approvalsAwaitingDecision(failed.pendingApprovals, failed.decisionReceipts)
    ).toHaveLength(1);

    const answered = { ...answering, ...reduceDecisionAnswered(answering, attempt) };
    expect(
      approvalsAwaitingDecision(answered.pendingApprovals, answered.decisionReceipts)
    ).toHaveLength(0);
  });
});

describe("optimistic settled approval receipts", () => {
  const mailItem = (extra: Partial<ActivityItem> = {}) =>
    activityItemOf({
      id: "tool-mail",
      kind: "gmail_send",
      target: "",
      semanticKind: null,
      args: JSON.stringify({ recipient: "Maya Lin" }),
      ...extra
    });

  const calendarItem = (extra: Partial<ActivityItem> = {}) =>
    activityItemOf({
      id: "tool-cal",
      kind: "calendar_create",
      target: "",
      semanticKind: null,
      args: JSON.stringify({ title: "Q3 Launch Dry Run" }),
      ...extra
    });

  test("produces sending, draft, and denied receipts immediately before server confirmation", () => {
    expect(reviewedDoneAction(mailItem(), "allow")).toEqual({
      lead: "Email to Maya Lin, sending",
      at: null,
      tool: DONE_TOOL.mail,
      running: true
    });
    expect(reviewedDoneAction(mailItem(), "draft")).toEqual({
      lead: "Email to Maya Lin, saving as a draft",
      at: null,
      tool: DONE_TOOL.mail,
      running: true
    });
    expect(reviewedDoneAction(mailItem(), "deny")).toEqual({
      lead: "Email to Maya Lin, denied",
      at: null,
      tool: DONE_TOOL.mail,
      running: false
    });
    expect(reviewedDoneAction(calendarItem(), "allow")).toEqual({
      lead: "Q3 Launch Dry Run, saving",
      at: null,
      tool: DONE_TOOL.calendar,
      running: true
    });
    expect(reviewedDoneAction(calendarItem(), "deny")).toEqual({
      lead: "Q3 Launch Dry Run, denied",
      at: null,
      tool: DONE_TOOL.calendar,
      running: false
    });
  });

  test("holdReview and dropReview track optimistic reviews without dropping newer entries", () => {
    const first: ReviewedApproval = {
      approval: makeApproval({ toolId: "tool-review-1" }),
      choice: REVIEW_CHOICE.allow,
      grant: REVIEW_ONCE,
      edits: REVIEW_AS_ASKED
    };
    const second: ReviewedApproval = {
      ...first,
      choice: REVIEW_CHOICE.deny
    };
    holdReview(first);
    expect(useReviewedApprovals.getState().byTool.get(reviewKey(first.approval))).toBe(first);
    holdReview(second);
    dropReview(first);
    expect(useReviewedApprovals.getState().byTool.get(reviewKey(first.approval))).toBe(second);
    dropReview(second);
    expect(useReviewedApprovals.getState().byTool.get(reviewKey(first.approval))).toBeUndefined();
  });
});

describe("overlay dock room reporting", () => {
  test("writes --chat-dock-h on .board-chat and still clears it after card detaches", () => {
    const host = document.createElement("div");
    host.className = "board-chat";
    const card = document.createElement("section");
    host.appendChild(card);
    document.body.appendChild(host);
    try {
      writeChatDock(card, 240);
      expect(host.style.getPropertyValue("--chat-dock-h")).toBe("calc(240px + var(--space-2))");
      expect(host.style.getPropertyValue("--chat-bottom-h")).toBe("");

      card.remove();
      writeChatDock(card, 0);
      expect(host.style.getPropertyValue("--chat-dock-h")).toBe("0px");

      clearChatDock(host);
      expect(host.style.getPropertyValue("--chat-dock-h")).toBe("");
    } finally {
      host.remove();
    }
  });
});
