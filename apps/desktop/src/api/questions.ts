import {
  runDecoders,
  runEncoders,
  runRoutes,
  type RunQuestionListOptions,
  type ResolveRunQuestionInput
} from "@arden-hq/protocol/runs";
import { apiDecoded } from "@/api/core";

export const fetchQuestions = (
  options: RunQuestionListOptions,
  { signal }: { readonly signal?: AbortSignal } = {}
) => apiDecoded(runRoutes.questions(options), runDecoders.questions, { signal });

export const answerQuestion = (id: string, input: ResolveRunQuestionInput) =>
  apiDecoded(runRoutes.answerQuestion(id), runDecoders.question, {
    method: "POST",
    body: runEncoders.answerQuestion(input)
  });
