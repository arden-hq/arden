import { CONTENT_BLOCK_TYPE } from "@arden-hq/loop"

import { withQuestionWords } from "../persistence/work/question-words.js"

interface HistoryMessage {
  readonly role: string
  readonly content?: unknown
}

const projectBlock = (block: unknown): unknown =>
  typeof block === "object" &&
  block !== null &&
  "type" in block &&
  block.type === CONTENT_BLOCK_TYPE.text &&
  "text" in block &&
  typeof block.text === "string"
    ? { ...block, text: withQuestionWords(block.text) }
    : block

export const projectQuestionIds = <Message extends HistoryMessage>(
  messages: ReadonlyArray<Message>
): ReadonlyArray<Message> =>
  messages.map((message) => {
    const content = message.content
    if (typeof content === "string")
      return content.includes("question:")
        ? { ...message, content: withQuestionWords(content) }
        : message
    if (Array.isArray(content)) return { ...message, content: content.map(projectBlock) }
    return message
  })
