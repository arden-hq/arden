import { CONTENT_BLOCK_TYPE } from "@arden-hq/loop"
import { Predicate } from "effect"
import { SESSION_HANDOFF_MARKER } from "../persistence/transcript/model.js"
import { TIME_SINCE_LAST_MESSAGE_CONTEXT } from "./idle-gap.js"

export const HANDOFF_BYTES_PER_TOKEN = 3

const MEDIA_BLOCK_PLACEHOLDER_BYTES = 16

const contentTextBytes = (content: unknown): number => {
  if (typeof content === "string") return Buffer.byteLength(content)
  if (!Array.isArray(content)) return 0
  let bytes = 0
  for (const block of content) {
    if (!Predicate.isObject(block)) continue
    if (block.type === CONTENT_BLOCK_TYPE.text && typeof block.text === "string") {
      bytes += Buffer.byteLength(block.text)
      continue
    }
    if (
      block.type === CONTENT_BLOCK_TYPE.context &&
      block.content_type !== TIME_SINCE_LAST_MESSAGE_CONTEXT &&
      typeof block.content === "string"
    ) {
      bytes += Buffer.byteLength(block.content)
      continue
    }
    if (block.type === CONTENT_BLOCK_TYPE.image || block.type === CONTENT_BLOCK_TYPE.audio) {
      bytes += MEDIA_BLOCK_PLACEHOLDER_BYTES
    }
  }
  return bytes
}

const toolCallsTextBytes = (calls: unknown): number => {
  if (!Array.isArray(calls)) return 0
  let bytes = 0
  for (const call of calls) {
    if (!Predicate.isObject(call) || !Predicate.isObject(call.function)) continue
    if (typeof call.function.name === "string") bytes += Buffer.byteLength(call.function.name)
    if (typeof call.function.arguments === "string")
      bytes += Buffer.byteLength(call.function.arguments)
  }
  return bytes
}

const providerToolCallsTextBytes = (calls: unknown): number => {
  if (!Array.isArray(calls)) return 0
  let bytes = 0
  for (const call of calls) {
    if (!Predicate.isObject(call)) continue
    if (typeof call.name === "string") bytes += Buffer.byteLength(call.name)
    if (call.arguments !== undefined) {
      if (typeof call.arguments === "string") {
        bytes += Buffer.byteLength(call.arguments)
      } else {
        const serialized = JSON.stringify(call.arguments)
        if (typeof serialized === "string") bytes += Buffer.byteLength(serialized)
      }
    }
    if (typeof call.result === "string") bytes += Buffer.byteLength(call.result)
  }
  return bytes
}

export const messageTextBytes = (message: unknown): number => {
  if (!Predicate.isObject(message)) return 0
  return (
    contentTextBytes(message.content) +
    toolCallsTextBytes(message.tool_calls) +
    providerToolCallsTextBytes(message.provider_tool_calls)
  )
}

export const messagesTextBytes = (messages: ReadonlyArray<unknown>): number => {
  let total = 0
  for (const message of messages) total += messageTextBytes(message)
  return total
}

export const estimateHistoryTokens = (messages: ReadonlyArray<unknown>): number =>
  Math.ceil(messagesTextBytes(messages) / HANDOFF_BYTES_PER_TOKEN)

export const handoffContent = ({
  summary,
  sessionRef,
  sourceSessionRef
}: {
  readonly summary: string
  readonly sessionRef: string
  readonly sourceSessionRef?: string | undefined
}): string =>
  `${SESSION_HANDOFF_MARKER}\n\n${summary}\n\n[Archived conversation]\nDetailed evidence remains in chat ${JSON.stringify(sessionRef)}.${sourceSessionRef === undefined ? "" : ` Earlier inherited history is in source chat ${JSON.stringify(sourceSessionRef)}; use that chat's own sequence numbers.`} Use session_search_transcripts with the relevant session_ref and lookup hints above; then use session_read with the returned around_seq to recover exact messages. Page long results with content_offset. Retrieve the original before relying on an omitted quote, number, or tool result. Recent messages after this handoff remain authoritative.`

export const readHandoff = (content: string): string =>
  (content.startsWith(SESSION_HANDOFF_MARKER)
    ? content.slice(SESSION_HANDOFF_MARKER.length)
    : content
  ).trim()
