import { describe, expect, test } from "bun:test";
import { INBOX_ITEM_SOURCE, INBOX_SPACE, type InboxBlockedTaskItem } from "@arden-hq/protocol/inbox";
import { rowMeta, rowTitle } from "@/domain/inbox/inboxView";

function makeBlockedTask(overrides: Partial<InboxBlockedTaskItem> = {}): InboxBlockedTaskItem {
  return {
    key: "task:work:space-1:aws-bill",
    group_key: "space:space-1",
    at: "2026-12-09T02:57:36.262Z",
    counted: false,
    unread: true,
    read_mark: { kind: "unmarked" },
    source: INBOX_ITEM_SOURCE.blocked_task,
    space: { kind: INBOX_SPACE.space, space_id: "space-1", title: "Main" },
    item_id: "work:space-1:aws-bill",
    stable_key: "aws-bill",
    numbering: { kind: "numbered", seq: 2 },
    text: "Resolve the $988.04 AWS bill",
    waiting_on: "external",
    ask: { kind: "unasked" },
    reason: { kind: "none" },
    ...overrides
  };
}

describe("blocked_task Inbox projection", () => {
  test("prefers ask text, then stated block reason, then task title", () => {
    expect(
      rowTitle(
        makeBlockedTask({
          ask: { kind: "asked", text: "Confirm country for follow-up", at: "2026-12-09T02:00:00Z" },
          reason: { kind: "stated", text: "Wait for AWS Billing reply" }
        })
      )
    ).toBe("Confirm country for follow-up");

    expect(
      rowTitle(
        makeBlockedTask({
          reason: { kind: "stated", text: "Wait for AWS Billing reply on case 179676339200144." }
        })
      )
    ).toBe("Wait for AWS Billing reply on case 179676339200144.");

    expect(rowTitle(makeBlockedTask())).toBe("Resolve the $988.04 AWS bill");
  });

  test("shows ticket label and waiting party in rowMeta", () => {
    expect(rowMeta(makeBlockedTask({ waiting_on: "external" }))).toEqual([
      { text: "MAI-2", mono: true },
      { text: "Waiting on external", mono: false }
    ]);

    expect(rowMeta(makeBlockedTask({ waiting_on: "you" }))).toEqual([
      { text: "MAI-2", mono: true },
      { text: "Waiting on you", mono: false }
    ]);
  });
});
