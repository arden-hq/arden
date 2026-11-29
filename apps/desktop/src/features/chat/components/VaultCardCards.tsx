import { useState } from "react";
import { APPROVAL_CARD_DETAIL, type ApprovalCardDetail } from "@arden-hq/protocol/chat";
import { APPROVAL_DECISION } from "@/actions/approvals";
import { InlineError } from "@/components/ui/InlineError";
import {
  AMOUNT_SOURCE,
  NO_TOUCH_ID,
  cardRefusalLine,
  frameSource
} from "@/domain/approval/vaultCardApproval";
import { useMutationState } from "@/hooks/useMutationState";
import { vaultBridge } from "@/lib/desktop/bridge";
import { useOnMount } from "@/lib/react/useOnMount";
import type { ApprovalState } from "@/stores";
import { SecretApprovalCard } from "./SecretApprovalCard";
import { dismissApprovalOutcome, type ApprovalDismiss } from "./chatApprovals";

type VaultCardDetailKind =
  | typeof APPROVAL_CARD_DETAIL.vaultCardPay
  | typeof APPROVAL_CARD_DETAIL.vaultCardFrame;

interface CardProps<Kind extends VaultCardDetailKind> {
  approval: ApprovalState;
  card: Extract<ApprovalCardDetail, { readonly kind: Kind }>;
  live: boolean;
  onDismissWith: ApprovalDismiss;
}

const REFUSALS: ReadonlySet<string> = new Set<CardPaymentRefusal>([
  "no_touch_id",
  "no_card",
  "tab",
  "shop",
  "amount",
  "cancelled",
  "no_approval",
  "frame"
]);
const isRefusal = (answer: string): answer is CardPaymentRefusal => REFUSALS.has(answer);

function useCardStep(approval: ApprovalState, shopHost: string, onDismissWith: ApprovalDismiss) {
  const mutation = useMutationState();
  const [dismissing, setDismissing] = useState(false);
  const run = async (step: (sessionId: string) => Promise<string>, done: string) => {
    if (mutation.busy || dismissing) return;
    const { sessionId } = approval;
    if (sessionId === null) {
      mutation.fail(cardRefusalLine("no_approval", shopHost));
      return;
    }
    const answer: { value: string } = { value: "cancelled" };
    const ran = await mutation.run(async () => {
      answer.value = await step(sessionId);
    });
    if (ran && answer.value === done) {
      setDismissing(true);
      dismissApprovalOutcome(approval, true, onDismissWith);
      return;
    }
    mutation.fail(cardRefusalLine(isRefusal(answer.value) ? answer.value : "cancelled", shopHost));
  };
  return {
    busy: mutation.busy || dismissing,
    refused: mutation.error,
    run,
    deny: () => dismissApprovalOutcome(approval, false, onDismissWith)
  };
}

export function PayCard({
  approval,
  card,
  live,
  onDismissWith
}: CardProps<typeof APPROVAL_CARD_DETAIL.vaultCardPay>): React.JSX.Element {
  const [touchId, setTouchId] = useState<boolean | undefined>();
  useOnMount(() => {
    let current = true;
    vaultBridge()
      .canPayWithCard()
      .then(
        (can) => current && setTouchId(can),
        () => current && setTouchId(false)
      );
    return () => {
      current = false;
    };
  });
  const step = useCardStep(approval, card.shop_host, onDismissWith);
  const pay = () =>
    void step.run(
      (sessionId) =>
        vaultBridge().payWithCard({
          sessionId,
          tabRef: card.tab_ref,
          cardId: card.card_id,
          shop: card.shop,
          amount: card.amount,
          currency: card.currency
        }),
      "approved"
    );
  return (
    <SecretApprovalCard
      approval={approval}
      fallbackTitle={`Pay at ${card.shop_host}?`}
      disabled={!live || step.busy}
      canApprove={touchId !== false}
      allowDisabled={touchId === undefined}
      onDecision={(decision) => (decision === APPROVAL_DECISION.reject ? step.deny() : pay())}
    >
      <div className="text-fixed-label leading-[calc(1.25/0.875)] text-ink">{card.card}</div>
      {card.reason && (
        <div className="text-fixed-label leading-[calc(1.25/0.875)] text-muted">{card.reason}</div>
      )}
      <div className="text-fixed-label leading-[calc(1.25/0.875)] text-muted">{AMOUNT_SOURCE}</div>
      {touchId === false && (
        <div className="text-fixed-label leading-[calc(1.25/0.875)] text-muted">{NO_TOUCH_ID}</div>
      )}
      {step.refused && <InlineError>{step.refused}</InlineError>}
    </SecretApprovalCard>
  );
}

export function FrameCard({
  approval,
  card,
  live,
  onDismissWith
}: CardProps<typeof APPROVAL_CARD_DETAIL.vaultCardFrame>): React.JSX.Element {
  const step = useCardStep(approval, card.shop_host, onDismissWith);
  const allow = () =>
    void step.run(
      (sessionId) =>
        vaultBridge().allowCardFrame({
          sessionId,
          tabRef: card.tab_ref,
          cardId: card.card_id,
          frame: card.frame
        }),
      "allowed"
    );
  return (
    <SecretApprovalCard
      approval={approval}
      fallbackTitle={`Give your card to ${card.frame_host}?`}
      disabled={!live || step.busy}
      onDecision={(decision) => (decision === APPROVAL_DECISION.reject ? step.deny() : allow())}
    >
      <div className="text-fixed-label leading-[calc(1.25/0.875)] text-ink">
        {frameSource(card)}
      </div>
      <div className="text-fixed-label leading-[calc(1.25/0.875)] text-muted">
        Arden does not know this payment company.
      </div>
      {step.refused && <InlineError>{step.refused}</InlineError>}
    </SecretApprovalCard>
  );
}
