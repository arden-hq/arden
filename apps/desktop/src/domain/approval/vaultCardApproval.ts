import { APPROVAL_FIELD_LABEL, type ApprovalPresentation } from "@arden-hq/protocol/chat";
import { isRecord } from "@arden-hq/std/json";
import type { ToolResultEvent } from "@/stores/tool-result-event";
import { toolDisplay } from "@/domain/tool-display";

/**
 * A card about paying with a saved card: the payment itself ("pay"), or a payment frame from a
 * company Arden does not know ("frame"). Both name the card, the shop and the tab; what the main
 * process approves is the card's id, never a value.
 */
export type VaultCardApproval =
  | (CardApprovalBase & {
      readonly kind: "pay";
      /** The amount and currency code as the agent gave them: "84.20", "USD". */
      readonly amount: string;
      readonly currency: string;
      readonly reason: string | null;
    })
  | (CardApprovalBase & {
      readonly kind: "frame";
      readonly frame: string;
      readonly frameHost: string;
    });

interface CardApprovalBase {
  /** "Visa ending 4242". */
  readonly card: string;
  readonly cardId: string;
  readonly shop: string;
  readonly shopHost: string;
  readonly tabRef: string;
}

const originHost = (value: string | undefined): string | undefined => {
  if (value === undefined || !URL.canParse(value)) return undefined;
  const url = new URL(value);
  return url.origin === value ? url.host : undefined;
};

export function readVaultCardApproval(
  toolName: string,
  presentation: ApprovalPresentation | null | undefined
): VaultCardApproval | null {
  const kind = toolDisplay(toolName).card;
  if ((kind !== "vault_card_pay" && kind !== "vault_card_frame") || !presentation) return null;
  const field = (label: string) => presentation.fields.find((row) => row.label === label)?.value;
  const card = field(APPROVAL_FIELD_LABEL.card);
  const cardId = field(APPROVAL_FIELD_LABEL.cardId);
  const shop = field(APPROVAL_FIELD_LABEL.shop);
  const shopHost = originHost(shop);
  const tabRef = field(APPROVAL_FIELD_LABEL.tab);
  if (
    card === undefined ||
    cardId === undefined ||
    shop === undefined ||
    shopHost === undefined ||
    tabRef === undefined
  )
    return null;
  const base = { card, cardId, shop, shopHost, tabRef };
  if (kind === "vault_card_frame") {
    const frame = field(APPROVAL_FIELD_LABEL.frame);
    const frameHost = originHost(frame);
    return frame === undefined || frameHost === undefined
      ? null
      : { ...base, kind: "frame", frame, frameHost };
  }
  const [amount, currency, ...rest] = (field(APPROVAL_FIELD_LABEL.amount) ?? "").split(" ");
  if (amount === undefined || currency === undefined || amount === "" || rest.length > 0)
    return null;
  return {
    ...base,
    kind: "pay",
    amount,
    currency,
    reason: field(APPROVAL_FIELD_LABEL.reason) ?? null
  };
}

/** What a payment step that opened nothing says on its card, by the main process's reason. */
export function cardRefusalLine(refusal: CardPaymentRefusal, shopHost: string): string {
  switch (refusal) {
    case "cancelled":
      return "Touch ID didn’t confirm. Try again, or deny.";
    case "shop":
    case "tab":
      return `The tab is no longer on ${shopHost}.`;
    case "no_card":
      return "This card is no longer saved.";
    case "amount":
      return "Arden can’t read this amount.";
    case "no_touch_id":
      return NO_TOUCH_ID;
    case "no_approval":
      return "The payment on this tab has ended. Deny, and ask again to pay.";
    case "frame":
      return "The card field is no longer in this frame. Deny, and ask again.";
  }
}

/** Where the amount on the pay card comes from: the page, as read for Arden, not checked by it. */
export const AMOUNT_SOURCE = "Arden read the amount on the page.";

/** What Arden checked before raising the frame card: where the shop's card fields come from. */
export const frameSource = (card: {
  readonly shopHost: string;
  readonly frameHost: string;
}): string => `The card fields on ${card.shopHost} come from ${card.frameHost}.`;

/** Without Touch ID on this Mac, the pay card offers only Deny and says why. */
export const NO_TOUCH_ID = "This Mac can’t ask for Touch ID, so Arden can’t use saved cards.";

/** What a payment the owner approved reads as in the chat afterwards (the pay tool's result). */
export interface CardPayment {
  /** "Visa ending 4242". */
  readonly card: string;
  /** "$84.20". */
  readonly amount: string;
  /** "booking.com". */
  readonly shop: string;
}

export function cardPaymentFromToolResult(
  event: Pick<ToolResultEvent, "name" | "is_error" | "data">
): CardPayment | undefined {
  if (event.name === undefined || toolDisplay(event.name).card !== "vault_card_pay")
    return undefined;
  if (event.is_error === true || !isRecord(event.data)) return undefined;
  const { card_title: card, amount, shop } = event.data;
  return typeof card === "string" && typeof amount === "string" && typeof shop === "string"
    ? { card, amount, shop }
    : undefined;
}
