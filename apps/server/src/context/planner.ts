import {
  ASSISTANT_OUTPUT_PART_TYPE,
  ASSISTANT_TEXT_PHASE,
  CONTENT_BLOCK_TYPE,
  MODEL_STREAM_ITEM_TAG,
  resolveModelCapabilities,
  ToolChoice,
  type ChatMessage,
  type CompletionResponse,
  type ModelProvider,
  type ModelProviderRequest
} from "@arden-hq/loop"
import { isToolExecution, ROLE } from "@arden-hq/std/message-vocabulary"
import { utf8Prefix, utf8Suffix } from "@arden-hq/std/text"
import { Predicate } from "effect"
import { withUntrustedDataRule } from "../models/instructions.js"
import {
  capReasoningEffort,
  COMPACTION_COLD_EFFORT_CAP,
  COMPACTION_WINDOW_DIVISOR,
  compactionMinimumWarmOutput,
  compactionOutputLimit,
  isLowerReasoningEffort,
  OUTPUT_LIMIT_DELIVERY,
  outputLimitDelivery
} from "../models/side-call.js"
import { compactAnswerBlocks } from "../persistence/transcript/content.js"
import {
  isSessionHandoff,
  isWrittenByPerson,
  SESSION_HANDOFF_MARKER,
  type StoredMessageEnvelope
} from "../persistence/transcript/model.js"
import { ownerText } from "../persistence/transcript/owner-words.js"
import { PROMPTS } from "../prompts/catalog.js"
import { TIME_SINCE_LAST_MESSAGE_CONTEXT } from "./idle-gap.js"
import {
  isCollapseBlock,
  isPinBlock,
  openCallIds,
  placeCollapsedBlocks
} from "../persistence/context-vm/model.js"

const HANDOFF_BYTES_PER_TOKEN = 3

export const COMPACTION_KEEP_RATIO = 0.2
const IMAGE_PATCH_PIXELS = 750
const MIN_IMAGE_TOKENS = 256
const MAX_IMAGE_TOKENS = 4_096
const FALLBACK_IMAGE_TOKENS = 1_200
const AUDIO_TOKENS_PER_SECOND = 32
const AUDIO_DEFAULT_BYTES_PER_SECOND = 16_000
const MIN_AUDIO_TOKENS = 64
const MAX_AUDIO_TOKENS = 32_000
const MAX_PROMPT_HEADROOM_TOKENS = 2_000
const HANDOFF_BYTES_PER_WORD = 6
const MIN_SUMMARY_TARGET_TOKENS = 1_500
const MAX_SUMMARY_TARGET_TOKENS = 3_000
const SUMMARY_TARGET_WINDOW_SHARE = 0.01
const OMITTED_HISTORY = "[oldest history omitted because it did not fit the summarizer context]"
const OMITTED_MIDDLE = "[middle history omitted because it did not fit the summarizer context]"
const FIT_HEAD_SHARE = 0.25

export const defaultCompactionSummaryTargetTokens = (contextWindow: number): number =>
  Math.min(
    MAX_SUMMARY_TARGET_TOKENS,
    Math.max(MIN_SUMMARY_TARGET_TOKENS, Math.floor(contextWindow * SUMMARY_TARGET_WINDOW_SHARE))
  )

export const COMPACTION_SUMMARY_FAILURE = {
  length: "length",
  toolCall: "tool_call",
  continuation: "continuation",
  empty: "empty",
  incomplete: "incomplete"
} as const

type CompactionSummaryFailureReason =
  (typeof COMPACTION_SUMMARY_FAILURE)[keyof typeof COMPACTION_SUMMARY_FAILURE]

type CompactionAttemptMode = "cached" | "standalone" | "rewrite"

class CompactionSummaryError extends Error {
  readonly reason: CompactionSummaryFailureReason
  readonly mode: CompactionAttemptMode
  readonly finishReason: string | undefined
  readonly requestedMaxOutputTokens: number

  constructor(input: {
    readonly reason: CompactionSummaryFailureReason
    readonly mode: CompactionAttemptMode
    readonly finishReason?: string | undefined
    readonly requestedMaxOutputTokens: number
    readonly message: string
  }) {
    super(input.message)
    this.name = "CompactionSummaryError"
    this.reason = input.reason
    this.mode = input.mode
    this.finishReason = input.finishReason
    this.requestedMaxOutputTokens = input.requestedMaxOutputTokens
  }
}

const compactionPromptHeadroom = (contextWindow: number): number =>
  Math.min(
    MAX_PROMPT_HEADROOM_TOKENS,
    Math.max(1, Math.floor(contextWindow / COMPACTION_WINDOW_DIVISOR))
  )

const compactionTargetTokens = (
  summaryTargetTokens: number,
  contextWindow: number,
  outputCap: number | undefined
): number =>
  Math.min(
    summaryTargetTokens,
    Math.max(1, Math.floor(contextWindow / COMPACTION_WINDOW_DIVISOR)),
    outputCap ?? Number.POSITIVE_INFINITY
  )

export interface CompactionPlan {
  readonly source: ReadonlyArray<StoredMessageEnvelope>
  readonly tail: ReadonlyArray<StoredMessageEnvelope>
  readonly sourceText: string
  readonly messageStartId: string
  readonly messageEndId: string
  readonly parentCompactionId?: string
  readonly priorSummary?: string
}

export interface SummarizeContextInput {
  readonly provider: ModelProvider
  readonly model: string
  readonly reasoningEffort: string | null
  readonly declaredEfforts?: ReadonlyArray<string> | undefined
  readonly sessionRef: string
  readonly sourceSessionRef?: string | undefined
  readonly sourceText: string
  readonly priorSummary?: string
  readonly contextWindow: number
  readonly summaryTargetTokens: number
  readonly outputCap: number | undefined
  readonly replacedBytes?: number | undefined
  readonly signal?: AbortSignal
  readonly onResponse: (response: CompletionResponse) => void
  readonly cacheOptions?: Pick<ModelProviderRequest, "cacheTtl" | "cacheScope"> | undefined
  readonly cachedRequest?: ModelProviderRequest | undefined
  readonly cachedInputTokens?: number | undefined
}

const decodeBase64Prefix = (data: string, maxBytes: number): Buffer => {
  const clean = data.replace(/\s+/gu, "")
  const chars = Math.min(clean.length, Math.ceil(maxBytes / 3) * 4)
  return Buffer.from(clean.slice(0, chars - (chars % 4)), "base64")
}

const decodedBase64Bytes = (data: string): number => {
  const trimmed = data.trim()
  let padding = 0
  if (trimmed.endsWith("==")) padding = 2
  else if (trimmed.endsWith("=")) padding = 1
  return Math.max(0, Math.floor((trimmed.length * 3) / 4) - padding)
}

const imageDimensions = (header: Buffer): { readonly width: number; readonly height: number } | undefined => {
  if (
    header.length >= 24 &&
    header[0] === 0x89 &&
    header[1] === 0x50 &&
    header[2] === 0x4e &&
    header[3] === 0x47
  ) {
    return { width: header.readUInt32BE(16), height: header.readUInt32BE(20) }
  }
  if (header.length >= 10 && header.toString("ascii", 0, 3) === "GIF") {
    return { width: header.readUInt16LE(6), height: header.readUInt16LE(8) }
  }
  if (
    header.length >= 30 &&
    header.toString("ascii", 0, 4) === "RIFF" &&
    header.toString("ascii", 8, 12) === "WEBP"
  ) {
    const chunk = header.toString("ascii", 12, 16)
    if (chunk === "VP8X" && header.length >= 30) {
      return {
        width: 1 + ((header[24] ?? 0) | ((header[25] ?? 0) << 8) | ((header[26] ?? 0) << 16)),
        height: 1 + ((header[27] ?? 0) | ((header[28] ?? 0) << 8) | ((header[29] ?? 0) << 16))
      }
    }
    if (chunk === "VP8 " && header.length >= 30) {
      return {
        width: header.readUInt16LE(26) & 0x3fff,
        height: header.readUInt16LE(28) & 0x3fff
      }
    }
    if (chunk === "VP8L" && header.length >= 25) {
      const bits = header.readUInt32LE(21)
      return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 }
    }
  }
  if (header.length >= 4 && header[0] === 0xff && header[1] === 0xd8) {
    let offset = 2
    while (offset + 4 < header.length) {
      if (header[offset] !== 0xff) break
      const marker = header[offset + 1] ?? 0
      offset += 2
      if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7))
        continue
      if (offset + 2 > header.length) break
      const segmentLength = header.readUInt16BE(offset)
      if (segmentLength < 2 || offset + segmentLength > header.length) break
      if (
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf)
      ) {
        if (offset + 7 <= header.length) {
          return { height: header.readUInt16BE(offset + 3), width: header.readUInt16BE(offset + 5) }
        }
        break
      }
      offset += segmentLength
    }
  }
  return undefined
}

const estimateImageBytes = (data: unknown): number => {
  if (typeof data !== "string" || data.length === 0)
    return FALLBACK_IMAGE_TOKENS * HANDOFF_BYTES_PER_TOKEN
  const dims = imageDimensions(decodeBase64Prefix(data, 64 * 1024))
  if (dims === undefined || dims.width === 0 || dims.height === 0)
    return FALLBACK_IMAGE_TOKENS * HANDOFF_BYTES_PER_TOKEN
  const tokens = Math.min(
    MAX_IMAGE_TOKENS,
    Math.max(MIN_IMAGE_TOKENS, Math.ceil((dims.width * dims.height) / IMAGE_PATCH_PIXELS))
  )
  return tokens * HANDOFF_BYTES_PER_TOKEN
}

const estimateAudioBytes = (data: unknown): number => {
  if (typeof data !== "string" || data.length === 0)
    return MIN_AUDIO_TOKENS * HANDOFF_BYTES_PER_TOKEN
  const header = decodeBase64Prefix(data, 64)
  const totalBytes = decodedBase64Bytes(data)
  let seconds = totalBytes / AUDIO_DEFAULT_BYTES_PER_SECOND
  if (
    header.length >= 36 &&
    header.toString("ascii", 0, 4) === "RIFF" &&
    header.toString("ascii", 8, 12) === "WAVE"
  ) {
    const byteRate = header.readUInt32LE(28)
    if (byteRate > 0) seconds = Math.max(0, totalBytes - 44) / byteRate
  }
  const tokens = Math.min(
    MAX_AUDIO_TOKENS,
    Math.max(MIN_AUDIO_TOKENS, Math.ceil(seconds * AUDIO_TOKENS_PER_SECOND))
  )
  return tokens * HANDOFF_BYTES_PER_TOKEN
}

const contentBlockParts = (
  content: unknown
): ReadonlyArray<{ readonly text: string; readonly bytes: number }> => {
  if (!Array.isArray(content)) return []
  return content.flatMap((block) => {
    if (!Predicate.isObject(block)) return []
    if (block.type === CONTENT_BLOCK_TYPE.text && typeof block.text === "string")
      return [{ text: block.text, bytes: Buffer.byteLength(block.text) }]
    if (
      block.type === CONTENT_BLOCK_TYPE.context &&
      block.content_type !== TIME_SINCE_LAST_MESSAGE_CONTEXT &&
      typeof block.content === "string"
    )
      return [{ text: block.content, bytes: Buffer.byteLength(block.content) }]
    if (block.type === CONTENT_BLOCK_TYPE.image)
      return [{ text: "[image omitted]", bytes: estimateImageBytes(block.data) }]
    if (block.type === CONTENT_BLOCK_TYPE.audio)
      return [{ text: "[audio omitted]", bytes: estimateAudioBytes(block.data) }]
    return []
  })
}

const textContent = (content: unknown): string =>
  typeof content === "string"
    ? content.trim()
    : contentBlockParts(content)
        .map((part) => part.text)
        .join("\n")
        .trim()

const contentTextBytes = (content: unknown): number =>
  typeof content === "string"
    ? Buffer.byteLength(content)
    : contentBlockParts(content).reduce((sum, part) => sum + part.bytes, 0)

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
      const serialized =
        typeof call.arguments === "string" ? call.arguments : JSON.stringify(call.arguments)
      if (typeof serialized === "string") bytes += Buffer.byteLength(serialized)
    }
    if (typeof call.result === "string") bytes += Buffer.byteLength(call.result)
  }
  return bytes
}

const projectedContent = (message: Record<string, unknown>): unknown => {
  const managed = message["managed_input"]
  if (
    typeof managed !== "object" ||
    managed === null ||
    !("preview" in managed) ||
    typeof managed.preview !== "string"
  ) {
    return message["content"]
  }
  const content = message["content"]
  if (typeof content === "string") return managed.preview
  if (!Array.isArray(content)) return content
  let replaced = false
  return content.map((block) => {
    if (
      !replaced &&
      Predicate.isObject(block) &&
      block.type === CONTENT_BLOCK_TYPE.text &&
      typeof block.text === "string"
    ) {
      replaced = true
      return { ...block, text: managed.preview }
    }
    return block
  })
}

export const messageTextBytes = (message: unknown): number =>
  Predicate.isObject(message)
    ? contentTextBytes(projectedContent(message)) +
      contentTextBytes(message.model_content) +
      toolCallsTextBytes(message.tool_calls) +
      providerToolCallsTextBytes(message.provider_tool_calls)
    : 0

export const messagesTextBytes = (messages: ReadonlyArray<unknown>): number =>
  messages.reduce<number>((total, message) => total + messageTextBytes(message), 0)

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

const readHandoff = (content: string): string =>
  (content.startsWith(SESSION_HANDOFF_MARKER)
    ? content.slice(SESSION_HANDOFF_MARKER.length)
    : content
  ).trim()

interface ToolCallLine {
  readonly id: string
  readonly execution: "runtime" | "provider"
  readonly line: string
}

const toolCalls = (message: StoredMessageEnvelope): ReadonlyArray<ToolCallLine> =>
  Array.isArray(message.tool_calls)
    ? message.tool_calls.flatMap((call) => {
        if (
          !Predicate.isObject(call) ||
          !Predicate.isObject(call.function) ||
          typeof call.function.name !== "string" ||
          typeof call.id !== "string"
        )
          return []
        return [
          {
            id: call.id,
            execution: "runtime" as const,
            line: `tool call ${call.function.name}: ${typeof call.function.arguments === "string" ? call.function.arguments : "{}"}`
          }
        ]
      })
    : []

const providerToolCalls = (message: StoredMessageEnvelope): ReadonlyArray<ToolCallLine> =>
  Array.isArray(message.provider_tool_calls)
    ? message.provider_tool_calls.flatMap((call) => {
        if (
          !Predicate.isObject(call) ||
          typeof call.id !== "string" ||
          typeof call.name !== "string"
        )
          return []
        const args = call.arguments === undefined ? "{}" : JSON.stringify(call.arguments)
        const result =
          typeof call.result === "string" && call.result.length > 0
            ? `\nresult: ${call.result}`
            : ""
        return [
          {
            id: call.id,
            execution: "provider" as const,
            line: `provider tool ${call.name}: ${args}${result}`
          }
        ]
      })
    : []

const hasExactStoredCallCount = (value: unknown, parsedCount: number): boolean =>
  value === null || value === undefined
    ? parsedCount === 0
    : Array.isArray(value) && value.length === parsedCount

const orderedAssistantBody = (
  message: StoredMessageEnvelope,
  runtimeCalls: ReadonlyArray<ToolCallLine>,
  providerCalls: ReadonlyArray<ToolCallLine>
): ReadonlyArray<string> | undefined => {
  if (
    !Array.isArray(message.output_parts) ||
    !hasExactStoredCallCount(message.tool_calls, runtimeCalls.length) ||
    !hasExactStoredCallCount(message.provider_tool_calls, providerCalls.length)
  )
    return undefined
  const calls = [...runtimeCalls, ...providerCalls]
  const callsByKey = new Map(calls.map((call) => [`${call.execution}:${call.id}`, call.line]))
  if (callsByKey.size !== calls.length) return undefined

  const referencedCalls = new Set<string>()
  const textParts: string[] = []
  const lines: string[] = []
  for (const part of message.output_parts) {
    if (!Predicate.isObject(part)) return undefined
    if (part.type === ASSISTANT_OUTPUT_PART_TYPE.reasoning) {
      if (typeof part.text !== "string" || part.text.length === 0) return undefined
      continue
    }
    if (part.type === ASSISTANT_OUTPUT_PART_TYPE.text) {
      if (
        typeof part.text !== "string" ||
        part.text.length === 0 ||
        (part.phase !== undefined &&
          part.phase !== ASSISTANT_TEXT_PHASE.commentary &&
          part.phase !== ASSISTANT_TEXT_PHASE.finalAnswer)
      )
        return undefined
      textParts.push(part.text)
      lines.push(part.text)
      continue
    }
    if (
      part.type !== ASSISTANT_OUTPUT_PART_TYPE.toolCall ||
      typeof part.tool_call_id !== "string" ||
      part.tool_call_id.length === 0 ||
      !isToolExecution(part.execution)
    )
      return undefined
    const key = `${part.execution}:${part.tool_call_id}`
    const line = callsByKey.get(key)
    if (line === undefined || referencedCalls.has(key)) return undefined
    referencedCalls.add(key)
    lines.push(line)
  }
  const storedText = message.content ?? ""
  if (typeof storedText !== "string" || textParts.join("") !== storedText) return undefined
  return referencedCalls.size === callsByKey.size ? lines : undefined
}

const assistantBody = (message: StoredMessageEnvelope): ReadonlyArray<string> => {
  const runtimeCalls = toolCalls(message)
  const providerCalls = providerToolCalls(message)
  return (
    orderedAssistantBody(message, runtimeCalls, providerCalls) ?? [
      textContent(message.content),
      ...runtimeCalls.map((call) => call.line),
      ...providerCalls.map((call) => call.line)
    ]
  )
}

const isRuntimeContext = (message: StoredMessageEnvelope): boolean =>
  message.role === ROLE.developer && !isCollapseBlock(message)

const serializeMessage = (message: StoredMessageEnvelope, owned: ReadonlySet<string>): string => {
  if (isRuntimeContext(message)) return ""
  const body = (
    message.role === ROLE.assistant
      ? assistantBody(message).map(compactAnswerBlocks)
      : [textContent(projectedContent(message))]
  )
    .filter(Boolean)
    .join("\n")
  if (body.length === 0) return ""
  const name =
    message.role === ROLE.tool && typeof message.name === "string" ? ` ${message.name}` : ""
  const role =
    message.role === ROLE.user && !(owned.has(message.message_id) && ownerText(message).length > 0)
      ? "context"
      : message.role
  return `${role}${name}: ${body}`
}

const compactionId = (message: StoredMessageEnvelope): string | undefined =>
  Predicate.isObject(message.compaction) &&
  isSessionHandoff(message.compaction.kind) &&
  typeof message.compaction.compaction_id === "string"
    ? message.compaction.compaction_id
    : undefined

const isToolContinuation = (message: StoredMessageEnvelope): boolean =>
  message.role === ROLE.tool ||
  message.role === ROLE.interaction ||
  (message.role === ROLE.user && !isWrittenByPerson(message))

const closeToolUnits = (
  messages: ReadonlyArray<StoredMessageEnvelope>,
  tailStart: number
): number => {
  const callIndex = new Map<string, number>()
  messages.forEach((message, index) => {
    if (message.role !== ROLE.assistant) return
    for (const call of toolCalls(message))
      if (!callIndex.has(call.id)) callIndex.set(call.id, index)
  })
  let start = tailStart
  for (let index = messages.length - 1; index >= start; index -= 1) {
    const message = messages[index]
    if (message?.role !== ROLE.tool || typeof message.tool_call_id !== "string") continue
    const call = callIndex.get(message.tool_call_id)
    if (call !== undefined && call < start) start = call
  }
  return start
}

export const planCompaction = (
  messages: ReadonlyArray<StoredMessageEnvelope>,
  ownerWords: ReadonlySet<string>,
  keepRatio = COMPACTION_KEEP_RATIO,
  keepCallIds: ReadonlySet<string> = new Set()
): CompactionPlan | null => {
  if (!Number.isFinite(keepRatio) || keepRatio <= 0 || keepRatio > 1) {
    throw new RangeError("Compaction keep ratio must be greater than zero and at most one")
  }
  const tailSize = (start: number): number =>
    messages.slice(start).filter((message) => !isRuntimeContext(message)).length
  const conversationSize = tailSize(0)
  const targetTailSize = Math.max(1, Math.ceil(conversationSize * keepRatio))
  const userStarts = messages.flatMap((message, index) =>
    isWrittenByPerson(message) ? [index] : []
  )
  const last = messages.at(-1)
  const preferredStarts =
    last !== undefined && isWrittenByPerson(last) ? userStarts.slice(0, -1) : userStarts
  let startIndex = preferredStarts.length - 1
  while (startIndex > 0 && tailSize(preferredStarts[startIndex] ?? 0) < targetTailSize)
    startIndex -= 1
  let tailStart = preferredStarts[startIndex]
  const latestTurnExceedsTarget =
    tailStart !== undefined &&
    tailStart === preferredStarts.at(-1) &&
    tailSize(tailStart) > targetTailSize

  if (tailStart === undefined || tailStart <= 1 || latestTurnExceedsTarget) {
    if (conversationSize <= 2) return null
    let start = messages.length
    while (start > 0 && tailSize(start) < targetTailSize) start -= 1
    tailStart = Math.max(2, start)
    for (
      let message = messages[tailStart];
      message !== undefined && isToolContinuation(message);
      message = messages[tailStart]
    ) {
      tailStart += 1
    }
  }
  const sizes = messages.map((message) =>
    isRuntimeContext(message) ? 0 : messageTextBytes(message)
  )
  const pinnedBytes = messages.reduce(
    (total, message) => total + (isPinBlock(message) ? messageTextBytes(message) : 0),
    0
  )
  const totalConversationBytes = sizes.reduce((total, size) => total + size, 0)
  const targetBytes = Math.max(0, totalConversationBytes * keepRatio - pinnedBytes)
  let tailBytes = sizes.slice(tailStart).reduce((total, size) => total + size, 0)
  for (const boundary of preferredStarts) {
    if (tailBytes <= targetBytes) break
    if (boundary <= tailStart) continue
    tailBytes -= sizes.slice(tailStart, boundary).reduce((total, size) => total + size, 0)
    tailStart = boundary
  }
  const activeLaunches = new Set([...keepCallIds, ...openCallIds(messages)])
  if (activeLaunches.size > 0) {
    const launch = messages.findIndex(
      (message) =>
        (message.role === ROLE.assistant &&
          toolCalls(message).some((call) => activeLaunches.has(call.id))) ||
        (message.role === ROLE.tool &&
          typeof message.tool_call_id === "string" &&
          activeLaunches.has(message.tool_call_id))
    )
    if (launch >= 0) tailStart = Math.min(tailStart, launch)
  }
  tailStart = closeToolUnits(messages, tailStart)
  if (tailStart <= 1 || tailStart > messages.length) return null

  const source = messages.slice(0, tailStart)
  const tail = messages.slice(tailStart)
  const priorIndex = source.findLastIndex((message) => compactionId(message) !== undefined)
  const prior = source[priorIndex]
  const handoff = prior === undefined ? undefined : readHandoff(textContent(prior.content))
  const priorSummary = handoff ? handoff : undefined
  const sourceText = placeCollapsedBlocks(source.filter((_, index) => index !== priorIndex))
    .map((message) => serializeMessage(message, ownerWords))
    .filter(Boolean)
    .join("\n\n")
  const first = source[0]
  const sourceLast = source.at(-1)
  if (
    first === undefined ||
    sourceLast === undefined ||
    (sourceText.length === 0 && priorSummary === undefined)
  )
    return null

  const parentCompactionId = source.reduce<string | undefined>(
    (latest, message) => compactionId(message) ?? latest,
    undefined
  )
  return {
    source,
    tail,
    sourceText,
    messageStartId: first.message_id,
    messageEndId: sourceLast.message_id,
    ...(parentCompactionId === undefined ? {} : { parentCompactionId }),
    ...(priorSummary === undefined ? {} : { priorSummary })
  }
}

const fitSource = (
  source: string,
  priorSummary: string | undefined,
  contextWindow: number,
  maxOutputTokens: number
): string => {
  const promptHeadroom = compactionPromptHeadroom(contextWindow)
  const maxBytes =
    Math.max(1, contextWindow - maxOutputTokens - promptHeadroom) * HANDOFF_BYTES_PER_TOKEN
  const prior =
    priorSummary === undefined
      ? ""
      : `[PRIOR HANDOFF — reconcile with newer evidence]\n${priorSummary}`
  const priorBytes = Buffer.byteLength(prior)
  if (source.length === 0 || priorBytes >= maxBytes) return utf8Prefix(prior, maxBytes)
  const separator = prior.length === 0 ? "" : "\n\n"
  const available = maxBytes - priorBytes - Buffer.byteLength(separator)
  if (available <= 0) return utf8Prefix(prior, maxBytes)
  if (Buffer.byteLength(source) <= available) return `${prior}${separator}${source}`
  if (priorSummary === undefined) {
    const room = available - Buffer.byteLength(OMITTED_MIDDLE) - 4
    if (room <= 0) return utf8Prefix(OMITTED_MIDDLE, available)
    const headBytes = Math.max(1, Math.floor(room * FIT_HEAD_SHARE))
    const tailBytes = Math.max(0, room - headBytes)
    const head = utf8Prefix(source, headBytes)
    const tail = utf8Suffix(source, tailBytes)
    return `${head}\n\n${OMITTED_MIDDLE}\n\n${tail}`
  }
  const suffixBytes = Math.max(0, available - Buffer.byteLength(OMITTED_HISTORY) - 2)
  const recent =
    suffixBytes === 0
      ? utf8Prefix(OMITTED_HISTORY, available)
      : `${OMITTED_HISTORY}\n\n${utf8Suffix(source, suffixBytes)}`
  return `${prior}${separator}${recent}`
}

const summaryFailure = (
  response: CompletionResponse | undefined,
  mode: CompactionAttemptMode,
  requestedMaxOutputTokens: number
): CompactionSummaryError | undefined => {
  const finishReason = response?.finish_reason ?? undefined
  const fail = (reason: CompactionSummaryFailureReason, detail: string) =>
    new CompactionSummaryError({
      reason,
      mode,
      finishReason,
      requestedMaxOutputTokens,
      message: `Compaction (${mode}, maxOutputTokens=${requestedMaxOutputTokens}) ${detail}`
    })
  if (response === undefined)
    return fail(COMPACTION_SUMMARY_FAILURE.incomplete, "ended without a completion response")
  if (response.continuation === true)
    return fail(COMPACTION_SUMMARY_FAILURE.continuation, "returned a continuation response")
  if (
    (response.message.tool_calls?.length ?? 0) > 0 ||
    (response.message.provider_tool_calls?.length ?? 0) > 0
  )
    return fail(COMPACTION_SUMMARY_FAILURE.toolCall, "attempted a tool call")
  if (finishReason === "length")
    return fail(COMPACTION_SUMMARY_FAILURE.length, "hit output length limit")
  if (finishReason !== "stop")
    return fail(
      COMPACTION_SUMMARY_FAILURE.incomplete,
      `stopped with finish_reason=${finishReason ?? "null"}`
    )
  return undefined
}

const makeTextOnlyRequest = (
  model: string,
  system: string,
  user: string,
  effort: string | undefined,
  label: string
): ModelProviderRequest => ({
  model,
  messages: [
    { role: ROLE.system, content: system },
    { role: ROLE.user, content: user }
  ],
  tools: [],
  toolChoice: ToolChoice.NONE,
  renderInteraction: () => {
    throw new Error(`${label} compaction only carries serialized text`)
  },
  ...(effort === undefined ? {} : { reasoningEffort: effort })
})

const completeSummary = async (
  input: SummarizeContextInput,
  request: ModelProviderRequest,
  instruction: string,
  maxOutputTokens: number,
  mode: CompactionAttemptMode
): Promise<string> => {
  input.signal?.throwIfAborted()
  const session = await input.provider.openSession?.()
  const provider = session ?? input.provider
  try {
    input.signal?.throwIfAborted()
    let response: CompletionResponse | undefined
    const messages: ReadonlyArray<ChatMessage> = [
      ...request.messages,
      { role: ROLE.user, content: instruction }
    ]
    const { serviceTier: _serviceTier, ...baseRequest } = request
    for await (const item of await provider.stream({
      ...baseRequest,
      messages,
      toolChoice: ToolChoice.NONE,
      maxOutputTokens,
      ...(input.signal === undefined ? {} : { signal: input.signal })
    })) {
      if (item._tag === MODEL_STREAM_ITEM_TAG.completed) {
        input.onResponse(item)
        response = item
      }
    }
    input.signal?.throwIfAborted()
    const failure = summaryFailure(response, mode, maxOutputTokens)
    if (failure !== undefined) throw failure
    const summary =
      typeof response?.message.content === "string" ? response.message.content.trim() : ""
    if (summary.length === 0)
      throw new CompactionSummaryError({
        reason: COMPACTION_SUMMARY_FAILURE.empty,
        mode,
        finishReason: response?.finish_reason ?? undefined,
        requestedMaxOutputTokens: maxOutputTokens,
        message: `Compaction (${mode}, maxOutputTokens=${maxOutputTokens}) returned an empty handoff`
      })
    return summary
  } finally {
    await session?.close()
  }
}

export const summarizeContext = async (input: SummarizeContextInput): Promise<string> => {
  const targetTokens = compactionTargetTokens(
    input.summaryTargetTokens,
    input.contextWindow,
    input.outputCap
  )
  const targetBytes = targetTokens * HANDOFF_BYTES_PER_TOKEN
  const wrapperBytes = Buffer.byteLength(handoffContent({ ...input, summary: "" }))
  const summaryTargetBytes = targetBytes - wrapperBytes
  if (summaryTargetBytes <= 0)
    throw new Error("Compaction budget cannot fit its recovery reference")
  const coldEffort = capReasoningEffort({
    assigned: input.reasoningEffort ?? undefined,
    cap: COMPACTION_COLD_EFFORT_CAP,
    declared: input.declaredEfforts ?? []
  })
  const standaloneRequestTokens = compactionOutputLimit({
    targetTokens,
    contextWindow: input.contextWindow,
    effort: coldEffort,
    outputCap: input.outputCap
  })
  const capabilities = await resolveModelCapabilities({
    provider: input.provider,
    model: input.model
  })
  const tokensActuallySent =
    outputLimitDelivery(capabilities) === OUTPUT_LIMIT_DELIVERY.sent
      ? standaloneRequestTokens
      : targetTokens
  const compactionSystem = withUntrustedDataRule(PROMPTS.compaction)
  const targetWords = Math.max(1, Math.floor(summaryTargetBytes / HANDOFF_BYTES_PER_WORD))
  const taskSuffix = `Return only the handoff, targeting at most ${targetWords} words. The full transcript is recoverable through session_search_transcripts and session_read using session_ref ${JSON.stringify(input.sessionRef)}. Include short, distinctive lookup hints for omitted details. Recent messages will also be retained verbatim, so keep their detail concise. Do not call tools.`
  const cacheTtl = input.cacheOptions?.cacheTtl ?? input.cachedRequest?.cacheTtl
  const cacheScope = input.cacheOptions?.cacheScope ?? input.cachedRequest?.cacheScope
  const cacheOptions = {
    ...(cacheTtl === undefined ? {} : { cacheTtl }),
    ...(cacheScope === undefined ? {} : { cacheScope })
  }
  const standalone = {
    ...cacheOptions,
    ...makeTextOnlyRequest(
      input.model,
      compactionSystem,
      fitSource(input.sourceText, input.priorSummary, input.contextWindow, tokensActuallySent),
      coldEffort,
      "Standalone"
    )
  }
  const warmAvailableWindow =
    input.cachedInputTokens === undefined
      ? undefined
      : input.contextWindow -
        input.cachedInputTokens -
        compactionPromptHeadroom(input.contextWindow)
  const minWarmOutput = compactionMinimumWarmOutput({
    targetTokens,
    contextWindow: input.contextWindow,
    effort: input.reasoningEffort ?? undefined,
    outputCap: input.outputCap
  })
  const warmFits =
    input.cachedRequest !== undefined &&
    (warmAvailableWindow === undefined || warmAvailableWindow >= minWarmOutput)

  const canFallbackToStandalone = (cause: unknown): boolean => {
    if (input.signal?.aborted === true) return false
    if (
      cause instanceof CompactionSummaryError &&
      cause.reason === COMPACTION_SUMMARY_FAILURE.length
    )
      return isLowerReasoningEffort(coldEffort, input.reasoningEffort ?? undefined)
    return true
  }

  const runInitial = async (): Promise<string> => {
    if (!warmFits || input.cachedRequest === undefined)
      return completeSummary(input, standalone, taskSuffix, standaloneRequestTokens, "standalone")
    const cachedRequestTokens = compactionOutputLimit({
      targetTokens,
      contextWindow: input.contextWindow,
      effort: input.reasoningEffort ?? undefined,
      outputCap: input.outputCap,
      availableWindow: warmAvailableWindow
    })
    try {
      return await completeSummary(
        input,
        input.cachedRequest,
        `${compactionSystem}\n\n${taskSuffix}`,
        cachedRequestTokens,
        "cached"
      )
    } catch (cause) {
      if (!canFallbackToStandalone(cause)) throw cause
      return completeSummary(input, standalone, taskSuffix, standaloneRequestTokens, "standalone")
    }
  }

  const summary = await runInitial()

  const wrappedBytes = Buffer.byteLength(handoffContent({ ...input, summary }))
  const maxNextContextBytes =
    Math.max(1, Math.floor(input.contextWindow / COMPACTION_WINDOW_DIVISOR)) *
    HANDOFF_BYTES_PER_TOKEN
  const softRewriteThreshold = Math.min(maxNextContextBytes, targetBytes * 2)
  const failsShrink = input.replacedBytes !== undefined && wrappedBytes >= input.replacedBytes
  if (wrappedBytes <= softRewriteThreshold && !failsShrink) return summary

  const rewriteTargetBytes =
    input.replacedBytes !== undefined && input.replacedBytes <= softRewriteThreshold
      ? Math.max(1, input.replacedBytes - wrapperBytes - 1)
      : summaryTargetBytes
  const rewriteTargetWords = Math.max(1, Math.floor(rewriteTargetBytes / HANDOFF_BYTES_PER_WORD))
  const sourceLineage =
    input.sourceSessionRef === undefined
      ? ""
      : ` and source chat ${JSON.stringify(input.sourceSessionRef)}`
  const rewriteInstruction = `The previous draft handoff was ${wrappedBytes} UTF-8 bytes, above the target budget. Rewrite only the draft above more concisely, targeting at most ${rewriteTargetWords} words. Keep active objective, constraints, user corrections, accepted decisions, open loops, and distinctive lookup hints for session_ref ${JSON.stringify(input.sessionRef)}${sourceLineage}. Return only the tightened handoff. Do not call tools.`
  const draftRequest = {
    ...cacheOptions,
    ...makeTextOnlyRequest(
      input.model,
      compactionSystem,
      `[DRAFT HANDOFF TO TIGHTEN]\n${summary}`,
      coldEffort,
      "Draft rewrite"
    )
  }
  try {
    const rewritten = await completeSummary(
      input,
      draftRequest,
      rewriteInstruction,
      standaloneRequestTokens,
      "rewrite"
    )
    return Buffer.byteLength(rewritten) < Buffer.byteLength(summary) ? rewritten : summary
  } catch (cause) {
    if (input.signal?.aborted === true) throw cause
    return summary
  }
}
