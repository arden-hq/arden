import { errorMessage } from "@arden-hq/std/errors"
import { isRecord } from "@arden-hq/std/json"
import { parseJsonText } from "@arden-hq/std/json-text"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { isAbortError, raceAbort } from "../abort.js"
import {
  ASSISTANT_OUTPUT_PART_TYPE,
  ASSISTANT_TEXT_PHASE,
  FinishReason,
  MODEL_STREAM_ITEM_TAG,
  TOOL_EXECUTION,
  type AgentEvent,
  type AssistantMessage,
  type AssistantOutputPart,
  type AssistantTextPhase,
  type CompletionResponse,
  type JsonObject,
  type Metadata,
  type ModelProvider,
  type ModelProviderRequest,
  type ModelStreamItem,
  type ProviderMessage,
  type ProviderToolCall,
  type ReadableOutputPart,
  type ReadablePartType,
  type ToolCall,
  type ToolDisplayTitle,
  type ToolExecution,
  type ToolMeta
} from "../contracts/index.js"
import {
  isReasoningPart,
  isTextPart,
  isToolCallPart,
  messageId as newMessageId,
  toolCallPart
} from "../contracts/helpers.js"
import { InvalidModelResponseError, ModelProviderError } from "../errors.js"
import { sanitizeToolDisplayTitle, splitToolArguments } from "../tools/dispatch.js"
import type { HistoryBuffer } from "./history.js"
import { admittedToolNames } from "./support.js"

export interface ModelTurnInput {
  readonly provider: ModelProvider
  readonly request: ModelProviderRequest
  readonly history: Pick<HistoryBuffer, "append">
  readonly metas: ReadonlyMap<string, ToolMeta>
  readonly emit: (event: AgentEvent) => Promise<void>
  readonly displayTitle?: ToolDisplayTitle
  readonly persistHost?: (host: Metadata) => JsonObject
  readonly mintMessageId?: (
    kind: ReadablePartType,
    position: { readonly fragment: number; readonly index: number }
  ) => string
  readonly onToolCallReady?: (call: ToolCall, checkpoint: () => Promise<void>) => Promise<void>
  readonly checkpoint?: () => Promise<void>
  readonly commitOutput?: (operation: () => Promise<void>) => Promise<void>
  readonly privateAssistantText?: boolean
}

export interface ModelTurnOutput {
  readonly finalText: string
  readonly response: CompletionResponse
  readonly streamedToolInputIds: ReadonlySet<string>
  readonly lastTextId: string | null
}

interface ToolStartSnapshot {
  readonly timestamp: number
  readonly parentId: string | null
  readonly persisted: JsonObject
}

interface StreamedToolInput {
  toolId: string | null
  name: string | null
  arguments: string
  started: boolean
  ended: boolean
}

type ToolStartEvent = Extract<AgentEvent, { readonly _tag: "ToolInputStarted" | "ToolStarted" }>

const ROOT = { depth: 0, parent_id: null } as const
const startKey = (execution: ToolExecution, toolId: string): string => `${execution}:${toolId}`
const persistedStart = (snapshot: ToolStartSnapshot | undefined) =>
  snapshot === undefined
    ? {}
    : { started_at: snapshot.timestamp, parent_id: snapshot.parentId, ...snapshot.persisted }

const providerHost = (
  call: ProviderToolCall,
  metas: ReadonlyMap<string, ToolMeta>
): Readonly<Record<string, unknown>> => ({
  ...(metas.get(call.name)?.host ?? {}),
  ...(call.source_refs === undefined ? {} : { source_refs: call.source_refs })
})

const providerStarted = (
  call: ProviderToolCall,
  metas: ReadonlyMap<string, ToolMeta>
): ToolStartEvent => ({
  ...ROOT,
  _tag: "ToolStarted",
  tool_id: call.id,
  name: call.name,
  args: { ...(call.arguments ?? {}) },
  host: providerHost(call, metas),
  execution: TOOL_EXECUTION.provider
})

const persistedToolCall = (
  call: ToolCall,
  snapshot: ToolStartSnapshot | undefined,
  displayTitleArg: ToolDisplayTitle | undefined
): ToolCall => {
  const { display_title: rawTitle, function: rawFn, ...metadata } = call
  let args = rawFn.arguments
  let displayTitle =
    displayTitleArg === undefined ? undefined : sanitizeToolDisplayTitle(rawTitle, displayTitleArg)
  try {
    const decoded: unknown = parseJsonText(rawFn.arguments)
    if (isRecord(decoded)) {
      const projected = splitToolArguments(decoded, rawTitle, displayTitleArg)
      args = JSON.stringify(projected.args)
      displayTitle = projected.displayTitle
    }
  } catch {}
  return {
    ...metadata,
    function: { ...rawFn, arguments: args },
    ...(displayTitle === undefined ? {} : { display_title: displayTitle }),
    ...persistedStart(snapshot)
  }
}

const fallbackOutputParts = (
  response: CompletionResponse,
  streamed: ReadonlyArray<AssistantOutputPart>
): ReadonlyArray<AssistantOutputPart> => {
  const { message } = response
  let parts = [...streamed]
  const reasoning = message.reasoning_content ?? ""
  const reasoningIdx = parts.flatMap((p, i) => (isReasoningPart(p) ? [i] : []))
  if (reasoning.length > 0 && reasoningIdx.length === 0)
    parts.unshift({ type: "reasoning", text: reasoning })
  else if (reasoning.length > 0 && reasoningIdx.length === 1 && reasoningIdx[0] !== undefined)
    parts[reasoningIdx[0]] = { type: "reasoning", text: reasoning }
  const content = message.content ?? ""
  const textIdx = parts.flatMap((p, i) => (isTextPart(p) ? [i] : []))
  const finalIdx = textIdx.at(-1)
  if (content.length > 0 && textIdx.length === 0) parts.push({ type: "text", text: content })
  else if (content.length > 0 && textIdx.length === 1 && textIdx[0] !== undefined)
    parts[textIdx[0]] = { type: "text", text: content }
  else if (content.length > 0 && finalIdx !== undefined) {
    const prefix = textIdx
      .slice(0, -1)
      .map((i) => {
        const part = parts[i]
        return isTextPart(part) ? part.text : ""
      })
      .join("")
    const finalPart = parts[finalIdx]
    const suffix = content.startsWith(prefix) ? content.slice(prefix.length) : ""
    if (isTextPart(finalPart) && suffix.length > 0) parts[finalIdx] = { ...finalPart, text: suffix }
  }
  if (parts.flatMap((p) => (isTextPart(p) ? [p.text] : [])).join("") !== content) {
    const firstText = parts.findIndex(isTextPart)
    const phase = parts.some((p) => isTextPart(p) && p.phase === ASSISTANT_TEXT_PHASE.finalAnswer)
      ? ASSISTANT_TEXT_PHASE.finalAnswer
      : parts.flatMap((p) => (isTextPart(p) && p.phase !== undefined ? [p.phase] : []))[0]
    const merged: AssistantOutputPart = {
      type: "text",
      text: content,
      ...(phase === undefined ? {} : { phase })
    }
    parts = parts.flatMap((p, i): ReadonlyArray<AssistantOutputPart> => {
      if (!isTextPart(p)) return [p]
      return i === firstText && content.length > 0 ? [merged] : []
    })
  }
  const seen = new Set(
    parts.flatMap((p) => (isToolCallPart(p) ? [startKey(p.execution, p.tool_call_id)] : []))
  )
  parts.push(
    ...(message.provider_tool_calls ?? [])
      .filter((c) => !seen.has(startKey(TOOL_EXECUTION.provider, c.id)))
      .map((c) => toolCallPart(c.id, TOOL_EXECUTION.provider)),
    ...(message.tool_calls ?? [])
      .filter((c) => !seen.has(startKey(TOOL_EXECUTION.runtime, c.id)))
      .map((c) => toolCallPart(c.id, TOOL_EXECUTION.runtime))
  )
  return parts
}

export const assistantMessage = (
  response: CompletionResponse,
  messageId: string,
  streamedTextId: string | null,
  outputParts: ReadonlyArray<AssistantOutputPart>,
  starts: ReadonlyMap<string, ToolStartSnapshot>,
  displayTitle: ToolDisplayTitle | undefined,
  privateAssistantText?: boolean,
  offered?: ReadonlySet<string>
): AssistantMessage => {
  const { message } = response
  return {
    message_id: messageId,
    role: ROLE.assistant,
    content: message.content ?? "",
    ...(privateAssistantText === true ? { private_text: true } : {}),
    ...(message.tool_calls === null || message.tool_calls.length === 0
      ? {}
      : {
          tool_calls: message.tool_calls.map((call) => {
            const persisted = persistedToolCall(
              call,
              starts.get(startKey(TOOL_EXECUTION.runtime, call.id)),
              displayTitle
            )
            return offered?.has(call.function.name) === false
              ? { ...persisted, unavailable: true }
              : persisted
          })
        }),
    ...(message.reasoning_content === null ? {} : { reasoning_content: message.reasoning_content }),
    ...(message.provider_tool_calls === undefined ||
    message.provider_tool_calls === null ||
    message.provider_tool_calls.length === 0
      ? {}
      : {
          provider_tool_calls: message.provider_tool_calls.map((c) => ({
            id: c.id,
            name: c.name,
            arguments: { ...(c.arguments ?? {}) },
            ...(c.result === undefined ? {} : { result: c.result }),
            ...(c.done === undefined ? {} : { done: c.done }),
            ...(c.source_refs === undefined
              ? {}
              : { source_refs: c.source_refs.map((s) => ({ ...s })) }),
            ...persistedStart(starts.get(startKey(TOOL_EXECUTION.provider, c.id)))
          }))
        }),
    output_parts: [...outputParts],
    ...(message.provider_state === undefined ? {} : { provider_state: message.provider_state }),
    ...(message.origin === undefined ? {} : { origin: message.origin }),
    ...(streamedTextId === null ? {} : { client_id: streamedTextId })
  }
}

const validateCompletion = (response: CompletionResponse): CompletionResponse => {
  if (response.message.role !== ROLE.assistant)
    throw new InvalidModelResponseError("model response role must be assistant")
  if (response.finish_reason === null)
    throw new InvalidModelResponseError("model response is missing its terminal reason")
  if (response.finish_reason === FinishReason.CONTENT_FILTER)
    throw new InvalidModelResponseError("the provider blocked the model response")
  if (
    response.finish_reason !== FinishReason.STOP &&
    response.finish_reason !== FinishReason.TOOL_CALLS &&
    response.finish_reason !== FinishReason.LENGTH
  )
    throw new InvalidModelResponseError(
      `unsupported model terminal reason: ${String(response.finish_reason)}`
    )
  return response
}

const openProviderStream = async (
  provider: ModelProvider,
  request: ModelProviderRequest
): Promise<AsyncIterator<ModelStreamItem>> => {
  let source: Iterable<ModelStreamItem> | AsyncIterable<ModelStreamItem>
  try {
    source = await provider.stream(request)
  } catch (cause) {
    if (isAbortError(cause)) throw cause
    throw new ModelProviderError(`model provider failed: ${errorMessage(cause)}`, cause)
  }
  return Symbol.asyncIterator in source
    ? source[Symbol.asyncIterator]()
    : (async function* () {
        yield* source
      })()
}

export const runModelTurn = async (input: ModelTurnInput): Promise<ModelTurnOutput> => {
  const offered = admittedToolNames(input.request)
  const readyCalls = new Map<string, ToolCall>()
  const persistedIds = new Set<string>()
  const persistedProviderCalls = new Map<string, ProviderToolCall>()
  const persistedTexts: string[] = []
  const finalParts: string[] = []
  let fragments = 0
  const mintId = (kind: ReadablePartType, index: number): string =>
    input.mintMessageId === undefined
      ? newMessageId(kind)
      : input.mintMessageId(kind, { fragment: fragments, index })

  let parts: AssistantOutputPart[] = []
  const textIdsByPart = new Map<number, string>()
  const messageIds = new Set<string>()
  let counts = { text: 0, reasoning: 0 }
  let open:
    | {
        readonly kind: ReadablePartType
        readonly id: string
        readonly partIndex: number | undefined
        text: string
      }
    | undefined
  let fragmentId = mintId(ASSISTANT_OUTPUT_PART_TYPE.text, 0)
  let lastTextId = fragmentId
  let response: CompletionResponse | undefined
  let toolInputs = new Map<number, StreamedToolInput>()
  let toolInputIds = new Set<string>()
  let providerToolIds = new Set<string>()
  let completedProviderToolIds = new Set<string>()
  let toolStarts = new Map<string, ToolStartSnapshot>()
  let cutAtCommit = false

  const beginFragment = (): void => {
    parts = []
    textIdsByPart.clear()
    messageIds.clear()
    counts = { text: 0, reasoning: 0 }
    open = undefined
    fragmentId = mintId(ASSISTANT_OUTPUT_PART_TYPE.text, 0)
    lastTextId = fragmentId
  }

  const closeOpen = async (): Promise<void> => {
    const block = open
    if (block === undefined) return
    open = undefined
    await input.emit(
      block.kind === ASSISTANT_OUTPUT_PART_TYPE.reasoning
        ? { ...ROOT, _tag: "ReasoningEnded", message_id: block.id }
        : { ...ROOT, _tag: "TextEnded", message_id: block.id, content: block.text }
    )
  }

  const startBlock = async (
    kind: ReadablePartType,
    partIndex: number | undefined
  ): Promise<void> => {
    const index = counts[kind]++
    const id =
      kind === ASSISTANT_OUTPUT_PART_TYPE.text && index === 0 ? fragmentId : mintId(kind, index)
    open = { kind, id, partIndex, text: "" }
    messageIds.add(id)
    if (kind === ASSISTANT_OUTPUT_PART_TYPE.text) {
      lastTextId = id
      if (partIndex !== undefined) textIdsByPart.set(partIndex, id)
    }
    await input.emit({
      ...ROOT,
      _tag: kind === ASSISTANT_OUTPUT_PART_TYPE.text ? "TextStarted" : "ReasoningStarted",
      message_id: id,
      record_id: fragmentId
    })
  }

  const appendOpen = async (content: string): Promise<void> => {
    if (open === undefined) return
    open.text += content
    if (open.partIndex !== undefined) parts[open.partIndex] = { type: open.kind, text: open.text }
    await input.emit({
      ...ROOT,
      _tag: open.kind === ASSISTANT_OUTPUT_PART_TYPE.text ? "TextDelta" : "ReasoningDelta",
      message_id: open.id,
      content
    })
  }

  const pushDelta = async (kind: ReadablePartType, content: string): Promise<void> => {
    const text =
      kind === ASSISTANT_OUTPUT_PART_TYPE.reasoning && open?.kind !== kind
        ? content.trimStart()
        : content
    if (text.length === 0) return
    if (open?.kind !== kind) {
      await closeOpen()
      await startBlock(kind, parts.length)
      parts.push({ type: kind, text: "" })
    }
    await appendOpen(text)
  }

  const completeReadable = async (part: ReadableOutputPart, index: number): Promise<void> => {
    const streamed = parts[index]
    if (streamed !== undefined) {
      if (isToolCallPart(streamed)) return
      const suffix = part.text.slice(streamed.text.length)
      if (suffix.length > 0) await appendOpen(suffix)
      if (open?.partIndex === index) await closeOpen()
      return
    }
    await closeOpen()
    await startBlock(part.type, index)
    parts.push({ ...part, text: "" })
    if (part.text.length > 0) await appendOpen(part.text)
    await closeOpen()
  }

  const emitToolStart = async (event: ToolStartEvent, execution: ToolExecution): Promise<void> => {
    const timestamp = Date.now()
    toolStarts.set(startKey(execution, event.tool_id), {
      timestamp,
      parentId: event.parent_id ?? null,
      persisted: input.persistHost?.(event.host) ?? {}
    })
    await input.emit({ ...event, timestamp })
  }

  const emitRuntimeToolStart = async (
    toolId: string,
    name: string,
    initialArgs: string
  ): Promise<void> => {
    await emitToolStart(
      {
        ...ROOT,
        _tag: "ToolInputStarted",
        tool_id: toolId,
        name,
        message_id: fragmentId,
        host: { ...(input.metas.get(name)?.host ?? {}) }
      },
      TOOL_EXECUTION.runtime
    )
    if (initialArgs.length > 0)
      await input.emit({ ...ROOT, _tag: "ToolInputDelta", tool_id: toolId, delta: initialArgs })
  }

  const completeProviderTool = async (call: ProviderToolCall): Promise<void> => {
    if (completedProviderToolIds.has(call.id)) return
    const start = toolStarts.get(startKey(TOOL_EXECUTION.provider, call.id))
    await input.emit({
      ...ROOT,
      _tag: "ToolCompleted",
      tool_id: call.id,
      name: call.name,
      result: call.result ?? "",
      preview: call.result ?? "",
      duration_ms: start === undefined ? 0 : Math.max(0, Math.trunc(Date.now() - start.timestamp)),
      is_error: false,
      data: { provider_executed: true },
      retryable: null,
      message_extras: {},
      host: providerHost(call, input.metas),
      model_content: [],
      ends_turn: false,
      execution: TOOL_EXECUTION.provider
    })
    completedProviderToolIds.add(call.id)
  }

  const resetProjection = (): void => {
    beginFragment()
    toolInputs = new Map()
    toolInputIds = new Set(persistedIds)
    providerToolIds = new Set(persistedProviderCalls.keys())
    completedProviderToolIds = new Set(
      [...completedProviderToolIds].filter((id) => persistedProviderCalls.has(id))
    )
    toolStarts = new Map(
      [...toolStarts].filter(
        ([key]) =>
          [...persistedIds].some((id) => key === startKey(TOOL_EXECUTION.runtime, id)) ||
          [...persistedProviderCalls.keys()].some(
            (id) => key === startKey(TOOL_EXECUTION.provider, id)
          )
      )
    )
  }

  const emitProjectionReset = (): Promise<void> =>
    input.emit({
      ...ROOT,
      _tag: "ModelResponseReset",
      message_ids: [...messageIds],
      tool_call_ids: [...new Set([...toolInputIds, ...providerToolIds])]
        .filter((id) => !persistedIds.has(id) && !persistedProviderCalls.has(id))
        .sort()
    })

  const retractDroppedCalls = async (message: ProviderMessage): Promise<void> => {
    const final = new Set([
      ...(message.tool_calls ?? []).map((c) => c.id),
      ...(message.provider_tool_calls ?? []).map((c) => c.id),
      ...persistedIds,
      ...persistedProviderCalls.keys()
    ])
    const dropped = new Set([...toolInputIds, ...providerToolIds].filter((id) => !final.has(id)))
    if (dropped.size === 0) return
    await input.emit({
      ...ROOT,
      _tag: "ModelResponseReset",
      message_ids: [],
      tool_call_ids: [...dropped].sort()
    })
    const moved = new Map<number, number>()
    parts = parts.filter((part, index) => {
      if (isToolCallPart(part) && dropped.has(part.tool_call_id)) return false
      moved.set(index, moved.size)
      return true
    })
    const prevTextIds = [...textIdsByPart]
    textIdsByPart.clear()
    for (const [index, id] of prevTextIds) {
      const to = moved.get(index)
      if (to !== undefined) textIdsByPart.set(to, id)
    }
    if (open?.partIndex !== undefined) open = { ...open, partIndex: moved.get(open.partIndex) }
    toolInputIds = new Set([...toolInputIds].filter((id) => !dropped.has(id)))
    providerToolIds = new Set([...providerToolIds].filter((id) => !dropped.has(id)))
    toolInputs = new Map(
      [...toolInputs].filter(([, s]) => s.toolId === null || !dropped.has(s.toolId))
    )
    toolStarts = new Map(
      [...toolStarts].filter(
        ([k]) =>
          ![...dropped].some(
            (id) =>
              k === startKey(TOOL_EXECUTION.runtime, id) ||
              k === startKey(TOOL_EXECUTION.provider, id)
          )
      )
    )
  }

  const reconcileOutputParts = async (
    canonicalParts: ReadonlyArray<AssistantOutputPart>,
    completionResponse: CompletionResponse
  ): Promise<void> => {
    const { message } = completionResponse
    const runtimeCalls = new Map((message.tool_calls ?? []).map((c) => [c.id, c]))
    const providerCalls = new Map((message.provider_tool_calls ?? []).map((c) => [c.id, c]))
    const extendable = parts.every((part, index) => {
      const canonical = canonicalParts[index]
      if (isToolCallPart(part)) {
        return (
          isToolCallPart(canonical) &&
          canonical.execution === part.execution &&
          canonical.tool_call_id === part.tool_call_id
        )
      }
      return (
        canonical?.type === part.type &&
        canonical.text.startsWith(part.text) &&
        (canonical.text.length === part.text.length || open?.partIndex === index)
      )
    })
    if (!extendable) {
      await emitProjectionReset()
      resetProjection()
    }
    if (canonicalParts.length > 0 && canonicalParts.every(isToolCallPart) && counts.text === 0) {
      await closeOpen()
      await startBlock(ASSISTANT_OUTPUT_PART_TYPE.text, undefined)
      await closeOpen()
    }
    for (const [index, part] of canonicalParts.entries()) {
      const streamed = parts[index] !== undefined
      if (!isToolCallPart(part)) {
        await completeReadable(part, index)
        continue
      }
      if (!streamed) {
        await closeOpen()
        parts.push({ ...part })
      }
      if (part.execution === TOOL_EXECUTION.provider) {
        const call = providerCalls.get(part.tool_call_id)
        if (call === undefined)
          throw new InvalidModelResponseError(
            "output_parts references a missing provider tool call"
          )
        if (!providerToolIds.has(call.id)) {
          providerToolIds.add(call.id)
          await emitToolStart(providerStarted(call, input.metas), TOOL_EXECUTION.provider)
        }
        await completeProviderTool(call)
        continue
      }
      const call = runtimeCalls.get(part.tool_call_id)
      if (call === undefined)
        throw new InvalidModelResponseError("output_parts references a missing runtime tool call")
      if (toolInputIds.has(call.id)) {
        const state = [...toolInputs.values()].find((v) => v.toolId === call.id)
        if (state !== undefined && !state.ended) {
          state.ended = true
          await input.emit({ ...ROOT, _tag: "ToolInputEnded", tool_id: call.id })
        }
        continue
      }
      toolInputIds.add(call.id)
      await emitRuntimeToolStart(call.id, call.function.name, call.function.arguments)
      await input.emit({ ...ROOT, _tag: "ToolInputEnded", tool_id: call.id })
    }
  }

  const processItem = async (item: ModelStreamItem): Promise<void> => {
    switch (item._tag) {
      case MODEL_STREAM_ITEM_TAG.textDelta:
        return pushDelta(ASSISTANT_OUTPUT_PART_TYPE.text, item.content)
      case MODEL_STREAM_ITEM_TAG.reasoningDelta:
        return pushDelta(ASSISTANT_OUTPUT_PART_TYPE.reasoning, item.content)
      case MODEL_STREAM_ITEM_TAG.toolCallDelta: {
        let state = toolInputs.get(item.index)
        if (state === undefined) {
          state = { toolId: null, name: null, arguments: "", started: false, ended: false }
          toolInputs.set(item.index, state)
        }
        if (item.tool_id !== undefined && item.tool_id !== null) state.toolId = item.tool_id
        if (item.name !== undefined && item.name !== null) state.name = item.name
        if (item.arguments_delta !== undefined && item.arguments_delta !== null)
          state.arguments += item.arguments_delta
        if (state.toolId !== null && state.name !== null && !state.started) {
          await closeOpen()
          state.started = true
          toolInputIds.add(state.toolId)
          parts.push(toolCallPart(state.toolId, TOOL_EXECUTION.runtime))
          await emitRuntimeToolStart(state.toolId, state.name, state.arguments)
        } else if (
          item.arguments_delta !== undefined &&
          item.arguments_delta !== null &&
          state.started &&
          state.toolId !== null
        ) {
          await input.emit({
            ...ROOT,
            _tag: "ToolInputDelta",
            tool_id: state.toolId,
            delta: item.arguments_delta
          })
        }
        if (item.done === true && state.started && !state.ended && state.toolId !== null) {
          state.ended = true
          await input.emit({ ...ROOT, _tag: "ToolInputEnded", tool_id: state.toolId })
        }
        return
      }
      case MODEL_STREAM_ITEM_TAG.providerToolCall: {
        const { call } = item
        if (providerToolIds.has(call.id)) return
        await closeOpen()
        providerToolIds.add(call.id)
        parts.push(toolCallPart(call.id, TOOL_EXECUTION.provider))
        await emitToolStart(providerStarted(call, input.metas), TOOL_EXECUTION.provider)
        return
      }
      case MODEL_STREAM_ITEM_TAG.outputItemReady: {
        const commit = async (): Promise<void> => {
          const fragment: CompletionResponse = {
            _tag: "Completed",
            model: input.request.model,
            finish_reason: "tool_calls",
            usage: { completion_tokens: 0 },
            message: item.message
          }
          for (const call of item.message.tool_calls ?? []) {
            if (readyCalls.has(call.id))
              throw new InvalidModelResponseError("a completed tool call was emitted twice")
            readyCalls.set(call.id, call)
          }
          const canonical = item.message.output_parts ?? fallbackOutputParts(fragment, parts)
          await reconcileOutputParts(canonical, fragment)
          await closeOpen()
          const persisted = assistantMessage(
            fragment,
            fragmentId,
            canonical.some(isTextPart) ? fragmentId : null,
            canonical,
            toolStarts,
            input.displayTitle,
            input.privateAssistantText,
            offered
          )
          input.history.append(persisted)
          persistedTexts.push(typeof persisted.content === "string" ? persisted.content : "")
          fragments += 1
          for (const call of persisted.tool_calls ?? []) persistedIds.add(call.id)
          for (const call of persisted.provider_tool_calls ?? [])
            persistedProviderCalls.set(call.id, call)
          for (const [index, part] of canonical.entries()) {
            if (isTextPart(part) && part.phase === ASSISTANT_TEXT_PHASE.finalAnswer)
              finalParts.push(part.text)
            const id = textIdsByPart.get(index)
            if (isTextPart(part) && part.phase !== undefined && id !== undefined)
              await input.emit({
                ...ROOT,
                _tag: "TextPhaseResolved",
                message_id: id,
                phase: part.phase
              })
          }
          beginFragment()
          for (const call of item.message.tool_calls ?? []) {
            await input.onToolCallReady?.(
              persistedToolCall(
                call,
                toolStarts.get(startKey(TOOL_EXECUTION.runtime, call.id)),
                input.displayTitle
              ),
              async () => {
                await input.checkpoint?.()
              }
            )
          }
        }
        await (input.commitOutput === undefined ? commit() : input.commitOutput(commit))
        return
      }
      case MODEL_STREAM_ITEM_TAG.providerStreamRetry: {
        if (fragments > 0) {
          if (
            messageIds.size > 0 ||
            [...toolInputIds].some((id) => !persistedIds.has(id)) ||
            [...providerToolIds].some((id) => !persistedProviderCalls.has(id))
          )
            await emitProjectionReset()
          resetProjection()
          const calls = [...readyCalls.values()]
          response = {
            _tag: "Completed",
            model: input.request.model,
            finish_reason: calls.length > 0 ? "tool_calls" : "stop",
            ...(calls.length > 0 ? {} : { continuation: true }),
            usage: { completion_tokens: 0 },
            message: {
              role: ROLE.assistant,
              content: persistedTexts.join(""),
              tool_calls: calls,
              reasoning_content: null,
              provider_tool_calls: [...persistedProviderCalls.values()]
            }
          }
          cutAtCommit = true
          return
        }
        readyCalls.clear()
        await input.emit({
          ...ROOT,
          _tag: "ModelStreamRetry",
          attempt: item.attempt,
          max_attempts: item.maxAttempts
        })
        if (messageIds.size > 0 || toolInputIds.size > 0 || providerToolIds.size > 0)
          await emitProjectionReset()
        response = undefined
        resetProjection()
        return
      }
      case MODEL_STREAM_ITEM_TAG.completed: {
        if (response !== undefined)
          throw new InvalidModelResponseError(
            "model stream emitted more than one CompletionResponse"
          )
        response = item
        return
      }
    }
  }

  const keepStopped = (): void => {
    const written = parts.filter(
      (part): part is ReadableOutputPart => !isToolCallPart(part) && part.text.length > 0
    )
    if (written.length === 0) return
    const joined = (kind: ReadablePartType) =>
      written
        .filter((part) => part.type === kind)
        .map((part) => part.text)
        .join("")
    const reasoning = joined(ASSISTANT_OUTPUT_PART_TYPE.reasoning)
    const stopped: CompletionResponse = {
      _tag: "Completed",
      model: input.request.model,
      finish_reason: FinishReason.STOP,
      usage: { completion_tokens: 0 },
      message: {
        role: ROLE.assistant,
        content: joined(ASSISTANT_OUTPUT_PART_TYPE.text),
        tool_calls: [],
        reasoning_content: reasoning.length === 0 ? null : reasoning
      }
    }
    input.history.append({
      ...assistantMessage(
        stopped,
        fragmentId,
        written.some(isTextPart) ? fragmentId : null,
        written,
        toolStarts,
        input.displayTitle,
        input.privateAssistantText,
        offered
      ),
      stopped: true
    })
  }

  const iterator = await openProviderStream(input.provider, input.request)
  let committed = false
  let validResponse: CompletionResponse
  let resolvedPhases: ReadonlyArray<{
    readonly messageId: string
    readonly phase: AssistantTextPhase
  }>
  try {
    while (true) {
      let next: IteratorResult<ModelStreamItem>
      try {
        next = await raceAbort(iterator.next(), input.request.signal)
      } catch (cause) {
        if (isAbortError(cause) || cause instanceof ModelProviderError) throw cause
        throw new ModelProviderError(`model provider stream failed: ${errorMessage(cause)}`, cause)
      }
      if (next.done) break
      await processItem(next.value)
      if (cutAtCommit) {
        void Promise.resolve()
          .then(() => iterator.return?.())
          .catch(() => undefined)
        break
      }
    }

    if (response === undefined)
      throw new InvalidModelResponseError("model stream ended without a CompletionResponse")
    validResponse = validateCompletion(response)

    const finalCalls = validResponse.message.tool_calls ?? []
    if (fragments > 0 && persistedTexts.join("") !== (validResponse.message.content ?? ""))
      throw new InvalidModelResponseError(
        "terminal response changed or omitted completed text fragments"
      )
    for (const ready of readyCalls.values()) {
      const final = finalCalls.find((c) => c.id === ready.id)
      if (
        final === undefined ||
        final.function.name !== ready.function.name ||
        final.function.arguments !== ready.function.arguments ||
        final.async !== ready.async
      )
        throw new InvalidModelResponseError(
          "terminal response changed or omitted a completed tool call"
        )
    }
    if (fragments > 0 && finalCalls.some((c) => !readyCalls.has(c.id)))
      throw new InvalidModelResponseError(
        "terminal response contains a tool call without its completed fragment"
      )

    await retractDroppedCalls(validResponse.message)
    const canonicalParts =
      validResponse.message.output_parts ?? fallbackOutputParts(validResponse, parts)
    if (finalParts.length === 0) {
      for (const part of canonicalParts) {
        if (isTextPart(part) && part.phase === ASSISTANT_TEXT_PHASE.finalAnswer)
          finalParts.push(part.text)
      }
    }
    if (fragments === 0) {
      await reconcileOutputParts(canonicalParts, validResponse)
      if (counts.text === 0) {
        await closeOpen()
        await startBlock(ASSISTANT_OUTPUT_PART_TYPE.text, undefined)
      }
    }

    resolvedPhases = (fragments > 0 ? [] : canonicalParts).flatMap((part, index) => {
      if (!isTextPart(part) || part.phase === undefined) return []
      const id = textIdsByPart.get(index)
      if (id === undefined)
        throw new InvalidModelResponseError("text output part is missing its projected message id")
      return [{ messageId: id, phase: part.phase }]
    })

    if (fragments === 0) {
      input.history.append(
        assistantMessage(
          validResponse,
          fragmentId,
          canonicalParts.some(isTextPart) ? fragmentId : null,
          canonicalParts,
          toolStarts,
          input.displayTitle,
          input.privateAssistantText,
          offered
        )
      )
    }
    committed = true
  } catch (cause) {
    await closeOpen().catch(() => undefined)
    void Promise.resolve()
      .then(() => iterator.return?.())
      .catch(() => undefined)
    if (!committed && (isAbortError(cause) || input.request.signal?.aborted === true)) keepStopped()
    throw cause
  }
  await closeOpen()
  for (const resolved of resolvedPhases) {
    await input.emit({
      ...ROOT,
      _tag: "TextPhaseResolved",
      message_id: resolved.messageId,
      phase: resolved.phase
    })
  }
  const finalText =
    finalParts.length > 0 || validResponse.has_final_answer === true
      ? finalParts.join("")
      : (validResponse.message.content ?? "")
  return {
    response: validResponse,
    finalText: finalText.trim(),
    streamedToolInputIds: toolInputIds,
    lastTextId
  }
}
