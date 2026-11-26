import { APPROVAL_FIELD_LABEL, type ApprovalPresentation } from "@arden-hq/protocol/chat";
import { isRecord } from "@arden-hq/std/json";
import { toolDataOf, type ToolResult } from "@/stores/tool-result-event";
import { toolDisplay } from "@/domain/tool-display";
import { TOOL_DISPLAY_CARD } from "@/lib/protocolValues/tools";
import { CARD_PAYMENT_REFUSAL } from "@/lib/desktop/bridgeValues";

export const VAULT_CARD_APPROVAL_KIND = { frame: "frame", pay: "pay" } as const;

export type VaultCardApproval =
  | (CardApprovalBase & {
      readonly kind: typeof VAULT_CARD_APPROVAL_KIND.pay;
      readonly amount: string;
      readonly currency: string;
      readonly reason: string | null;
    })
  | (CardApprovalBase & {
      readonly kind: typeof VAULT_CARD_APPROVAL_KIND.frame;
      readonly frame: string;
      readonly frameHost: string;
    });

interface CardApprovalBase {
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
  if (
    (kind !== TOOL_DISPLAY_CARD.vaultCardPay && kind !== TOOL_DISPLAY_CARD.vaultCardFrame) ||
    !presentation
  )
    return null;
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
  if (kind === TOOL_DISPLAY_CARD.vaultCardFrame) {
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
  readonly shopHost: string;
  readonly frameHost: string;
}): string => `The card fields on ${card.shopHost} come from ${card.frameHost}.`;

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
