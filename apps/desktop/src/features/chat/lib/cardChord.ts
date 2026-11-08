const CARD_CHORD_ARM_MS = 400;

const PRIORITY = ["approval", "question", "queued"] as const;
export type CardChordKind = (typeof PRIORITY)[number];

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

const PASS = { kind: "pass" } as const;
const HOLD = { kind: "hold" } as const;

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
  // 229 is what Chromium reports for a key the IME consumed.
  if (press.isComposing || press.keyCode === 229) return PASS;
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
