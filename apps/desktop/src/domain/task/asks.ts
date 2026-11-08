import type { RunQuestion as Question } from "@arden-hq/protocol/runs";
import type { SpaceTask } from "@/api/spaces";
import { byState } from "@/domain/work/workState";

type TaskQuestion = Question & {
  readonly context: Question["context"] & {
    readonly task: NonNullable<Question["context"]["task"]>;
  };
};

export function asksOf(items: readonly SpaceTask[], questions: readonly Question[]) {
  const current = items.filter((item) => item.status === "open").sort(byState);
  const asked = questions.filter(
    (question): question is TaskQuestion =>
      question.status === "open" && question.context.task != null
  );
  const looseQuestions = questions.filter(
    (question) => !question.context.task && question.status === "open"
  );
  const inAsk = new Set(asked.map((question) => question.context.task.item_id));
  return {
    current,
    asked,
    looseQuestions,
    inAsk,
    hasAsks: asked.length > 0 || looseQuestions.length > 0
  };
}
