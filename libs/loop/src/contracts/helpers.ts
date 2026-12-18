import { INTERACTION_KIND, INTERACTION_SOURCE, ROLE } from "@arden-hq/std/message-vocabulary"
import {
  addCost,
  AGENT_EVENT_TAG,
  ASSISTANT_OUTPUT_PART_TYPE,
  ASSISTANT_TEXT_PHASE,
  mayEndTurn,
  MODEL_STREAM_ITEM_TAG,
  type AssistantOutputPart,
  type AssistantTextPhase,
  type ChatMessage,
  type CompletionResponse,
  type InteractionMessage,
  type ModelStreamItem,
  type ReasoningOutputPart,
  type TextOutputPart,
  type ToolCallOutputPart,
  type ToolCompleted,
  type ToolExecution,
  type ToolMeta,
  type ToolPaused,
  type Usage
} from "./index.js"

export const isAssistantTextPhase = (value: unknown): value is AssistantTextPhase =>
  value === ASSISTANT_TEXT_PHASE.commentary || value === ASSISTANT_TEXT_PHASE.finalAnswer

export const toolCallPart = (toolCallId: string, execution: ToolExecution): ToolCallOutputPart => ({
  type: ASSISTANT_OUTPUT_PART_TYPE.toolCall,
  tool_call_id: toolCallId,
  execution
})

export const isTextPart = (part: AssistantOutputPart | undefined): part is TextOutputPart =>
  part?.type === ASSISTANT_OUTPUT_PART_TYPE.text

export const isReasoningPart = (
  part: AssistantOutputPart | undefined
): part is ReasoningOutputPart => part?.type === ASSISTANT_OUTPUT_PART_TYPE.reasoning

export const isToolCallPart = (part: AssistantOutputPart | undefined): part is ToolCallOutputPart =>
  part?.type === ASSISTANT_OUTPUT_PART_TYPE.toolCall

export const messageId = (
  kind:
    | "text"
    | "reasoning"
    | "tool"
    | "tool-load"
    | "tool-change"
    | "tool-catalog"
    | "background-tools"
): string => `${kind}-${globalThis.crypto.randomUUID()}`

export const zeroUsage = (): Usage => ({
  prompt_tokens: 0,
  completion_tokens: 0,
  cache_read_tokens: 0,
  cache_write_tokens: 0,
  cost: 0
})

export const addUsage = (left: Usage, right: Partial<Usage>): Usage => ({
  prompt_tokens: left.prompt_tokens + (right.prompt_tokens ?? 0),
  completion_tokens: left.completion_tokens + (right.completion_tokens ?? 0),
  cache_read_tokens: left.cache_read_tokens + (right.cache_read_tokens ?? 0),
  cache_write_tokens: left.cache_write_tokens + (right.cache_write_tokens ?? 0),
  cost: addCost(left.cost, right.cost)
})

export const isCompletionResponse = (item: ModelStreamItem): item is CompletionResponse =>
  item._tag === MODEL_STREAM_ITEM_TAG.completed

export const isToolPaused = (event: ToolCompleted | ToolPaused): event is ToolPaused =>
  event._tag === AGENT_EVENT_TAG.toolPaused

export const canRunInBackground = (
  meta: Pick<ToolMeta, "hosted" | "detached" | "ends_turn"> | undefined
): boolean => meta?.hosted !== true && meta?.detached !== true && !mayEndTurn(meta)

export const loadedToolNames = (messages: ReadonlyArray<ChatMessage>): Set<string> => {
  const loaded = new Set<string>()
  for (const message of messages) {
    if (message.role === ROLE.developer) {
      for (const name of message.loaded_tools ?? []) loaded.add(name)
      for (const name of message.removed_tools ?? []) loaded.delete(name)
    } else if (message.role === ROLE.assistant) {
      for (const call of message.provider_tool_calls ?? []) {
        for (const name of call.loaded_tool_names ?? []) loaded.add(name)
      }
    }
  }
  return loaded
}

export const isAgentMail = (message: InteractionMessage): boolean =>
  message.from.source === INTERACTION_SOURCE.agent &&
  message.to !== undefined &&
  (message.kind === INTERACTION_KIND.message ||
    message.kind === INTERACTION_KIND.assignment ||
    message.kind === INTERACTION_KIND.completion)

export const rendersAsText = (message: InteractionMessage): boolean =>
  message.from.source === INTERACTION_SOURCE.agent ||
  message.from.source === INTERACTION_SOURCE.workflow ||
  message.from.source === INTERACTION_SOURCE.tool
