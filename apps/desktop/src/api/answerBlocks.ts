import {
  answerBlockRequests,
  answerBlockRoutes,
  type AnswerBlockStates,
  type AnswerBlockValues,
  type SavedAnswerBlock
} from "@arden-hq/protocol/sessions/answer-blocks";
import { apiJson } from "@/api/core";

export type { AnswerBlockValues };

export function fetchAnswerBlockStates(sessionId: string): Promise<AnswerBlockStates> {
  return apiJson<AnswerBlockStates>(answerBlockRoutes.states(sessionId));
}

export function saveAnswerBlockState(
  sessionId: string,
  messageId: string,
  blockIndex: number,
  state: AnswerBlockValues
): Promise<SavedAnswerBlock> {
  return apiJson<SavedAnswerBlock>(answerBlockRoutes.block(sessionId, messageId, blockIndex), {
    method: "PUT",
    body: answerBlockRequests.save({ state })
  });
}
