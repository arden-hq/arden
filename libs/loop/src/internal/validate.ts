import { isRecord } from "@arden-hq/std/json"
import {
  INTERACTION_KIND,
  INTERACTION_KINDS,
  INTERACTION_OUTCOMES,
  INTERACTION_SOURCE,
  INTERACTION_SOURCES,
  isToolExecution,
  ROLE
} from "@arden-hq/std/message-vocabulary"
import {
  ASSISTANT_OUTPUT_PART_TYPE,
  TOOL_CALL_TYPE,
  type AssistantOutputPart,
  type ChatMessage,
  type MessageOrigin,
  type ToolResult
} from "../contracts/index.js"
import { isAssistantTextPhase } from "../contracts/helpers.js"
import { ProtocolContractError } from "../errors.js"

const fail: (detail: string) => never = (detail) => {
  throw new ProtocolContractError("messages", new TypeError(detail))
}

const isBlockArray = (value: unknown): boolean => Array.isArray(value) && value.every(isRecord)
const isTextOrBlocks = (value: unknown): boolean => typeof value === "string" || isBlockArray(value)
const isNullableContent = (value: unknown): boolean => value === null || isTextOrBlocks(value)

const isMessageOrigin = (value: unknown): value is MessageOrigin =>
  isRecord(value) &&
  typeof value.provider === "string" &&
  typeof value.api === "string" &&
  typeof value.model === "string" &&
  typeof value.requested_model === "string"

const isAssistantOutputPart = (value: unknown): value is AssistantOutputPart => {
  if (!isRecord(value)) return false
  const hasText = typeof value.text === "string" && value.text.length > 0
  if (value.type === ASSISTANT_OUTPUT_PART_TYPE.reasoning) return hasText
  if (value.type === ASSISTANT_OUTPUT_PART_TYPE.text)
    return hasText && (value.phase === undefined || isAssistantTextPhase(value.phase))
  return (
    value.type === ASSISTANT_OUTPUT_PART_TYPE.toolCall &&
    typeof value.tool_call_id === "string" &&
    value.tool_call_id.length > 0 &&
    isToolExecution(value.execution)
  )
}

export const decodeMessage = (value: unknown): ChatMessage => {
  if (!isRecord(value)) fail("each message must be an object")
  if (
    "message_id" in value &&
    (typeof value.message_id !== "string" || value.message_id.length === 0)
  )
    fail("message_id must be a non-empty string")
  switch (value.role) {
    case ROLE.system:
    case ROLE.developer:
    case ROLE.handoff:
      if (!isTextOrBlocks(value.content))
        fail(`${value.role} content must be a string or content-block array`)
      return value as ChatMessage
    case ROLE.interaction: {
      const { from, to, caused_by } = value
      if (
        !isRecord(from) ||
        !INTERACTION_SOURCES.includes(from.source as never) ||
        typeof from.id !== "string" ||
        from.id.length === 0
      )
        fail("an interaction needs who it is from")
      if (
        to !== undefined &&
        (!isRecord(to) || to.source !== INTERACTION_SOURCE.agent || typeof to.id !== "string")
      )
        fail("an interaction's recipient must be an agent")
      if (!isTextOrBlocks(value.content))
        fail("interaction content must be a string or content-block array")
      if (!INTERACTION_KINDS.includes(value.kind as never)) fail("interaction kind is invalid")
      if (
        value.kind === INTERACTION_KIND.completion &&
        !INTERACTION_OUTCOMES.includes(value.outcome as never)
      )
        fail("completion interaction outcome is invalid")
      if (
        caused_by !== undefined &&
        (!isRecord(caused_by) ||
          !["message", "run", "tool_call", "workflow"].includes(String(caused_by.type)) ||
          typeof caused_by.id !== "string" ||
          caused_by.id.length === 0)
      )
        fail("interaction reference is invalid")
      return value as ChatMessage
    }
    case ROLE.user: {
      if ("replyTo" in value) {
        const items = Array.isArray(value.replyTo) ? value.replyTo : [value.replyTo]
        if (items.length === 0) fail("replyTo needs at least one quoted message")
        for (const item of items) {
          if (
            !isRecord(item) ||
            typeof item.messageId !== "string" ||
            item.messageId.length === 0 ||
            (item.role !== ROLE.user && item.role !== ROLE.assistant) ||
            typeof item.content !== "string"
          )
            fail("replyTo needs a message id, role, and content")
        }
      }
      if ("content" in value && !isNullableContent(value.content))
        fail("user content must be a string, null, or content-block array")
      return value as ChatMessage
    }
    case ROLE.assistant: {
      if ("content" in value && !isNullableContent(value.content))
        fail("assistant content must be a string, null, or content-block array")
      if ("tool_calls" in value) {
        if (!Array.isArray(value.tool_calls)) fail("tool_calls must be an array")
        for (const call of value.tool_calls as unknown[]) {
          if (
            !isRecord(call) ||
            typeof call.id !== "string" ||
            call.type !== TOOL_CALL_TYPE.function ||
            !isRecord(call.function) ||
            typeof call.function.name !== "string" ||
            typeof call.function.arguments !== "string"
          )
            fail("invalid tool call shape")
        }
      }
      if (
        "reasoning_content" in value &&
        value.reasoning_content !== null &&
        typeof value.reasoning_content !== "string"
      )
        fail("reasoning_content must be a string or null")
      if (
        "output_parts" in value &&
        (!Array.isArray(value.output_parts) || !value.output_parts.every(isAssistantOutputPart))
      )
        fail("output_parts must contain valid ordered assistant parts")
      if ("origin" in value && !isMessageOrigin(value.origin))
        fail("origin must name a provider, api, model and requested_model")
      return value as ChatMessage
    }
    case ROLE.tool:
      if (typeof value.tool_call_id !== "string" || typeof value.content !== "string")
        fail("tool message needs a tool_call_id and string content")
      return value as ChatMessage
    default:
      fail(`unknown message role: ${String(value.role)}`)
  }
}

export const decodeMessages = (value: unknown): ReadonlyArray<ChatMessage> => {
  if (!Array.isArray(value)) fail("messages must be an array")
  return (value as unknown[]).map(decodeMessage)
}

export const normalizeToolResult = (
  result: Omit<ToolResult, "data"> & { readonly data?: Readonly<Record<string, unknown>> | null }
): Required<ToolResult> => ({
  content: result.content,
  preview: result.preview,
  is_error: result.is_error ?? false,
  retryable: result.retryable ?? null,
  data: (result.data ?? null) as ToolResult["data"] & (object | null),
  message_extras: result.message_extras ?? {},
  host: result.host ?? {},
  model_content: result.model_content ?? []
})
