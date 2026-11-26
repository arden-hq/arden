import type { ValueTable } from "@/lib/valueTable";
import { KEY } from "@/lib/dom/keys";
const CARD_CHORD_ARM_MS = 400;
const IME_CONSUMED_KEY_CODE = 229;

export const CARD_CHORD_KIND = {
  queued: "queued",
  approval: "approval",
  question: "question"
} as const;
export type CardChordKind = (typeof CARD_CHORD_KIND)[keyof typeof CARD_CHORD_KIND];

const PRIORITY: readonly CardChordKind[] = [
  CARD_CHORD_KIND.approval,
  CARD_CHORD_KIND.question,
  CARD_CHORD_KIND.queued
];

const CARD_CHORD_ANSWER = { absent: "absent", blocked: "blocked", ready: "ready" } as const;
export type CardChordAnswer = (typeof CARD_CHORD_ANSWER)[keyof typeof CARD_CHORD_ANSWER];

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

export const CARD_CHORD_DECISION_KIND: ValueTable<CardChordDecision<unknown>["kind"]> = {
  hold: "hold",
  pass: "pass",
  fire: "fire"
};

const PASS: CardChordDecision<never> = { kind: "pass" };
const HOLD: CardChordDecision<never> = { kind: "hold" };

function isCardChord(press: CardChordPress): boolean {
  return (
    press.key === KEY.enter && (press.metaKey || press.ctrlKey) && !press.shiftKey && !press.altKey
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
        candidate.kind === kind &&
        (kind === CARD_CHORD_KIND.question) !== chord &&
        candidate.answer !== CARD_CHORD_ANSWER.absent
    );
    if (claim === undefined) continue;
    if (press.repeat) return HOLD;
    if (press.at - claim.armedAt < CARD_CHORD_ARM_MS) return HOLD;
    if (claim.answer === CARD_CHORD_ANSWER.blocked) return HOLD;
    return { kind: "fire", claim };
  }
  return PASS;
}
