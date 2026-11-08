import { questionRecord, recordKey } from "@/domain/chat/continuity";
import { answerSaid, answerWords, type RunQuestion as Question } from "@arden-hq/protocol/runs";
import { savedPlace } from "@/lib/format/savedIn";

export const OFFER_CLOSE = "Not now";

export function answerText(question: Question): string {
  const answer = question.resolution?.answer;
  if (answer === undefined) return "Skipped";
  const saved = question.permission_offer?.saved_in;
  if (saved) return `Saved ${savedPlace(saved)}`;
  const said = answerSaid(question.content.choices, answer);
  if (said !== undefined) return answerWords(said);
  if (answer.kind === "hold") return "Kept on hold";
  return question.permission_offer === null ? "Skipped" : OFFER_CLOSE;
}

export function chosenIds(question: Question): readonly string[] {
  const answer = question.resolution?.answer;
  switch (answer?.kind) {
    case "choice":
      return [answer.choice_id];
    case "choices":
      return answer.choice_ids;
    case "text":
    case "hold":
    case "dismiss":
    case undefined:
      return [];
  }
}

export function continuityRecordKey(question: Question, owned: boolean): string | undefined {
  if (!owned) return undefined;
  const record = questionRecord(question);
  return record === null ? undefined : recordKey(record);
}
