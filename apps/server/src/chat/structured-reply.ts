import {
  ASSISTANT_OUTPUT_PART_TYPE,
  MODEL_STREAM_ITEM_TAG,
  type ModelProvider,
  type ProviderMessage,
  type ResponseFormat
} from "@arden-hq/loop"
import { joinMarkdownBubbles } from "@arden-hq/protocol/chat"
import { JSONParser } from "@streamparser/json"
import { Option, Schema } from "effect"
import { STRUCTURED_OUTPUT_DIALECTS } from "../models/structured-output.js"

const Reply = Schema.Struct({
  messages: Schema.Array(Schema.String)
    .check(Schema.isMinLength(1))
    .annotate({ description: "One to three chat messages, in order." })
})
const decodeReply = Schema.decodeUnknownOption(Schema.fromJsonString(Reply))
const replyFormat: ResponseFormat = {
  name: "desktop_reply",
  schema: STRUCTURED_OUTPUT_DIALECTS.openai(Reply).jsonSchema
}

const startReply = () => {
  const parser = new JSONParser({ emitPartialTokens: true, emitPartialValues: true })
  const messages: Array<string> = []
  let prefix = ""
  let sent = ""
  let mode: "pending" | "text" | "reply" | "invalid" = "pending"
  parser.onValue = ({ key, value, stack }) => {
    if (typeof value !== "string") return
    if (stack.length === 2 && stack[1]?.key === "messages" && typeof key === "number") {
      messages[key] = value
    }
  }
  parser.onError = () => {
    mode = "invalid"
  }

  return (chunk: string): string => {
    if (mode === "invalid") return ""
    if (mode === "text") return chunk
    prefix += chunk
    if (mode === "pending") {
      const start = prefix.trimStart()
      if (start === "") return ""
      if (!start.startsWith("{")) {
        mode = "text"
        return prefix
      }
      mode = "reply"
    }
    const held = /[\uD800-\uDBFF]$/u.test(prefix) ? 1 : 0
    const end = prefix.length - held
    parser.write(prefix.slice(0, end))
    prefix = prefix.slice(end)
    if (messages.length === 0) return ""
    const next = joinMarkdownBubbles(messages)
    if (!next.startsWith(sent)) return ""
    const delta = next.slice(sent.length)
    sent = next
    return delta
  }
}

const replyText = (text: string): string => {
  if (!text.trimStart().startsWith("{")) return text
  const decoded = decodeReply(text)
  if (Option.isSome(decoded)) return joinMarkdownBubbles(decoded.value.messages)
  return startReply()(text)
}

const projectReply = (message: ProviderMessage): ProviderMessage => {
  const parts = message.output_parts
  if (parts?.some((part) => part.type === ASSISTANT_OUTPUT_PART_TYPE.text)) {
    const output = parts.map((part) =>
      part.type === ASSISTANT_OUTPUT_PART_TYPE.text ? { ...part, text: replyText(part.text) } : part
    )
    return {
      ...message,
      content: output
        .map((part) => (part.type === ASSISTANT_OUTPUT_PART_TYPE.text ? part.text : ""))
        .join(""),
      output_parts: output
    }
  }
  return message.content === null ? message : { ...message, content: replyText(message.content) }
}

export const withStructuredReplies = (stream: ModelProvider["stream"]): ModelProvider["stream"] =>
  async function* (request) {
    if (request.responseFormat !== undefined) {
      yield* await stream(request)
      return
    }
    let append = startReply()
    for await (const item of await stream({ ...request, responseFormat: replyFormat })) {
      switch (item._tag) {
        case MODEL_STREAM_ITEM_TAG.textDelta: {
          const content = append(item.content)
          if (content.length > 0) yield { ...item, content }
          break
        }
        case MODEL_STREAM_ITEM_TAG.outputItemReady:
        case MODEL_STREAM_ITEM_TAG.completed:
          yield { ...item, message: projectReply(item.message) }
          append = startReply()
          break
        case MODEL_STREAM_ITEM_TAG.providerStreamRetry:
          append = startReply()
          yield item
          break
        case MODEL_STREAM_ITEM_TAG.reasoningDelta:
        case MODEL_STREAM_ITEM_TAG.providerToolCall:
        case MODEL_STREAM_ITEM_TAG.toolCallDelta:
          yield item
          break
      }
    }
  }
