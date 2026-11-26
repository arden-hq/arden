import { describe, expect, mock, test } from "bun:test";
import { APPROVAL_FIELD_LABEL, type ApprovalPresentation } from "@arden-hq/protocol/chat";
import { LEGACY_TOOL_DISPLAY } from "@arden-hq/protocol/tools";
import type { ActivityItem } from "@/stores/activity-types";
import { plainField, presentationOf, textOf } from "./approvalPresentationFixture";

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
    unlisted: LEGACY_TOOL_DISPLAY
  })
}));
const { readToolCatalog } = await import("@/domain/tool-display");
await readToolCatalog();
const { cardForm, readCardForm } = await import("@/domain/vault/vaultCards");
const { cardPaymentFromToolResult, readVaultCardApproval } = await import(
  "@/domain/approval/vaultCardApproval"
);
const { doneActionOf } = await import("@/domain/approval/doneAction");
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
const payPresentation = (drop?: string): ApprovalPresentation =>
  presentationOf({
    title: "Pay $84.20 at booking.com?",
    fields: [
      plainField(APPROVAL_FIELD_LABEL.card, "Visa ending 4242"),
      plainField(APPROVAL_FIELD_LABEL.reason, "You asked me to book the Lisbon hotel."),
      plainField(APPROVAL_FIELD_LABEL.amount, "84.20 USD"),
      plainField(APPROVAL_FIELD_LABEL.shop, "https://booking.com"),
      plainField(APPROVAL_FIELD_LABEL.tab, "tab-1"),
      plainField(APPROVAL_FIELD_LABEL.cardId, SAVED.id)
    ].filter((field) => field.label !== drop),
    approve_label: textOf("Pay with Touch ID"),
    reject_label: textOf("Deny")
  });

describe("the pay and frame cards", () => {
  test("the pay card reads every field it needs, and is not drawn without one", () => {
    expect(readVaultCardApproval("vault_pay", payPresentation())).toMatchObject({
      kind: "pay",
      cardId: SAVED.id,
      tabRef: "tab-1",
      amount: "84.20",
      currency: "USD",
      reason: "You asked me to book the Lisbon hotel."
    });
    for (const label of ["Card", "Card id", "Shop", "Tab", "Amount"])
      expect(readVaultCardApproval("vault_pay", payPresentation(label))).toBeNull();
    expect(readVaultCardApproval("exec_command", payPresentation())).toBeNull();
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
      at: null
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
      at: null
    });
    const withArgs = (args: object) => item("rejected", { args: JSON.stringify(args) });
    expect(doneActionOf(withArgs({ amount: "lots", currency: "USD", shop: "https://booking.com" }))).toBeNull();
    expect(doneActionOf(withArgs({ amount: "84.20", currency: "USD" }))).toBeNull();
  });
});
