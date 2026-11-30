import { describe, expect, test } from "bun:test";
import { activityItemOf } from "@/stores/activity-item";
import { activityRow } from "@/stores/ui-message";
import {
  reduceDecisionAnswered,
  reduceDecisionStarted,
  reduceReadSettled,
  reduceReadStarted
} from "@/stores/run-asks";
import { commitChanged, commitRebuilt } from "@/stores/transcript-commit";
import { getState } from "@/stores";
import type { ActivityItem, ApprovalState } from "@/stores/activity-types";
import type { UiMessage } from "@/stores/message-types";
import type { State } from "@/stores/types";

describe("Wave 3 store invariants", () => {
  test("reduceReadSettled preserves in-flight unnamed answering receipts so reduceDecisionAnswered completes", () => {
    const base = getState();
    const card: ApprovalState = {
      toolId: "tool1",
      toolName: "write_file",
      presentation: null,
      path: null,
      diff: null,
      preview: null,
      status: "pending",
      source: null,
      askedAt: null,
      runId: "r1",
      sessionId: "s1",
      action: "write",
      rulePlaces: [],
      canAttachFolderToSpace: false,
      work: null,
      actions: {
        kind: "permission",
        headline: "Allow write?",
        primary: { label: "Allow once", decision: "approve" },
        reject: { label: "Deny", decision: "reject" },
        standing: [],
        alternative: { kind: "none" },
        editable: false,
        allows_shortcut: true,
        detail: { kind: "none" }
      }
    };
    const address = {
      kind: "approval" as const,
      sessionId: "s1",
      runId: "r1",
      toolId: "tool1",
      askedAt: null
    };
    let state: State = {
      ...base,
      currentSessionId: "s1",
      pendingApprovals: [card],
      pendingConnections: [],
      focusedApproval: { runId: "r1", toolId: "tool1" },
      decisionReceipts: []
    };
    const attempt = { address, attempt: "attempt-1", sessionId: "s1" };
    state = { ...state, ...reduceDecisionStarted(state, attempt) };
    state = {
      ...state,
      ...reduceReadStarted(state, { read: "read-1", projection: "p1", calls: [address] })
    };
    state = {
      ...state,
      ...reduceReadSettled(state, "read-1", {
        pendingApprovals: [{ ...card, askedAt: "2026-11-30T00:00:00Z" }],
        pendingConnections: []
      })
    };
    const patch = reduceDecisionAnswered(state, attempt);
    expect(patch.pendingApprovals).toEqual([]);
    expect(patch.decisionReceipts?.some((receipt) => receipt.state === "answered")).toBe(true);
  });

  test("commitChanged matches commitRebuilt when a child is inserted before an existing sibling or reparented", () => {
    const makeTool = (id: string, parentToolId?: string): ActivityItem =>
      activityItemOf({
        id,
        kind: "tool",
        target: id,
        semanticKind: null,
        ...(parentToolId === undefined ? {} : { parentToolId })
      });
    const makeRow = (items: ActivityItem[]): UiMessage =>
      activityRow({
        id: "m1",
        content: "",
        activity: { items, label: "Called", done: false }
      });
    const beforeMessages = new Map<string, UiMessage>([
      ["m1", makeRow([makeTool("p"), makeTool("q"), makeTool("old-child", "p")])]
    ]);
    const initial = commitRebuilt(
      {
        messages: new Map(),
        order: [],
        transcriptDisplay: new Map(),
        activityItemIndex: new Map(),
        activityChildrenIndex: new Map()
      },
      beforeMessages,
      ["m1"]
    );
    const insertedBefore = new Map<string, UiMessage>([
      [
        "m1",
        makeRow([
          makeTool("p"),
          makeTool("q"),
          makeTool("new-child", "p"),
          makeTool("old-child", "p")
        ])
      ]
    ]);
    const incInsert = commitChanged(initial, insertedBefore, ["m1"]);
    const fullInsert = commitRebuilt(initial, insertedBefore, ["m1"]);
    expect(incInsert.activityChildrenIndex).toEqual(fullInsert.activityChildrenIndex);

    const reparented = new Map<string, UiMessage>([
      ["m1", makeRow([makeTool("p"), makeTool("q"), makeTool("old-child", "q")])]
    ]);
    const incReparent = commitChanged(initial, reparented, ["m1"]);
    const fullReparent = commitRebuilt(initial, reparented, ["m1"]);
    expect(incReparent.activityChildrenIndex).toEqual(fullReparent.activityChildrenIndex);
  });
});
