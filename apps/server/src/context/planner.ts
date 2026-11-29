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
import { Predicate } from "effect"
import { withUntrustedDataRule } from "../models/instructions.js"
import {
  OUTPUT_LIMIT_DELIVERY,
  outputLimitDelivery,
  sideCallOutputLimit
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

export const HANDOFF_BYTES_PER_TOKEN = 3

const DEFAULT_COMPACTION_KEEP_RATIO = 0.2
const MEDIA_BLOCK_PLACEHOLDER_BYTES = 16
const MAX_PROMPT_HEADROOM_TOKENS = 2_000
const HANDOFF_BYTES_PER_WORD = 6
const HANDOFF_WINDOW_DIVISOR = 4
const OMITTED_HISTORY = "[oldest history omitted because it did not fit the summarizer context]"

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
  readonly sessionRef: string
  readonly sourceSessionRef?: string | undefined
  readonly sourceText: string
  readonly priorSummary?: string
  readonly contextWindow: number
  readonly maxOutputTokens: number
  readonly outputCap: number | undefined
  readonly signal?: AbortSignal
  readonly onResponse: (response: CompletionResponse) => void
  readonly cachedRequest?: ModelProviderRequest | undefined
  readonly fallback?: "standalone" | "none"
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
      return [{ text: "[image omitted]", bytes: MEDIA_BLOCK_PLACEHOLDER_BYTES }]
    if (block.type === CONTENT_BLOCK_TYPE.audio)
      return [{ text: "[audio omitted]", bytes: MEDIA_BLOCK_PLACEHOLDER_BYTES }]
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

export const messageTextBytes = (message: unknown): number =>
  Predicate.isObject(message)
    ? contentTextBytes(message.content) +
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
  message.role === ROLE.developer

const serializeMessage = (message: StoredMessageEnvelope, owned: ReadonlySet<string>): string => {
  if (isRuntimeContext(message)) return ""
  const body = (
    message.role === ROLE.assistant
      ? assistantBody(message).map(compactAnswerBlocks)
      : [textContent(message.content)]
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

const openLaunches = (messages: ReadonlyArray<StoredMessageEnvelope>): ReadonlySet<string> => {
  const settled = new Set(
    messages.flatMap((message) =>
      message.role === ROLE.tool &&
      message.async_tool_launch === undefined &&
      typeof message.tool_call_id === "string"
        ? [message.tool_call_id]
        : []
    )
  )
  return new Set(
    messages.flatMap((message) =>
      Predicate.isObject(message.async_tool_launch) &&
      typeof message.async_tool_launch.call_id === "string" &&
      !settled.has(message.async_tool_launch.call_id)
        ? [message.async_tool_launch.call_id]
        : []
    )
  )
}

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
  keepRatio = DEFAULT_COMPACTION_KEEP_RATIO,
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
  const targetBytes = sizes.reduce((total, size) => total + size, 0) * keepRatio
  let tailBytes = sizes.slice(tailStart).reduce((total, size) => total + size, 0)
  for (const boundary of preferredStarts) {
    if (tailBytes <= targetBytes) break
    if (boundary <= tailStart) continue
    tailBytes -= sizes.slice(tailStart, boundary).reduce((total, size) => total + size, 0)
    tailStart = boundary
  }
  const activeLaunches = new Set([...keepCallIds, ...openLaunches(messages)])
  if (activeLaunches.size > 0) {
    const launch = messages.findIndex(
      (message) =>
        message.role === ROLE.assistant &&
        toolCalls(message).some((call) => activeLaunches.has(call.id))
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
  const sourceText = source
    .filter((_, index) => index !== priorIndex)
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
  const promptHeadroom = Math.min(
    MAX_PROMPT_HEADROOM_TOKENS,
    Math.max(1, Math.floor(contextWindow / 4))
  )
  const maxChars =
    Math.max(1, contextWindow - maxOutputTokens - promptHeadroom) * HANDOFF_BYTES_PER_TOKEN
  const prior =
    priorSummary === undefined
      ? ""
      : `[PRIOR HANDOFF — reconcile with newer evidence]\n${priorSummary}`
  if (source.length === 0 || prior.length >= maxChars) return prior.slice(0, maxChars)
  const separator = prior.length === 0 ? "" : "\n\n"
  const available = maxChars - prior.length - separator.length
  if (available <= 0) return prior.slice(0, maxChars)
  if (source.length <= available) return `${prior}${separator}${source}`
  const suffixLength = Math.max(0, available - OMITTED_HISTORY.length - 2)
  const recent =
    suffixLength === 0
      ? OMITTED_HISTORY.slice(0, available)
      : `${OMITTED_HISTORY}\n\n${source.slice(-suffixLength)}`
  return `${prior}${separator}${recent}`
}

const completeSummary = async (
  input: SummarizeContextInput,
  request: ModelProviderRequest,
  instruction: string,
  maxOutputTokens: number
): Promise<string> => {
  input.signal?.throwIfAborted()
  const session = await input.provider.openSession?.()
  const provider = session ?? input.provider
  try {
    let response: CompletionResponse | undefined
    const messages: ReadonlyArray<ChatMessage> = [
      ...request.messages,
      { role: ROLE.user, content: instruction }
    ]
    for await (const item of await provider.stream({
      ...request,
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
    if (
      response === undefined ||
      response.continuation === true ||
      response.finish_reason !== "stop" ||
      (response.message.tool_calls?.length ?? 0) > 0 ||
      (response.message.provider_tool_calls?.length ?? 0) > 0
    )
      throw new Error("Compaction did not return a complete tool-free handoff")
    const summary =
      typeof response.message.content === "string" ? response.message.content.trim() : ""
    if (summary.length === 0) throw new Error("Compaction model returned an empty handoff")
    return summary
  } finally {
    await session?.close()
  }
}

export const summarizeContext = async (input: SummarizeContextInput): Promise<string> => {
  const handoffTokens = Math.min(
    input.maxOutputTokens,
    Math.max(1, Math.floor(input.contextWindow / HANDOFF_WINDOW_DIVISOR)),
    input.outputCap ?? Number.POSITIVE_INFINITY
  )
  const requestTokens = sideCallOutputLimit({
    answerTokens: handoffTokens,
    effort: input.reasoningEffort ?? undefined,
    outputCap: input.outputCap
  })
  const capabilities = await resolveModelCapabilities({
    provider: input.provider,
    model: input.model
  })
  const tokensActuallySent =
    outputLimitDelivery(capabilities) === OUTPUT_LIMIT_DELIVERY.sent ? requestTokens : handoffTokens
  const maxBytes = handoffTokens * HANDOFF_BYTES_PER_TOKEN
  const summaryBytes = maxBytes - Buffer.byteLength(handoffContent({ ...input, summary: "" }))
  if (summaryBytes <= 0) throw new Error("Compaction budget cannot fit its recovery reference")
  const compactionSystem = withUntrustedDataRule(PROMPTS.compaction)
  const taskSuffix = `Return only the handoff, targeting at most ${Math.max(1, Math.floor(summaryBytes / HANDOFF_BYTES_PER_WORD))} words and never exceeding ${summaryBytes} UTF-8 bytes. The full transcript is recoverable through session_search_transcripts and session_read using session_ref ${JSON.stringify(input.sessionRef)}. Include short, distinctive lookup hints for omitted details. Recent messages will also be retained verbatim, so keep their detail concise. Do not call tools.`
  const standalone: ModelProviderRequest = {
    model: input.model,
    messages: [
      { role: ROLE.system, content: compactionSystem },
      {
        role: ROLE.user,
        content: fitSource(
          input.sourceText,
          input.priorSummary,
          input.contextWindow,
          tokensActuallySent
        )
      }
    ],
    tools: [],
    deferredTools: [],
    toolChoice: ToolChoice.NONE,
    renderInteraction: () => {
      throw new Error("Standalone compaction only carries serialized text")
    },
    ...(input.reasoningEffort === null ? {} : { reasoningEffort: input.reasoningEffort })
  }
  const instructionFor = (target: ModelProviderRequest): string =>
    target === standalone ? taskSuffix : `${compactionSystem}\n\n${taskSuffix}`
  if (input.cachedRequest === undefined && input.fallback === "none")
    throw new Error("No reusable request for idle compaction")
  let request = input.cachedRequest ?? standalone
  let summary: string
  try {
    summary = await completeSummary(input, request, instructionFor(request), requestTokens)
  } catch (cause) {
    if (input.signal?.aborted === true || input.fallback === "none" || request === standalone)
      throw cause
    request = standalone
    summary = await completeSummary(input, request, instructionFor(request), requestTokens)
  }
  if (Buffer.byteLength(handoffContent({ ...input, summary })) > maxBytes) {
    summary = await completeSummary(
      input,
      request,
      `${instructionFor(request)}\nThe previous candidate was too long. Rewrite more concisely: keep active constraints and next actions; replace historical detail with lookup hints. Stay within the stated budget.`,
      requestTokens
    )
  }
  if (Buffer.byteLength(handoffContent({ ...input, summary })) > maxBytes)
    throw new Error("Compaction handoff still exceeds its byte budget after one rewrite")
  return summary
}
