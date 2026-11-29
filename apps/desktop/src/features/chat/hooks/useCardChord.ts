import { overlayOwnsPress } from "@/lib/dom/overlayStack";
import { viewState } from "@/stores/view";
import { useLatest } from "@/lib/react/useLatest";
import { recordChordApproval } from "@/hooks/useApproveChordHint";
import { useSubscription } from "@/lib/react/useSubscription";

const CARD_CHORD_ARM_MS = 400;
const IME_CONSUMED_KEY_CODE = 229;

export type CardChordKind = "queued" | "approval" | "question";
export type CardChordAnswer = "absent" | "blocked" | "ready";

const PRIORITY: readonly CardChordKind[] = ["approval", "question", "queued"];
const TEXT_FIELD = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])';

interface Claim {
  readonly kind: CardChordKind;
  readonly armedAt: number;
  readonly answer: (event: KeyboardEvent) => CardChordAnswer;
  readonly fire: (event: KeyboardEvent) => void;
}

const claims = new Set<Claim>();

function onKeyDown(event: KeyboardEvent): void {
  const chord =
    event.key === "Enter" && (event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey;
  const digit =
    !chord &&
    /^[1-9]$/.test(event.key) &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey &&
    !(event.target instanceof Element && event.target.closest(TEXT_FIELD) !== null);
  if ((!chord && !digit) || event.isComposing || event.keyCode === IME_CONSUMED_KEY_CODE) return;
  if (overlayOwnsPress(event.target) || viewState().commandPickerOpen) return;

  for (const kind of PRIORITY) {
    let matched: { claim: Claim; answer: CardChordAnswer } | undefined;
    for (const claim of claims) {
      if (claim.kind !== kind || (kind === "question") === chord) continue;
      const answer = claim.answer(event);
      if (answer !== "absent") {
        matched = { claim, answer };
        break;
      }
    }
    if (matched === undefined) continue;
    event.preventDefault();
    event.stopPropagation();
    if (
      event.repeat ||
      event.timeStamp - matched.claim.armedAt < CARD_CHORD_ARM_MS ||
      matched.answer === "blocked"
    )
      return;
    if (matched.claim.kind === "approval") recordChordApproval();
    matched.claim.fire(event);
    return;
  }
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
