// Run: bun test (from apps/desktop). Cards in the renderer: the Vault dialog's form
// (domain/vault/vaultCards), the pay and frame cards' readers (domain/approval/vaultCardApproval),
// and the settled lines a payment leaves in the chat (domain/approval/doneAction).
import { describe, expect, mock, test } from "bun:test";
import { APPROVAL_FIELD_LABEL, type ApprovalPresentation } from "@arden-hq/protocol/chat";
import { LEGACY_TOOL_DISPLAY } from "@arden-hq/protocol/tools";

void mock.module("@/api/settings", () => ({
  listToolsApi: async () => ({
    tools: [
      { name: "vault_pay", displayName: "Pay with a card", display: { card: "vault_card_pay" } },
      {
        name: "vault_allow_payment_frame",
        displayName: "Payment frame",
        display: { card: "vault_card_frame" }
      }
    ],
    // The catalog is one per process, and test files share the process: it must keep every tool
    // the other files read, or their cards lose their kind when they run after this file.
    unlisted: LEGACY_TOOL_DISPLAY
  })
}));
const { readToolCatalog } = await import("@/domain/tool-display");
await readToolCatalog();
const { billingChoices, cardForm, cardSub, readCardForm } = await import("@/domain/vault/vaultCards");
const { approvalDecisionLabels } = await import("@/domain/approval/approvalDecision");
const { cardPaymentFromToolResult, cardRefusalLine, readVaultCardApproval } = await import(
  "@/domain/approval/vaultCardApproval"
);
const { doneActionOf } = await import("@/domain/approval/doneAction");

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
  });

  test("every refused field says why, in its own words", () => {
    const read = readCardForm(
      {
        number: "4242 4242 4242 4241",
        expiry: "10/26",
        securityCode: "12",
        nameOnCard: "A",
        billingContactId: ""
      },
      NOW
    );
    expect(read).toEqual({
      kind: "refused",
      messages: {
        number: "This is not a valid card number. Check the digits.",
        expiry: "This card has expired.",
        securityCode: "Use the 3 digits of the security code."
      }
    });
    const amex = readCardForm(
      { ...cardForm(), number: "3782 822463 10005", securityCode: "123", expiry: "1/2", nameOnCard: "A" },
      NOW
    );
    expect(amex).toEqual({
      kind: "refused",
      messages: {
        expiry: "Use the month and year, such as 08/28.",
        securityCode: "Use the 4 digits of the security code."
      }
    });
    expect(readCardForm({ ...cardForm(), number: "4242 abcd" }, NOW)).toEqual({
      kind: "refused",
      messages: { number: "Use the 12 to 19 digits on the card." }
    });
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
  });

  test("the row and the billing choices", () => {
    expect(cardSub(SAVED)).toBe("Expires 08/28");
    expect(
      billingChoices([
        { id: "a".repeat(24), name: "Alex Morgan", addressLine1: "12 Marsh Lane", city: "Bristol", savedAt: "" },
        { id: "b".repeat(24), name: "Sam Lee", savedAt: "" }
      ])
    ).toEqual([
      { value: "", label: "None" },
      { value: "a".repeat(24), label: "Alex Morgan, 12 Marsh Lane, Bristol" },
      { value: "b".repeat(24), label: "Sam Lee" }
    ]);
  });
});

const payPresentation = (drop?: string): ApprovalPresentation => ({
  title: "Pay $84.20 at booking.com?",
  fields: [
    { label: APPROVAL_FIELD_LABEL.card, value: "Visa ending 4242" },
    { label: APPROVAL_FIELD_LABEL.reason, value: "You asked me to book the Lisbon hotel." },
    { label: APPROVAL_FIELD_LABEL.amount, value: "84.20 USD" },
    { label: APPROVAL_FIELD_LABEL.shop, value: "https://booking.com" },
    { label: APPROVAL_FIELD_LABEL.tab, value: "tab-1" },
    { label: APPROVAL_FIELD_LABEL.cardId, value: SAVED.id }
  ].filter((field) => field.label !== drop),
  approve_label: "Pay with Touch ID",
  reject_label: "Deny"
});

describe("the pay and frame cards", () => {
  test("the pay card reads every field it needs, and is not drawn without one", () => {
    expect(readVaultCardApproval("vault_pay", payPresentation())).toEqual({
      kind: "pay",
      card: "Visa ending 4242",
      cardId: SAVED.id,
      shop: "https://booking.com",
      shopHost: "booking.com",
      tabRef: "tab-1",
      amount: "84.20",
      currency: "USD",
      reason: "You asked me to book the Lisbon hotel."
    });
    for (const label of ["Card", "Card id", "Shop", "Tab", "Amount"])
      expect(readVaultCardApproval("vault_pay", payPresentation(label))).toBeNull();
    expect(readVaultCardApproval("exec_command", payPresentation())).toBeNull();
  });

  test("the frame card reads the frame's address", () => {
    const presentation: ApprovalPresentation = {
      title: "Give your card to pay.example.com?",
      fields: [
        { label: APPROVAL_FIELD_LABEL.card, value: "Visa ending 4242" },
        { label: APPROVAL_FIELD_LABEL.frame, value: "https://pay.example.com" },
        { label: APPROVAL_FIELD_LABEL.shop, value: "https://booking.com" },
        { label: APPROVAL_FIELD_LABEL.tab, value: "tab-1" },
        { label: APPROVAL_FIELD_LABEL.cardId, value: SAVED.id }
      ]
    };
    expect(readVaultCardApproval("vault_allow_payment_frame", presentation)).toMatchObject({
      kind: "frame",
      frameHost: "pay.example.com"
    });
    expect(
      readVaultCardApproval("vault_allow_payment_frame", {
        ...presentation,
        fields: presentation.fields.filter((field) => field.label !== "Frame")
      })
    ).toBeNull();
  });

  test("the pay card shows the tool's own words, and a refusal in plain words", () => {
    expect(
      approvalDecisionLabels({
        toolId: "t",
        toolName: "vault_pay",
        status: "pending",
        presentation: payPresentation()
      })
    ).toEqual({ approve: "Pay with Touch ID", reject: "Deny" });
    expect(cardRefusalLine("cancelled", "booking.com")).toBe("Touch ID didn’t confirm. Try again, or deny.");
    expect(cardRefusalLine("shop", "booking.com")).toBe("The tab is no longer on booking.com.");
  });
});

describe("the settled line", () => {
  const item = (decision: "approved" | "rejected", extra = {}) => ({
    id: "i",
    kind: "vault_pay",
    target: "",
    args: JSON.stringify({ amount: "84.20", currency: "USD", shop: "https://booking.com" }),
    approval: { by: "user" as const, decision },
    ...extra
  });
  test("approved: what the owner approved, from the tool's result", () => {
    const cardPayment = cardPaymentFromToolResult({
      name: "vault_pay",
      data: { card_title: "Visa ending 4242", amount: "$84.20", shop: "booking.com" }
    });
    expect(doneActionOf(item("approved", { cardPayment }))).toEqual({
      lead: "Approved $84.20 at booking.com with Visa ending 4242"
    });
  });
  test("denied: the payment and the shop", () => {
    expect(doneActionOf(item("rejected"))).toEqual({
      lead: "Pay $84.20 at booking.com, denied"
    });
  });
  test("a frame: allowed once, or denied", () => {
    const frame = (decision: "approved" | "rejected") => ({
      ...item(decision),
      kind: "vault_allow_payment_frame",
      args: JSON.stringify({ frame: "https://pay.example.com" })
    });
    expect(doneActionOf(frame("approved"))).toEqual({ lead: "Allowed pay.example.com once" });
    expect(doneActionOf(frame("rejected"))).toEqual({ lead: "pay.example.com, denied" });
  });
});
