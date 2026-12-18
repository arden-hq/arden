import { describe, expect, mock, test } from "bun:test";
import { TOOL_DISPLAY_BY_NAME } from "@arden-hq/protocol/tools";
import type { ActivityItem } from "@/stores/activity-types";
import { UI_ROLE } from "@/stores/message-types";
import { framed, idleHistory, toolResulted, toolStarted } from "./chatEventFixtures";

void mock.module("@/api/settings", () => ({
  listToolsApi: async () => ({
    tools: [
      { name: "vault_pay", displayName: "Pay with a card", display: [{ fact: "card", value: "vault_card_pay" }] },
      {
        name: "vault_allow_payment_frame",
        displayName: "Payment frame",
        display: [{ fact: "card", value: "vault_card_frame" }]
      }
    ],
    unlisted: TOOL_DISPLAY_BY_NAME
  })
}));
const { readToolCatalog } = await import("@/domain/tool-display");
await readToolCatalog();
const { applyLiveTranscriptEvents, liveTranscriptFromHistory } = await import("@/stores/live-transcript");
const { cardForm, readCardForm } = await import("@/domain/vault/vaultCards");
const { cardPaymentFromToolResult } = await import("@/domain/approval/vaultCardApproval");
const { DONE_TOOL, doneActionOf } = await import("@/domain/approval/doneAction");
const { activityItemOf } = await import("@/stores/activity-item");
const attached = (value: Record<string, string>) => ({ kind: "attached", value }) as const;

const NOW = new Date(2026, 10, 17);
const SAVED: SavedVaultCard = {
  id: "c".repeat(24),
  brand: "Visa",
  last4: "4242",
  expiry: "08/28",
  nameOnCard: "Alex Morgan",
  savedAt: NOW.toISOString()
};

describe("the card dialog's form", () => {
  test("a new card is ready once every field but the billing address reads", () => {
    const form = {
      number: "4242 4242 4242 4242",
      expiry: "08/28",
      securityCode: "123",
      nameOnCard: "Alex Morgan",
      billingContactId: ""
    };
    expect(readCardForm(form, NOW)).toEqual({ kind: "ready", card: form });
    expect(readCardForm({ ...form, nameOnCard: "" }, NOW)).toEqual({ kind: "incomplete" });
    expect(readCardForm({ ...form, number: "4242 4242 4242 4241" }, NOW).kind).toBe("refused");
  });

  test("an edit changes only expiry, name and billing, and is unchanged until one differs", () => {
    const form = cardForm(SAVED);
    expect(form).toEqual({
      number: "",
      expiry: "08/28",
      securityCode: "",
      nameOnCard: "Alex Morgan",
      billingContactId: ""
    });
    expect(readCardForm(form, NOW, SAVED)).toEqual({ kind: "unchanged" });
    expect(readCardForm({ ...form, expiry: "09/29" }, NOW, SAVED).kind).toBe("ready");
    expect(readCardForm({ ...form, billingContactId: "b".repeat(24) }, NOW, SAVED).kind).toBe(
      "ready"
    );
  });
});

describe("the settled line", () => {
  const item = (decision: "approved" | "rejected", extra: Partial<ActivityItem> = {}) =>
    activityItemOf({
      id: "i",
      kind: "vault_pay",
      target: "",
      semanticKind: null,
      args: JSON.stringify({ amount: "84.20", currency: "USD", shop: "https://booking.com" }),
      approval: { by: "user", decision, feedback: null, edits: [] },
      ...extra
    });
  test("approved: what the owner approved, from the tool's result", () => {
    const cardPayment = cardPaymentFromToolResult({
      name: "vault_pay",
      is_error: false,
      data: attached({ card_title: "Visa ending 4242", amount: "$84.20", shop: "booking.com" })
    });
    expect(doneActionOf(item("approved", { cardPayment: cardPayment ?? null }))).toEqual({
      lead: "Approved $84.20 at booking.com with Visa ending 4242",
      at: null,
      tool: DONE_TOOL.payment,
      running: false
    });
    expect(
      cardPaymentFromToolResult({
        name: "vault_pay",
        is_error: true,
        data: attached({ card_title: "Visa ending 4242", amount: "$84.20", shop: "booking.com" })
      })
    ).toBeUndefined();
  });
  test("denied: the payment and the shop", () => {
    expect(doneActionOf(item("rejected"))).toEqual({
      lead: "Pay $84.20 at booking.com, denied",
      at: null,
      tool: DONE_TOOL.payment,
      running: false
    });
    const withArgs = (args: object) => item("rejected", { args: JSON.stringify(args) });
    expect(doneActionOf(withArgs({ amount: "lots", currency: "USD", shop: "https://booking.com" }))).toBeNull();
    expect(doneActionOf(withArgs({ amount: "84.20", currency: "USD" }))).toBeNull();
  });
});

test("an action resumes into the same row with its canonical payment approval", () => {
  const sessionId = "action-resume";
  const id = "action";
  const tool = "vault_pay";
  const args = { shop: "https://shop.example", amount: "5", currency: "USD" };
  const initial = liveTranscriptFromHistory(idleHistory({ sessionId }));
  const paused = applyLiveTranscriptEvents(initial, [
    framed(toolStarted(id, "run_action"), { sessionId, sequence: 1 }),
    framed(
      { type: "TOOL_CALL_WAITING", tool_call_id: id, execution: "runtime" },
      { sessionId, sequence: 2 }
    )
  ]).state;
  const pausedRow = paused.messages.get(`activity:${id}`);
  expect(pausedRow?.role === UI_ROLE.activity && pausedRow.activity.items[0]?.waiting).toBe(true);
  const resumed = applyLiveTranscriptEvents(paused, [
    framed(toolStarted(id, "run_action"), { sessionId, sequence: 3 }),
    framed(
      {
        type: "TOOL_CALL_ARGS",
        tool_call_id: id,
        delta: JSON.stringify({ action: tool, input: args }),
        execution: "runtime"
      },
      { sessionId, sequence: 4 }
    ),
    framed(
      { type: "TOOL_CALL_END", tool_call_id: id, execution: "runtime" },
      { sessionId, sequence: 5 }
    ),
    framed(
      {
        ...toolResulted(id, "run_action", "Payment approved"),
        data: {
          kind: "attached",
          value: {
            action_call: {
              tool_call_id: `${id}:action:${tool}`,
              name: tool,
              display_name: "Pay with a card"
            },
            card_title: "Visa ending 4242",
            amount: "5 USD",
            shop: "shop.example",
            approval: { by: "user", decision: "approved" }
          }
        }
      },
      { sessionId, sequence: 6 }
    )
  ]).state;
  const row = resumed.messages.get(`activity:${id}`);
  expect(row?.role).toBe(UI_ROLE.activity);
  if (row?.role !== UI_ROLE.activity) return;
  const [item] = row.activity.items;
  expect(row.activity.items).toHaveLength(1);
  expect(item).toMatchObject({
    id,
    kind: tool,
    toolCallId: `${id}:action:${tool}`,
    waiting: null,
    semanticKind: null,
    args: JSON.stringify(args)
  });
  expect(item === undefined ? null : doneActionOf(item)).toMatchObject({
    tool: "payment",
    running: false
  });
});
