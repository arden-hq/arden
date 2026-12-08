import {
  QUESTION_PART,
  QUESTION_TIMER_FALLBACK,
  RUN_QUESTION_ANSWER as RUN_QUESTION_ANSWER_KIND,
  RUN_QUESTION_STATUS,
  RUN_QUESTION_TIMER_STATUS,
  type RunQuestion as Question
} from "@arden-hq/protocol/runs";
import type { ChatGroupMark } from "@/domain/chat/chatGroups";
import { resolutionOf, timerOf } from "@/domain/run/runQuestion";

type QuestionPieceKind = "answered" | "cards";

export type QuestionPiece = {
  readonly kind: QuestionPieceKind;
  readonly key: string;
  readonly questions: readonly Question[];
};

export function timerTook(question: Question): boolean {
  return (
    question.status === RUN_QUESTION_STATUS.closed &&
    question.timer.kind === QUESTION_PART.present &&
    question.timer.status === RUN_QUESTION_TIMER_STATUS.elapsed &&
    question.timer.fallback.kind === QUESTION_TIMER_FALLBACK.choice
  );
}

export function questionGroupMark(question: Question, continues: boolean): ChatGroupMark {
  const settled =
    resolutionOf(question)?.resolved_at ??
    (timerTook(question) ? timerOf(question)?.expires_at : undefined);
  return {
    runId: question.run_id,
    turnId: question.turn_id,
    at: Date.parse(question.created_at),
    until: settled === undefined ? null : Date.parse(settled),
    continues
  };
}

export function questionPieces(
  questions: readonly Question[],
  answeredElsewhere: ReadonlySet<string>
): QuestionPiece[] {
  const pieces: QuestionPiece[] = [];
  let joinable = false;
  for (const question of [...questions].sort(askedOrder)) {
    const last = pieces.at(-1);
    if (
      question.status === RUN_QUESTION_STATUS.resolved &&
      answeredElsewhere.has(question.question_id)
    ) {
      joinable = false;
      continue;
    }
    if (
      question.status === RUN_QUESTION_STATUS.open ||
      answeredElsewhere.has(question.question_id)
    ) {
      joinable = false;
      continue;
    }
    if (question.status === RUN_QUESTION_STATUS.resolved || timerTook(question)) {
      const apart = continuedElsewhere(question);
      if (last?.kind === "answered" && joinable && !apart)
        pieces[pieces.length - 1] = { ...last, questions: [...last.questions, question] };
      else
        pieces.push({
          kind: "answered",
          key: `answered:${question.question_id}`,
          questions: [question]
        });
      joinable = !apart;
      continue;
    }
    if (last?.kind === "cards")
      pieces[pieces.length - 1] = { ...last, questions: [...last.questions, question] };
    else
      pieces.push({ kind: "cards", key: `cards:${question.question_id}`, questions: [question] });
    joinable = false;
  }
  return pieces;
}

export function continuedElsewhere(question: Question): boolean {
  const answer = resolutionOf(question)?.answer;
  return (
    question.focus_choice.kind === QUESTION_PART.present &&
    answer?.kind === RUN_QUESTION_ANSWER_KIND.choice &&
    answer.choice_id === "open_target"
  );
}

export const askedOrder = (left: Question, right: Question): number =>
  left.created_at.localeCompare(right.created_at) ||
  left.question_id.localeCompare(right.question_id);

export function numberedItems(text: string): string[] | undefined {
  const trimmed = text.trim();
  if (!/^1\.\s/.test(trimmed)) return undefined;
  const items: string[] = [];
  for (const part of trimmed.split(/\s+(?=\d+\.\s)/)) {
    const match = /^(\d+)\.\s+([\s\S]*)$/.exec(part);
    if (match?.[2] !== undefined && Number(match[1]) === items.length + 1)
      items.push(match[2].trim());
    else if (items.length > 0) items[items.length - 1] = `${items.at(-1)} ${part}`;
  }
  return items.length >= 2 ? items : undefined;
}
