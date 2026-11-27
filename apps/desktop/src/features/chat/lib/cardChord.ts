const CARD_CHORD_ARM_MS = 400;
const IME_CONSUMED_KEY_CODE = 229;

export type CardChordKind = "queued" | "approval" | "question";

const PRIORITY: readonly CardChordKind[] = ["approval", "question", "queued"];

export type CardChordAnswer = "absent" | "blocked" | "ready";

export interface CardChordPress {
  readonly key: string;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
  readonly repeat: boolean;
  readonly isComposing: boolean;
  readonly keyCode: number;
  readonly inTextField: boolean;
  readonly at: number;
}

export interface CardChordClaimView {
  readonly kind: CardChordKind;
  readonly armedAt: number;
  readonly answer: CardChordAnswer;
}

export type CardChordDecision<C> =
  | { readonly kind: "pass" }
  | { readonly kind: "hold" }
  | { readonly kind: "fire"; readonly claim: C };

const PASS: CardChordDecision<never> = { kind: "pass" };
const HOLD: CardChordDecision<never> = { kind: "hold" };

function isCardChord(press: CardChordPress): boolean {
  return (
    press.key === "Enter" && (press.metaKey || press.ctrlKey) && !press.shiftKey && !press.altKey
  );
}

function isOptionDigit(press: CardChordPress): boolean {
  return (
    /^[1-9]$/.test(press.key) &&
    !press.metaKey &&
    !press.ctrlKey &&
    !press.shiftKey &&
    !press.altKey &&
    !press.inTextField
  );
}

export function decideCardChord<C extends CardChordClaimView>(
  press: CardChordPress,
  claims: readonly C[],
  overlayOpen: boolean
): CardChordDecision<C> {
  const chord = isCardChord(press);
  if (!chord && !isOptionDigit(press)) return PASS;
  if (press.isComposing || press.keyCode === IME_CONSUMED_KEY_CODE) return PASS;
  if (overlayOpen) return PASS;
  for (const kind of PRIORITY) {
    const claim = claims.find(
      (candidate) =>
        candidate.kind === kind && (kind === "question") !== chord && candidate.answer !== "absent"
    );
    if (claim === undefined) continue;
    if (press.repeat) return HOLD;
    if (press.at - claim.armedAt < CARD_CHORD_ARM_MS) return HOLD;
    if (claim.answer === "blocked") return HOLD;
    return { kind: "fire", claim };
  }
  return PASS;
}
