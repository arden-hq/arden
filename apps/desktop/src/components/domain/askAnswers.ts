import { questionRecord, recordKey } from "@/domain/chat/continuity";
import {
  answerSaid,
  answerWords,
  OFFER_SAVED,
  QUESTION_PART,
  type RunQuestion as Question
} from "@arden-hq/protocol/runs";
import { resolutionOf } from "@/domain/run/runQuestion";
import { savedPlace } from "@/lib/format/savedIn";
import { RUN_QUESTION_ANSWER as RUN_QUESTION_ANSWER_KIND } from "@arden-hq/protocol/runs";

export const OFFER_CLOSE = "Not now";

export function answerText(question: Question): string {
  const answer = resolutionOf(question)?.answer;
  if (answer === undefined) return "Skipped";
  const offer = question.permission_offer;
  if (offer.kind === QUESTION_PART.present && offer.saved.kind === OFFER_SAVED.saved)
    return `Saved ${savedPlace(offer.saved.place)}`;
  const said = answerSaid(question.content.choices, answer);
  if (said !== undefined) return answerWords(said);
  if (answer.kind === RUN_QUESTION_ANSWER_KIND.hold) return "Kept on hold";
  return question.permission_offer.kind === QUESTION_PART.none ? "Skipped" : OFFER_CLOSE;
}

export function chosenIds(question: Question): readonly string[] {
  const answer = resolutionOf(question)?.answer;
  if (answer === undefined) return [];
  switch (answer.kind) {
    case RUN_QUESTION_ANSWER_KIND.choice:
      return [answer.choice_id];
    case RUN_QUESTION_ANSWER_KIND.choices:
      return answer.choice_ids;
    case RUN_QUESTION_ANSWER_KIND.text:
    case RUN_QUESTION_ANSWER_KIND.hold:
    case RUN_QUESTION_ANSWER_KIND.dismiss:
      return [];
  }
}

export function continuityRecordKey(question: Question, owned: boolean): string | undefined {
  if (!owned) return undefined;
  const record = questionRecord(question);
  return record === null ? undefined : recordKey(record);
}
