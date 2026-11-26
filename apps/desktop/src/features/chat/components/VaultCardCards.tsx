import { useState } from "react";
import { ApprovalSections } from "@/components/layout/ApprovalCardParts";
import { ApprovalDecisionRow } from "@/components/domain/ApprovalDecisionRow";
import { CardHead } from "@/components/ui/CardParts";
import { InlineError } from "@/components/ui/InlineError";
import { respondToApproval } from "@/actions/approvals";
import {
  AMOUNT_SOURCE,
  cardRefusalLine,
  frameSource,
  NO_TOUCH_ID,
  type VaultCardApproval
} from "@/domain/approval/vaultCardApproval";
import { useMutationState } from "@/hooks/useMutationState";
import { vaultBridge } from "@/lib/desktop/bridge";
import type { ApprovalState } from "@/stores";
import { useOnMount } from "@/lib/react/useOnMount";

interface CardProps<Kind extends VaultCardApproval["kind"]> {
  approval: ApprovalState;
  card: Extract<VaultCardApproval, { kind: Kind }>;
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

/**
 * One payment step on a card: the main process does it (Touch ID, or allowing a frame) and only
 * then is the agent told yes. When it opens nothing, the card stays with the reason under it.
 */
function useCardStep(
  approval: ApprovalState,
  shopHost: string,
  onDismissWith: CardProps<"pay">["onDismissWith"]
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

/**
 * "Pay $84.20 at booking.com?": the card, the agent's reason, Pay with Touch ID / Deny. The
 * main process prompts Touch ID with the shop and the amount; without Touch ID on this Mac the
 * card says so and offers only Deny.
 */
export function PayCard({
  approval,
  card,
  live,
  onDismissWith
}: CardProps<"pay">): React.JSX.Element {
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
  const step = useCardStep(approval, card.shopHost, onDismissWith);
  const pay = () =>
    void step.run(
      (sessionId) =>
        vaultBridge().payWithCard({
          sessionId,
          tabRef: card.tabRef,
          cardId: card.cardId,
          shop: card.shop,
          amount: card.amount,
          currency: card.currency
        }),
      "approved"
    );
  return (
    <div className="site-secret-card">
      <Title approval={approval} fallback={`Pay at ${card.shopHost}?`} />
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
        onDecision={(decision) => (decision === "reject" ? step.deny() : pay())}
      />
    </div>
  );
}

/** "Give your card to pay.example.com?": a payment frame Arden does not know. Allow once / Deny. */
export function FrameCard({
  approval,
  card,
  live,
  onDismissWith
}: CardProps<"frame">): React.JSX.Element {
  const step = useCardStep(approval, card.shopHost, onDismissWith);
  const allow = () =>
    void step.run(
      (sessionId) =>
        vaultBridge().allowCardFrame({
          sessionId,
          tabRef: card.tabRef,
          cardId: card.cardId,
          frame: card.frame
        }),
      "allowed"
    );
  return (
    <div className="site-secret-card">
      <Title approval={approval} fallback={`Give your card to ${card.frameHost}?`} />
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
        onDecision={(decision) => (decision === "reject" ? step.deny() : allow())}
      />
    </div>
  );
}
