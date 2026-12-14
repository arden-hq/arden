import { createContext } from "react";
import { ANSWER_UI_FENCE } from "@arden-hq/answer-ui/fence";
import { answerBlockBodies, answerBlockLabel, replaceAnswerBlocks } from "@arden-hq/protocol/chat";
import { savedAnswerBlock } from "@/stores/answerBlockState";
import { UI_ROLE, type UiMessage } from "@/stores/message-types";

export interface AnswerBlockHost {
  readonly sessionId: string;
  readonly messageId: string;
  readonly blockIndexOffset: number;
  readonly streaming: boolean;
  readonly content: string | undefined;
  readonly beingFixed: boolean;
}

export const AnswerBlockHostContext = createContext<AnswerBlockHost | null>(null);
export const AnswerBlockReadyContext = createContext(true);
export const AnswerBlockSnapContext = createContext(false);

export function answerBlockOwner(
  messages: ReadonlyMap<string, UiMessage>,
  order: readonly string[],
  id: string
): { readonly messageId: string; readonly blockIndexOffset: number } {
  const message = messages.get(id);
  if (message?.role !== UI_ROLE.assistant) return { messageId: id, blockIndexOffset: 0 };
  const ownerId = message.reactionMessageId ?? message.id;
  let blockIndexOffset = 0;
  for (const rowId of order) {
    if (rowId === id) break;
    const prev = messages.get(rowId);
    if (
      prev?.role === UI_ROLE.assistant &&
      (prev.reactionMessageId ?? prev.id) === ownerId &&
      prev.content.includes(ANSWER_UI_FENCE)
    ) {
      blockIndexOffset += answerBlockBodies(prev.content).length;
    }
  }
  return { messageId: ownerId, blockIndexOffset };
}

export async function messageCopyText(
  sessionId: string | null,
  messageId: string,
  content: string,
  blockIndexOffset = 0
): Promise<string> {
  if (!content.includes(ANSWER_UI_FENCE)) return content;
  const { answerBlockText } = await import("@arden-hq/answer-ui");
  return replaceAnswerBlocks(content, (body, blockIndex) => {
    const values =
      sessionId === null
        ? undefined
        : savedAnswerBlock({ sessionId, messageId, blockIndex: blockIndex + blockIndexOffset });
    const text = answerBlockText(body, values);
    return text.length > 0 ? text : answerBlockLabel(body);
  });
}
