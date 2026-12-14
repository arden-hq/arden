import { questionRecord, recordKey } from "@/domain/chat/continuity";
import {
  answerSaid,
  OFFER_SAVED,
  QUESTION_PART,
  QUESTION_TEXT,
  QUESTION_TIMER_FALLBACK,
  type RunQuestion as Question
} from "@arden-hq/protocol/runs";
import { timerTook } from "@/domain/run/answeredStretches";
import { resolutionOf, timerOf } from "@/domain/run/runQuestion";
import { savedPlace } from "@/lib/format/savedIn";
import { RUN_QUESTION_ANSWER as RUN_QUESTION_ANSWER_KIND } from "@arden-hq/protocol/runs";

export const OFFER_CLOSE = "Not now";

export type SettledOutcome =
  | { readonly kind: "picked"; readonly labels: readonly string[]; readonly typed: string | null }
  | { readonly kind: "typed"; readonly text: string }
  | { readonly kind: "done"; readonly words: string }
  | { readonly kind: "quiet"; readonly words: string };

const quiet = (words: string): SettledOutcome => ({ kind: "quiet", words });

export function settledOutcome(question: Question): SettledOutcome {
  const timer = timerOf(question);
  if (timer !== undefined && timerTook(question)) {
    if (timer.fallback.kind !== QUESTION_TIMER_FALLBACK.choice) return quiet("Skipped");
    const choiceId = timer.fallback.choice_id;
    const fallback = question.content.choices.find((choice) => choice.id === choiceId);
    return fallback === undefined
      ? quiet("Skipped")
      : { kind: "picked", labels: [fallback.label], typed: null };
  }
  const answer = resolutionOf(question)?.answer;
  if (answer === undefined) return quiet("Skipped");
  const offer = question.permission_offer;
  if (offer.kind === QUESTION_PART.present && offer.saved.kind === OFFER_SAVED.saved)
    return { kind: "done", words: `Saved ${savedPlace(offer.saved.place)}` };
  const said = answerSaid(question.content.choices, answer);
  if (said !== undefined) {
    const typed = said.typed.kind === QUESTION_TEXT.given ? said.typed.text.trim() : "";
    if (said.chosen.length > 0)
      return { kind: "picked", labels: said.chosen, typed: typed === "" ? null : typed };
    return typed === "" ? quiet("Skipped") : { kind: "typed", text: typed };
  }
  if (answer.kind === RUN_QUESTION_ANSWER_KIND.hold) return quiet("Kept on hold");
  if (answer.kind === RUN_QUESTION_ANSWER_KIND.cancel) return quiet("Cancelled Task");
  return quiet(offer.kind === QUESTION_PART.none ? "Skipped" : OFFER_CLOSE);
}

export function answerText(question: Question): string {
  const outcome = settledOutcome(question);
  switch (outcome.kind) {
    case "picked":
      return [outcome.labels.join(", "), outcome.typed ?? ""].filter(Boolean).join("; ");
    case "typed":
      return outcome.text;
    case "done":
    case "quiet":
      return outcome.words;
  }
}

export function continuityRecordKey(question: Question, owned: boolean): string | undefined {
  if (!owned) return undefined;
  const record = questionRecord(question);
  return record === null ? undefined : recordKey(record);
}
