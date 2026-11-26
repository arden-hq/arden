import { overlayOwnsPress } from "@/lib/dom/overlayStack";
import { viewState } from "@/stores/view";
import { useLatest } from "@/lib/react/useLatest";
import { recordChordApproval } from "@/hooks/useApproveChordHint";
import {
  decideCardChord,
  type CardChordAnswer,
  type CardChordKind,
  CARD_CHORD_DECISION_KIND,
  CARD_CHORD_KIND
} from "@/features/chat/lib/cardChord";
import { useSubscription } from "@/lib/react/useSubscription";

interface Claim {
  readonly kind: CardChordKind;
  readonly armedAt: number;
  readonly answer: (event: KeyboardEvent) => CardChordAnswer;
  readonly fire: (event: KeyboardEvent) => void;
}

const claims = new Set<Claim>();

const TEXT_FIELD = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])';

function onKeyDown(event: KeyboardEvent): void {
  const views = Array.from(claims, (claim) => ({
    kind: claim.kind,
    armedAt: claim.armedAt,
    answer: claim.answer(event),
    claim
  }));
  const decision = decideCardChord(
    {
      key: event.key,
      metaKey: event.metaKey,
      ctrlKey: event.ctrlKey,
      shiftKey: event.shiftKey,
      altKey: event.altKey,
      repeat: event.repeat,
      isComposing: event.isComposing,
      keyCode: event.keyCode,
      inTextField: event.target instanceof Element && event.target.closest(TEXT_FIELD) !== null,
      at: event.timeStamp
    },
    views,
    overlayOwnsPress(event.target) || viewState().commandPickerOpen
  );
  if (decision.kind === CARD_CHORD_DECISION_KIND.pass) return;
  event.preventDefault();
  event.stopPropagation();
  if (decision.kind !== CARD_CHORD_DECISION_KIND.fire) return;
  if (decision.claim.claim.kind === CARD_CHORD_KIND.approval) recordChordApproval();
  decision.claim.claim.fire(event);
}

export function useCardChord(
  kind: CardChordKind,
  front: string | undefined,
  answer: (event: KeyboardEvent) => CardChordAnswer,
  fire: (event: KeyboardEvent) => void
): void {
  const latestAnswer = useLatest(answer);
  const latestFire = useLatest(fire);
  useSubscription(() => {
    if (front === undefined) return;
    const claim: Claim = {
      kind,
      armedAt: performance.now(),
      answer: (event) => latestAnswer.current(event),
      fire: (event) => latestFire.current(event)
    };
    if (claims.size === 0) window.addEventListener("keydown", onKeyDown, true);
    claims.add(claim);
    return () => {
      claims.delete(claim);
      if (claims.size === 0) window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [kind, front, latestAnswer, latestFire]);
}
