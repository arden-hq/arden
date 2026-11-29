import {
  RUN_PAGE,
  RUN_PAGE_NEXT,
  RUN_QUESTION_FILTER,
  RUN_QUESTION_STATE,
  runDecoders,
  runEncoders,
  runRoutes,
  type RunQuestion,
  type RunQuestionList,
  type RunQuestionFilter,
  type RunQuestionListOptions,
  type RunQuestionState,
  type ResolveRunQuestionInput
} from "@arden-hq/protocol/runs";
import { apiDecoded } from "@/api/core";

export interface QuestionQuery {
  readonly space_id?: string;
  readonly session_id?: string;
  readonly item_id?: string;
  readonly state?: RunQuestionState;
}

function questionFilter(query: QuestionQuery): RunQuestionFilter {
  if (query.space_id) return { kind: RUN_QUESTION_FILTER.space, space_id: query.space_id };
  if (query.session_id) return { kind: RUN_QUESTION_FILTER.session, session_id: query.session_id };
  if (query.item_id) return { kind: RUN_QUESTION_FILTER.task, item_id: query.item_id };
  return { kind: RUN_QUESTION_FILTER.all };
}

export function questionOptions(query: QuestionQuery): RunQuestionListOptions {
  return {
    filter: questionFilter(query),
    state: query.state ?? RUN_QUESTION_STATE.actionable,
    page: { kind: RUN_PAGE.first }
  };
}

export interface QuestionPage {
  readonly questions: RunQuestionList["questions"];
  readonly nextCursor: string | undefined;
}

export async function fetchQuestions(
  options: RunQuestionListOptions,
  cursor: string | undefined,
  { signal }: { readonly signal?: AbortSignal } = {}
): Promise<QuestionPage> {
  const list = await apiDecoded(
    runRoutes.questions({
      ...options,
      page: cursor === undefined ? { kind: RUN_PAGE.first } : { kind: RUN_PAGE.after, cursor }
    }),
    runDecoders.questionList,
    { signal }
  );
  return {
    questions: list.questions,
    nextCursor: list.next.kind === RUN_PAGE_NEXT.more ? list.next.cursor : undefined
  };
}

export const answerQuestion = (id: string, input: ResolveRunQuestionInput): Promise<RunQuestion> =>
  apiDecoded(runRoutes.answerQuestion(id), runDecoders.question, {
    method: "POST",
    body: runEncoders.answerQuestion(input)
  });
