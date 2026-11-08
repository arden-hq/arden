import { ANSWER_UI_FENCE } from "@arden-hq/answer-ui/fence";
import { answerBlockLabel, replaceAnswerBlocks } from "@arden-hq/protocol/chat";
import { savedAnswerBlock } from "@/stores/answerBlockState";

export async function messageCopyText(
  sessionId: string | null,
  messageId: string,
  content: string
): Promise<string> {
  if (!content.includes(ANSWER_UI_FENCE)) return content;
  const { answerBlockText } = await import("@arden-hq/answer-ui");
  return replaceAnswerBlocks(content, (body, blockIndex) => {
    const values =
      sessionId === null ? undefined : savedAnswerBlock({ sessionId, messageId, blockIndex });
    const text = answerBlockText(body, values);
    return text.length > 0 ? text : answerBlockLabel(body);
  });
}
