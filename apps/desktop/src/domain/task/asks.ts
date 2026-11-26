import { RUN_TASK_BINDING } from "@arden-hq/protocol/runs";
import type { RunQuestion } from "@arden-hq/protocol/runs";
import { RUN_QUESTION_STATUS } from "@/lib/protocolValues/runs";

export function openAsks(questions: readonly RunQuestion[]): readonly RunQuestion[] {
  const open = questions.filter((question) => question.status === RUN_QUESTION_STATUS.open);
  return [
    ...open.filter((question) => question.context.task.kind === RUN_TASK_BINDING.task),
    ...open.filter((question) => question.context.task.kind !== RUN_TASK_BINDING.task)
  ];
}
