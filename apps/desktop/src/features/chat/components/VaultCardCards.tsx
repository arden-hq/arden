import { useState } from "react";
import { APPROVAL_CARD_DETAIL, type ApprovalCardDetail } from "@arden-hq/protocol/chat";
import { ApprovalSections } from "@/components/layout/ApprovalCardParts";
import { ApprovalDecisionRow } from "@/components/domain/ApprovalDecisionRow";
import { CardHead } from "@/components/ui/CardParts";
import { InlineError } from "@/components/ui/InlineError";
import { APPROVAL_DECISION, respondToApproval } from "@/actions/approvals";
import {
  AMOUNT_SOURCE,
  cardRefusalLine,
  frameSource,
  NO_TOUCH_ID
} from "@/domain/approval/vaultCardApproval";
import { useMutationState } from "@/hooks/useMutationState";
import { vaultBridge } from "@/lib/desktop/bridge";
import type { ApprovalState } from "@/stores";
import { useOnMount } from "@/lib/react/useOnMount";

type VaultCardDetailKind =
  | typeof APPROVAL_CARD_DETAIL.vaultCardPay
  | typeof APPROVAL_CARD_DETAIL.vaultCardFrame;

interface CardProps<Kind extends VaultCardDetailKind> {
  approval: ApprovalState;
  card: Extract<ApprovalCardDetail, { readonly kind: Kind }>;
  live: boolean;
  onDismissWith: (reason: "approve" | "reject", run: () => void | Promise<void>) => void;
}

function Title({ approval, fallback }: { approval: ApprovalState; fallback: string }) {
  return (
    <div className="approval-card__heading">
      <CardHead
        title={
          <h3 className="chat-card-title text-ink">{approval.presentation?.title ?? fallback}</h3>
        }
      />
    </div>
  );
}

function useCardStep(
  approval: ApprovalState,
  shopHost: string,
  onDismissWith: CardProps<typeof APPROVAL_CARD_DETAIL.vaultCardPay>["onDismissWith"]
) {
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
      onDismissWith("approve", () =>
        respondToApproval(approval.toolId, true, "", "none", approval.runId)
      );
      return;
    }
    mutation.fail(cardRefusalLine(isRefusal(answer.value) ? answer.value : "cancelled", shopHost));
  };
  const deny = () =>
    onDismissWith("reject", () =>
      respondToApproval(approval.toolId, false, "", "none", approval.runId)
    );
  return { busy: mutation.busy || dismissing, refused: mutation.error, run, deny };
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
    <div className="site-secret-card">
      <Title approval={approval} fallback={`Pay at ${card.shop_host}?`} />
      <ApprovalDecisionRow
        approval={approval}
        disabled={!live || step.busy}
        canApprove={touchId !== false}
        allowDisabled={touchId === undefined}
        context={
          <ApprovalSections kind="secret">
            <div className="text-sm text-ink">{card.card}</div>
            {card.reason && <div className="text-sm text-muted">{card.reason}</div>}
            <div className="text-sm text-muted">{AMOUNT_SOURCE}</div>
            {touchId === false && <div className="text-sm text-muted">{NO_TOUCH_ID}</div>}
            {step.refused && <InlineError>{step.refused}</InlineError>}
          </ApprovalSections>
        }
        onDecision={(decision) => (decision === APPROVAL_DECISION.reject ? step.deny() : pay())}
      />
    </div>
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
    <div className="site-secret-card">
      <Title approval={approval} fallback={`Give your card to ${card.frame_host}?`} />
      <ApprovalDecisionRow
        approval={approval}
        disabled={!live || step.busy}
        context={
          <ApprovalSections kind="secret">
            <div className="text-sm text-ink">{frameSource(card)}</div>
            <div className="text-sm text-muted">Arden does not know this payment company.</div>
            {step.refused && <InlineError>{step.refused}</InlineError>}
          </ApprovalSections>
        }
        onDecision={(decision) => (decision === APPROVAL_DECISION.reject ? step.deny() : allow())}
      />
    </div>
  );
}
