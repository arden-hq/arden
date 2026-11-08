import {
  answerBlockDecoders,
  answerBlockRequests,
  answerBlockRoutes,
  type AnswerBlockStates,
  type AnswerBlockValues,
  type SavedAnswerBlock
} from "@arden-hq/protocol/sessions/answer-blocks";
import { apiDecoded } from "@/api/core";

export type { AnswerBlockValues };

export function fetchAnswerBlockStates(sessionId: string): Promise<AnswerBlockStates> {
  return apiDecoded(answerBlockRoutes.states(sessionId), answerBlockDecoders.states);
}

export function saveAnswerBlockState(
  sessionId: string,
  messageId: string,
  blockIndex: number,
  state: AnswerBlockValues
): Promise<SavedAnswerBlock> {
  return apiDecoded(
    answerBlockRoutes.block(sessionId, messageId, blockIndex),
    answerBlockDecoders.saved,
    { method: "PUT", body: answerBlockRequests.save({ state }) }
  );
}
