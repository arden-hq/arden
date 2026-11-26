import { isRecord } from "@arden-hq/std/json";
import { toolDataOf, type ToolResult } from "@/stores/tool-result-event";
import { toolDisplay } from "@/domain/tool-display";
import { TOOL_DISPLAY_CARD } from "@/lib/protocolValues/tools";
import { CARD_PAYMENT_REFUSAL } from "@/lib/desktop/bridgeValues";

export function cardRefusalLine(refusal: CardPaymentRefusal, shopHost: string): string {
  switch (refusal) {
    case CARD_PAYMENT_REFUSAL.cancelled:
      return "Touch ID didn’t confirm. Try again, or deny.";
    case CARD_PAYMENT_REFUSAL.shop:
    case CARD_PAYMENT_REFUSAL.tab:
      return `The tab is no longer on ${shopHost}.`;
    case CARD_PAYMENT_REFUSAL.noCard:
      return "This card is no longer saved.";
    case CARD_PAYMENT_REFUSAL.amount:
      return "Arden can’t read this amount.";
    case CARD_PAYMENT_REFUSAL.noTouchId:
      return NO_TOUCH_ID;
    case CARD_PAYMENT_REFUSAL.noApproval:
      return "The payment on this tab has ended. Deny, and ask again to pay.";
    case CARD_PAYMENT_REFUSAL.frame:
      return "The card field is no longer in this frame. Deny, and ask again.";
  }
}

export const AMOUNT_SOURCE = "Arden read the amount on the page.";

export const frameSource = (card: {
  readonly shop_host: string;
  readonly frame_host: string;
}): string => `The card fields on ${card.shop_host} come from ${card.frame_host}.`;

export const NO_TOUCH_ID = "This Mac can’t ask for Touch ID, so Arden can’t use saved cards.";

export interface CardPayment {
  readonly card: string;
  readonly amount: string;
  readonly shop: string;
}

export function cardPaymentFromToolResult(
  event: Pick<ToolResult, "name" | "is_error" | "data">
): CardPayment | undefined {
  if (event.name === undefined || toolDisplay(event.name).card !== TOOL_DISPLAY_CARD.vaultCardPay)
    return undefined;
  const data = toolDataOf(event.data);
  if (event.is_error === true || !isRecord(data)) return undefined;
  const { card_title: card, amount, shop } = data;
  return typeof card === "string" && typeof amount === "string" && typeof shop === "string"
    ? { card, amount, shop }
    : undefined;
}
