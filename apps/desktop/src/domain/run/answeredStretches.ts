import type { RunQuestion as Question } from "@arden-hq/protocol/runs";

export type QuestionPiece =
  | { readonly kind: "answered"; readonly key: string; readonly questions: readonly Question[] }
  | { readonly kind: "cards"; readonly key: string; readonly questions: readonly Question[] };

export function timerTook(question: Question): boolean {
  return question.status === "closed" && question.timer?.status === "elapsed";
}

export function questionPieces(
  questions: readonly Question[],
  answeredElsewhere: ReadonlySet<string>
): QuestionPiece[] {
  const pieces: QuestionPiece[] = [];
  let joinable = false;
  for (const question of [...questions].sort(askedOrder)) {
    const last = pieces.at(-1);
    if (question.status === "resolved" && answeredElsewhere.has(question.question_id)) {
      joinable = false;
      continue;
    }
    if (question.status === "open" || answeredElsewhere.has(question.question_id)) {
      joinable = false;
      continue;
    }
    if (question.status === "resolved" || timerTook(question)) {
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
  const answer = question.resolution?.answer;
  return (
    question.focus_choice !== null &&
    answer?.kind === "choice" &&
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
