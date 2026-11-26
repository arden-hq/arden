import type { RunQuestion } from "@arden-hq/protocol/runs";

export function openAsks(questions: readonly RunQuestion[]): readonly RunQuestion[] {
  const open = questions.filter((question) => question.status === "open");
  return [
    ...open.filter((question) => question.context.task != null),
    ...open.filter((question) => !question.context.task)
  ];
}
