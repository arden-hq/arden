import { ROLE } from "@arden-hq/std/message-vocabulary"
import { isAbortError } from "../abort.js"
import {
  DELIVERY_MODE,
  FinishReason,
  StopReason,
  TOOL_SEARCH_MODE,
  usageInputTokens,
  type AgentEvent,
  type AgentHooks,
  type AgentStreamEvent,
  type ChatMessage,
  type CompletionResponse,
  type DeliveryMode,
  type JsonObject,
  type Metadata,
  type ModelProvider,
  type ModelProviderRequest,
  type ModelRequest,
  type PendingToolCall,
  type PendingToolRequest,
  type ProviderMessage,
  type ResponseFormat,
  type ToolCall,
  type ToolMeta,
  type ToolPaused,
  type ToolResult,
  type ToolSearch,
  type Toolset,
  type Usage,
  type UserMessage
} from "../contracts/index.js"
import { addUsage, loadedToolNames, messageId, zeroUsage } from "../contracts/helpers.js"
import { PROVIDER_ERROR_CODE, providerErrorCode, StructuredOutputError } from "../errors.js"
import { makeSemaphore } from "../internal/concurrency.js"
import { decodeMessages, normalizeToolResult } from "../internal/validate.js"
import {
  claimToolExecution,
  decorateToolResult,
  dispatchToolCalls,
  type BackgroundedCall,
  type DispatchOutput,
  type ToolConcurrency
} from "../tools/dispatch.js"
import { makeToolSearch } from "../tools/search.js"
import { applyJsonSchemaConverter } from "../tools/tool.js"
import type { AgentConfig } from "./agent.js"
import {
  BackgroundTools,
  isBackgroundCall,
  pendingBackgroundCalls,
  StreamingTools,
  type StreamedToolResults
} from "./background-tools.js"
import {
  harnessNotice,
  hasToolSearchHistory,
  isConversationalInput,
  isHumanMessage,
  makeHistoryBuffer,
  partitionToolEntries,
  renderInteraction,
  syncDeferredToolHistory,
  type HistoryBuffer
} from "./history.js"
import { runModelTurn, type ModelTurnOutput } from "./model-turn.js"
import {
  admitToolCalls,
  appendBudgetDenials,
  appendCancelledResults,
  appendOutputLimitContinuation,
  applyCanonicalHistorySteps,
  applyModelRequestProjections,
  budgetDenialResult,
  correctionContent,
  formatIssues,
  hookCall,
  incompleteToolStep,
  invoke,
  loadDeferredCalls,
  maxOutputLimitContinuations,
  nextNoProgressCount,
  prepareProviderRequest,
  recoveredTerminalText,
  resolveModelCapabilities,
  terminalCompletionText,
  turnEndingBatchRefusal,
  turnEndingContext,
  turnEndingToolRejection,
  emitUndispatchedReset,
  validateOutputText,
  type AgentOutputOptions
} from "./support.js"

export interface AgentWiring {
  readonly config: AgentConfig
  readonly provider: ModelProvider
  readonly toolset: Toolset
  readonly hooks: AgentHooks
  readonly clock: () => number
  readonly persistHost?: (host: Metadata) => JsonObject
  readonly preloadTools?: ReadonlyArray<string>
}

export type Emit = (event: AgentStreamEvent) => Promise<void>

export type StepView = Omit<ModelRequest, "step" | "previousResponse"> & {
  readonly overflowAnswered: boolean
  readonly toolSearch?: ToolSearch
  readonly metas: ReadonlyMap<string, ToolMeta>
  readonly asyncMode: DeliveryMode
}

interface RunState {
  inputAdmission: { pending: boolean }
  streamedTools: StreamedToolResults
  readonly startedAtMs: number
  step: number
  toolCalls: number
  resultText: string
  noProgressSteps: number
  outputLimitContinuations: number
  usage: Usage
  toolTimeMs: number
  lastResponse: CompletionResponse | null
  modelTurnCount: number
  structuredObject: { readonly value: unknown } | null
  outputCorrectionUsed: boolean
  finalTextChecked: boolean
  deferredNames: ReadonlySet<string> | undefined
}

export interface Run extends ToolConcurrency {
  readonly wiring: AgentWiring
  readonly messages: ReadonlyArray<ChatMessage>
  readonly history: HistoryBuffer
  readonly state: RunState
  readonly signal: AbortSignal
  readonly emit: Emit
  readonly tryEmit?: (event: AgentEvent) => boolean
  readonly output?: AgentOutputOptions
  readonly responseFormat: ResponseFormat | null
  readonly toolsController: AbortController
  readonly toolSignal: AbortSignal
  readonly backgroundSignal: AbortSignal
  readonly detachBackground: () => void
  readonly background: BackgroundTools
}

const toolCallLimitReached = ({ wiring, state }: Run): boolean =>
  wiring.config.maxToolCalls !== undefined && state.toolCalls >= wiring.config.maxToolCalls

const noProgressLimitReached = ({ wiring, state }: Run): boolean =>
  wiring.config.maxNoProgressSteps > 0 && state.noProgressSteps >= wiring.config.maxNoProgressSteps

const reserveToolCalls = (run: Run, count: number): boolean => {
  const limit = run.wiring.config.maxToolCalls
  if (limit !== undefined && run.state.toolCalls + count > limit) return false
  run.state.toolCalls += count
  return true
}

const checkpointHistory = (history: HistoryBuffer, wiring: AgentWiring): Promise<void> =>
  history.checkpoint((current, change) =>
    hookCall("onCheckpoint", () => wiring.hooks.onCheckpoint?.(current, change))
  )

const stepFinished = (run: Run): Promise<void> =>
  run.history.checkpoint((messages, change) =>
    hookCall("onStepFinish", () =>
      run.wiring.hooks.onStepFinish?.(run.state.step, run.state.lastResponse, messages, change)
    )
  )

const isOwnerMessage = (run: Run, message: ChatMessage): boolean =>
  (run.wiring.hooks.isOwnerMessage ?? isHumanMessage)(message)

const drainPending = async (run: Run): Promise<number> => {
  const pending = await hookCall(
    "getPendingMessages",
    () => run.wiring.hooks.getPendingMessages?.() ?? []
  )
  if (pending.length === 0) return 0
  const valid = decodeMessages(pending)
  if (valid.some(isConversationalInput))
    [run.state.inputAdmission.pending, run.state.finalTextChecked] = [true, false]
  run.history.append(...valid)
  if (valid.some((message) => isOwnerMessage(run, message)))
    await run.emit({ _tag: "InputTaken", depth: 0, parent_id: null })
  return valid.length
}

const finalize = async (
  run: Run,
  text: string,
  reason: StopReason,
  steps: number,
  pausedTools: ReadonlyArray<PendingToolRequest> = []
): Promise<void> => {
  run.toolsController.abort()
  const { wiring, state, messages } = run
  const fallback = wiring.config.policy.fallbackResultText
  const finalText =
    reason !== StopReason.END_TURN &&
    reason !== StopReason.PAUSED &&
    text.trim().length === 0 &&
    fallback !== undefined
      ? invoke("policy.fallbackResultText", () => fallback(messages, reason) || text)
      : text
  const nowMs = invoke("clock", wiring.clock)
  state.resultText = finalText
  await run.emit({
    text: finalText,
    ...(state.structuredObject === null ? {} : { object: state.structuredObject.value }),
    stop_reason: reason,
    steps,
    usage: state.usage,
    last_input_tokens:
      state.lastResponse === null ? null : usageInputTokens(state.lastResponse.usage),
    duration_ms: Math.max(0, Math.trunc(nowMs - state.startedAtMs)),
    tool_time_ms: state.toolTimeMs,
    paused_tools: [...pausedTools],
    messages: messages.map((message) => structuredClone(message))
  })
}

const finalizePaused = async (
  run: Run,
  steps: number,
  paused: ReadonlyArray<ToolPaused>
): Promise<void> => {
  const { running, paused: backgroundPaused } = await run.background.pause()
  const hold = run.wiring.hooks.holdBackgroundCalls
  if (running.length > 0 && hold !== undefined) {
    try {
      await hookCall("holdBackgroundCalls", () => hold(running))
    } catch (error) {
      for (const call of running) call.stop()
      throw error
    }
  }
  run.detachBackground()
  await finalize(
    run,
    "",
    StopReason.PAUSED,
    steps,
    [...paused, ...backgroundPaused].map((e) => ({
      tool_call_id: e.tool_id,
      name: e.name,
      args: { ...e.args },
      reason: e.reason,
      detail: e.detail
    }))
  )
}

const makeRun = (
  wiring: AgentWiring,
  sourceMessages: ReadonlyArray<ChatMessage>,
  emit: Emit,
  signal: AbortSignal,
  output: AgentOutputOptions | undefined,
  tryEmit: ((event: AgentEvent) => boolean) | undefined
): Run => {
  const history = makeHistoryBuffer(decodeMessages(sourceMessages))
  const state: RunState = {
    inputAdmission: { pending: false },
    startedAtMs: invoke("clock", wiring.clock),
    step: 0,
    toolCalls: 0,
    resultText: "",
    noProgressSteps: 0,
    outputLimitContinuations: 0,
    usage: zeroUsage(),
    toolTimeMs: 0,
    lastResponse: null,
    modelTurnCount: 0,
    streamedTools: { ids: new Set(), output: { completions: [], paused: [] } },
    structuredObject: null,
    outputCorrectionUsed: false,
    finalTextChecked: false,
    deferredNames: undefined
  }
  const responseFormat: ResponseFormat | null =
    output === undefined
      ? null
      : {
          name: output.name ?? "output",
          schema: invoke("output.toJsonSchema", () =>
            applyJsonSchemaConverter(output.toJsonSchema, output.schema)
          )
        }
  const toolsController = new AbortController()
  const backgroundController = new AbortController()
  const stopBackground = () => backgroundController.abort()
  if (signal.aborted) stopBackground()
  signal.addEventListener("abort", stopBackground, { once: true })
  toolsController.signal.addEventListener("abort", stopBackground, { once: true })
  const background = new BackgroundTools({
    history,
    signal,
    clock: () => invoke("clock", wiring.clock),
    graceMs: wiring.config.backgroundGraceMs,
    checkpoint: () => checkpointHistory(history, wiring),
    stop: stopBackground,
    execute: async ({ call, messages: isolated, appendMessages, metas, recovered }) => {
      const backgroundAdmission = state.inputAdmission
      const result = await recovered
      return runTools(run, result === undefined ? [call] : [], [call.toolCall], metas, {
        messages: isolated,
        appendMessages,
        backgroundAdmission,
        ...(result === undefined ? {} : { recoveredResults: new Map([[call.toolCall.id, result]]) })
      })
    }
  })
  const run: Run = {
    wiring,
    get messages() {
      return history.messages
    },
    history,
    state,
    signal,
    emit,
    ...(tryEmit === undefined ? {} : { tryEmit }),
    ...(output === undefined ? {} : { output }),
    responseFormat,
    semaphore: makeSemaphore(wiring.config.maxToolConcurrency),
    groups: new Map(),
    stateChanges: makeSemaphore(1),
    toolsController,
    toolSignal: AbortSignal.any([signal, toolsController.signal]),
    backgroundSignal: backgroundController.signal,
    detachBackground: () => {
      signal.removeEventListener("abort", stopBackground)
      toolsController.signal.removeEventListener("abort", stopBackground)
    },
    background
  }
  return run
}

const prepare = async (run: Run, contextOverflow = false): Promise<StepView> => {
  const { wiring, state } = run
  const { config } = wiring
  const entries = await wiring.toolset.entries()
  const loaded = new Set([
    ...(await wiring.toolset.loadedNames()),
    ...loadedToolNames(run.messages)
  ])
  const { visible, deferred } = partitionToolEntries(entries)
  const capabilities = await resolveModelCapabilities({
    provider: wiring.provider,
    model: config.model
  })
  const searches = capabilities.toolSearch === TOOL_SEARCH_MODE.client
  const activeDeferred = searches
    ? deferred.filter((t) => t.hosted !== true || capabilities.hostedTools.includes(t.name))
    : []
  state.deferredNames = searches
    ? syncDeferredToolHistory({
        history: run.history,
        previousNames: state.deferredNames,
        activeDeferred,
        loaded,
        preloadTools: wiring.preloadTools
      })
    : new Set(deferred.map((tool) => tool.name))
  const { toolChoice, overflowAnswered } = await applyCanonicalHistorySteps({
    steps: config.prepareCanonicalHistory,
    step: state.step,
    history: run.history,
    model: config.model,
    toolChoice: config.toolChoice,
    ...(config.reasoningEffort === undefined ? {} : { reasoningEffort: config.reasoningEffort }),
    ...(config.serviceTier === undefined ? {} : { serviceTier: config.serviceTier }),
    previousResponse: state.lastResponse,
    contextOverflow,
    loaded,
    activeDeferred
  })
  const projected = await applyModelRequestProjections(
    {
      step: state.step,
      messages: run.messages,
      model: config.model,
      ...(config.maxOutputTokens === undefined ? {} : { maxOutputTokens: config.maxOutputTokens }),
      tools: visible,
      deferredTools: deferred,
      toolChoice,
      ...(config.reasoningEffort === undefined ? {} : { reasoningEffort: config.reasoningEffort }),
      ...(config.serviceTier === undefined ? {} : { serviceTier: config.serviceTier }),
      ...(config.cacheScope === undefined ? {} : { cacheScope: config.cacheScope }),
      ...(config.cacheTtl === undefined ? {} : { cacheTtl: config.cacheTtl }),
      ...(run.responseFormat === null ? {} : { responseFormat: run.responseFormat }),
      previousResponse: state.lastResponse
    },
    config.projectModelRequest
  )
  const prepared = await prepareProviderRequest({
    provider: wiring.provider,
    request: projected,
    entries,
    foregroundBudgetMs: config.foregroundBudgetMs
  })
  const metas = new Map(entries.map((entry) => [entry.meta.name, entry.meta]))
  const asyncMode =
    (await resolveModelCapabilities({ provider: wiring.provider, model: prepared.model }))
      .asyncTools ?? DELIVERY_MODE.message
  const { step: _, previousResponse: __, ...requestFields } = prepared
  return {
    ...requestFields,
    overflowAnswered: contextOverflow && overflowAnswered,
    ...(prepared.deferredTools.length === 0 &&
    !(searches && hasToolSearchHistory(prepared.messages))
      ? {}
      : {
          toolSearch: makeToolSearch({
            catalog: prepared.deferredTools.map((declaration) => ({
              declaration,
              meta: metas.get(declaration.name) ?? { name: declaration.name }
            })),
            loaded,
            visibleNames: new Set(prepared.tools.map((tool) => tool.name))
          })
        }),
    asyncMode,
    metas
  }
}

const callModel = async (run: Run, view: StepView): Promise<ModelTurnOutput> => {
  const { wiring, state } = run
  const steeringInput: ChatMessage[] = []
  const historyGate = makeSemaphore(1)
  const withHistory = async <T>(op: () => Promise<T>): Promise<T> => {
    const release = await historyGate.acquire()
    try {
      return await op()
    } finally {
      release()
    }
  }
  const { overflowAnswered: _, metas: __, asyncMode: ___, ...viewFields } = view
  const request: ModelProviderRequest = {
    ...viewFields,
    messages: [...view.messages],
    renderInteraction,
    signal: run.signal,
    steering: {
      take: () =>
        withHistory(async () => {
          const pending = decodeMessages(
            await hookCall("getPendingMessages", () => wiring.hooks.getPendingMessages?.() ?? [])
          )
          if (pending.some(isConversationalInput)) {
            state.inputAdmission.pending = true
            state.inputAdmission = { pending: false }
            state.finalTextChecked = false
          }
          steeringInput.push(...pending)
          run.history.append(...pending)
          if (pending.length > 0) await checkpointHistory(run.history, wiring)
          return pending.filter((m): m is UserMessage => m.role === ROLE.user)
        })
    }
  }
  const minter = wiring.config.mintMessageId
  const turnIndex = state.modelTurnCount++
  const streaming = new StreamingTools({
    run,
    view,
    reserveToolCall: () => reserveToolCalls(run, 1),
    execute: (call, isolated, appendMessages) =>
      runTools(run, [call], [call.toolCall], view.metas, {
        messages: isolated,
        appendMessages,
        foreground: true
      })
  })
  let turn: ModelTurnOutput
  try {
    turn = await runModelTurn({
      commitOutput: withHistory,
      onToolCallReady: (call, checkpoint) => streaming.start(call, checkpoint),
      checkpoint: () => checkpointHistory(run.history, wiring),
      provider: wiring.provider,
      request,
      history: run.history,
      metas: view.metas,
      emit: (event) => run.emit(event),
      ...(wiring.toolset.displayTitle === undefined
        ? {}
        : { displayTitle: wiring.toolset.displayTitle }),
      ...(wiring.persistHost === undefined ? {} : { persistHost: wiring.persistHost }),
      ...(minter === undefined
        ? {}
        : { mintMessageId: (kind, position) => minter(kind, { turn: turnIndex, ...position }) }),
      ...(wiring.config.privateAssistantText === true ? { privateAssistantText: true } : {})
    })
  } catch (cause) {
    if (isAbortError(cause) || run.signal.aborted) await streaming.settle().catch(() => undefined)
    throw cause
  }
  state.lastResponse = turn.response
  state.usage = addUsage(state.usage, turn.response.usage)
  await run.history.checkpoint((current, change) =>
    hookCall("onResponse", () => wiring.hooks.onResponse?.(turn.response, current, change))
  )
  state.streamedTools = await streaming.settle()
  return steeringInput.length === 0
    ? turn
    : { ...turn, response: { ...turn.response, continuation: true } }
}

const runTools = async (
  run: Run,
  calls: ReadonlyArray<PendingToolCall>,
  rawCalls: ReadonlyArray<ToolCall>,
  metas: ReadonlyMap<string, ToolMeta>,
  options: {
    readonly messages?: ReadonlyArray<ChatMessage>
    readonly appendMessages?: (...messages: ReadonlyArray<ChatMessage>) => void
    readonly recoveredResults?: ReadonlyMap<string, Required<ToolResult>>
    readonly rejection?: ToolResult
    readonly foreground?: boolean
    readonly backgroundAdmission?: RunState["inputAdmission"]
  } = {}
): Promise<DispatchOutput> => {
  const { wiring, toolSignal } = run
  const admission = options.backgroundAdmission ?? run.state.inputAdmission
  const output = await dispatchToolCalls({
    messages: options.messages ?? run.messages,
    appendMessages: options.appendMessages ?? run.history.append,
    calls,
    rawCalls,
    metas,
    toolset: wiring.toolset,
    middleware: wiring.config.toolCallMiddlewares,
    beforeExecute: async () => {
      if (
        !admission.pending &&
        (await hookCall("hasPendingInput", () => wiring.hooks.hasPendingInput?.() ?? false))
      )
        admission.pending = true
      return admission.pending
        ? {
            content:
              "This call was not started because new input is waiting. Read that input before deciding the next action.",
            preview: "Not started: new input",
            is_error: true,
            retryable: true
          }
        : undefined
    },
    semaphore: run.semaphore,
    groups: run.groups,
    stateChanges: run.stateChanges,
    clock: wiring.clock,
    ...(options.backgroundAdmission !== undefined
      ? { signal: run.backgroundSignal, start: run.background.start }
      : { signal: toolSignal }),
    emit: (event) => (toolSignal.aborted ? Promise.resolve() : run.emit(event)),
    ...(run.tryEmit === undefined ? {} : { tryEmit: run.tryEmit }),
    ...(options.recoveredResults === undefined
      ? {}
      : { recoveredResults: options.recoveredResults }),
    ...(options.rejection === undefined ? {} : { rejection: options.rejection }),
    ...(options.foreground === true
      ? {
          background: {
            afterMs: wiring.config.foregroundBudgetMs,
            signal: run.backgroundSignal,
            adopt: (backgrounded: BackgroundedCall): void => {
              run.background.adopt(backgrounded)
              void backgrounded.settled.then(
                (settled) => {
                  for (const c of settled.output.completions) run.state.toolTimeMs += c.duration_ms
                },
                () => undefined
              )
            }
          }
        }
      : {})
  })
  for (const completion of output.completions) run.state.toolTimeMs += completion.duration_ms
  return output
}

const launchPendingBackground = async (run: Run): Promise<void> => {
  const { wiring } = run
  const pending = pendingBackgroundCalls(run.messages, {
    displayTitle: wiring.toolset.displayTitle
  })
  if (pending.length === 0) return
  const entries = await wiring.toolset.entries()
  const claimed = await hookCall(
    "claimBackgroundCalls",
    async () =>
      new Map((await wiring.hooks.claimBackgroundCalls?.(pending.map((c) => c.toolCall.id))) ?? [])
  )
  for (const held of claimed.values()) {
    if (run.backgroundSignal.aborted) held.stop()
    else run.backgroundSignal.addEventListener("abort", held.stop, { once: true })
    claimToolExecution(run, held)
  }
  const unclaimed = pending.filter((c) => !claimed.has(c.toolCall.id))
  const recovered = await hookCall(
    "recoverToolCalls",
    async () =>
      new Map(
        [
          ...((unclaimed.length === 0
            ? undefined
            : await wiring.hooks.recoverToolCalls?.(unclaimed)) ?? [])
        ].map(([id, value]) => [id, normalizeToolResult(value)])
      )
  )
  await run.background.launch({
    calls: pending,
    metas: new Map(entries.map((entry) => [entry.meta.name, entry.meta])),
    recovered,
    claimed
  })
}

const resumeIncomplete = async (run: Run): Promise<boolean> => {
  const { wiring, state, messages } = run
  const incomplete = incompleteToolStep(messages, wiring.toolset.displayTitle)
  if (incomplete === null) return false
  const entries = await wiring.toolset.entries()
  const metas = new Map(entries.map((entry) => [entry.meta.name, entry.meta]))
  if (wiring.toolset.metadata !== undefined) {
    for (const name of new Set(
      incomplete.pendingCalls.map((c) => c.name).filter((n) => !metas.has(n))
    )) {
      const meta = await wiring.toolset.metadata(name)
      if (meta?.name === name) metas.set(name, meta)
    }
  }
  await loadDeferredCalls({
    calls: incomplete.pendingCalls,
    deferredNames: new Set(
      incomplete.pendingCalls.filter((c) => metas.get(c.name)?.deferred === true).map((c) => c.name)
    ),
    load: (names) =>
      wiring.toolset.seedLoadedNames === undefined
        ? wiring.toolset.load(names)
        : wiring.toolset.seedLoadedNames(names)
  })
  const recovered = await hookCall("recoverToolCalls", async () => {
    const raw = new Map((await wiring.hooks.recoverToolCalls?.(incomplete.pendingCalls)) ?? [])
    const callsById = new Map(incomplete.pendingCalls.map((c) => [c.toolCall.id, c] as const))
    return new Map(
      [...raw].map(([id, value]) => {
        const call = callsById.get(id)
        return [
          id,
          call === undefined
            ? normalizeToolResult(value)
            : decorateToolResult(
                {
                  name: call.name,
                  args: structuredClone(call.args),
                  toolCallId: id,
                  signal: run.signal,
                  messages
                },
                value,
                wiring.toolset
              )
        ]
      })
    )
  })
  const callsToExecute = incomplete.pendingCalls.filter((c) => !recovered.has(c.toolCall.id))
  const missingIds = new Set(incomplete.pendingCalls.map((c) => c.toolCall.id))
  const missingRaw = incomplete.rawToolCalls.filter((c) => missingIds.has(c.id))
  const ending = turnEndingContext(run.output, incomplete.text, wiring.config.privateAssistantText)
  const rejection = turnEndingToolRejection(incomplete.pendingCalls, metas, ending)
  if (rejection === null && !reserveToolCalls(run, callsToExecute.length)) {
    const denial = budgetDenialResult(StopReason.MAX_TOOL_CALLS)
    const settled = new Map(recovered)
    for (const call of callsToExecute) settled.set(call.toolCall.id, denial)
    await runTools(run, [], missingRaw, metas, { recoveredResults: settled })
    state.step = 1
    await stepFinished(run)
    await finalize(run, state.resultText, StopReason.MAX_TOOL_CALLS, 1)
    return true
  }
  const executed = await runTools(run, callsToExecute, missingRaw, metas, {
    recoveredResults: recovered,
    ...(rejection === null ? { foreground: true } : { rejection })
  })
  state.step = 1
  if (executed.paused.length > 0) {
    await finalizePaused(run, 1, executed.paused)
    return true
  }
  if (rejection === null) {
    const terminal =
      recoveredTerminalText(incomplete.pendingCalls, recovered, metas) ??
      terminalCompletionText(executed.completions, metas)
    if (terminal !== undefined) {
      await stepFinished(run)
      await finalize(run, terminal, StopReason.END_TURN, 1)
      return true
    }
  }
  await stepFinished(run)
  return false
}

const settleTextTurn = async (
  run: Run,
  view: StepView,
  turn: ModelTurnOutput,
  turnStart: number
): Promise<boolean> => {
  const { wiring, state } = run
  const {
    finalText,
    response: { message }
  } = turn
  const providerCalls = message.provider_tool_calls ?? []
  const providerLoaded = await loadDeferredCalls({
    calls: [],
    deferredNames: new Set(view.deferredTools.map((t) => t.name)),
    providerCalls,
    load: (names) => wiring.toolset.load(names)
  })
  if (
    providerLoaded.size > 0 ||
    (providerCalls.length > 0 &&
      view.deferredTools.length > 0 &&
      (message.content ?? "").trim().length === 0)
  ) {
    state.step += 1
    await stepFinished(run)
    return false
  }
  if (run.background.pending) {
    const arrival = new AbortController()
    const wake = wiring.hooks
      .waitForPendingMessages?.(arrival.signal)
      .catch(() => new Promise<void>(() => {}))
    let settled: DispatchOutput
    try {
      settled =
        (await drainPending(run)) > 0
          ? { completions: [], paused: [] }
          : await run.background.drain({ wait: true, ...(wake === undefined ? {} : { wake }) })
    } finally {
      arrival.abort()
    }
    if (settled.paused.length > 0) {
      await finalizePaused(run, state.step, settled.paused)
      return true
    }
    if (settled.completions.length > 0)
      state.noProgressSteps = nextNoProgressCount(state.noProgressSteps, settled.completions)
    state.step += 1
    return false
  }
  if ((await drainPending(run)) > 0) return false
  if (!state.finalTextChecked && wiring.hooks.checkFinalText !== undefined) {
    state.finalTextChecked = true
    const correction = await hookCall("checkFinalText", () =>
      wiring.hooks.checkFinalText?.(finalText)
    )
    if (correction !== undefined) {
      const rejected = run.messages
        .slice(turnStart)
        .flatMap((r) =>
          r.role === ROLE.assistant && typeof r.message_id === "string" ? [r.message_id] : []
        )
      const correctionId = messageId("text")
      run.history.append({
        ...harnessNotice("final_text_check", correction, correctionId),
        rejected_message_ids: rejected
      })
      await run.emit({
        _tag: "FinalTextSuperseded",
        depth: 0,
        parent_id: null,
        message_ids: rejected,
        correction_message_id: correctionId
      })
      state.step += 1
      await stepFinished(run)
      return false
    }
  }
  if (run.output !== undefined) {
    const validated = await validateOutputText(run.output.schema, finalText)
    if ("issues" in validated) {
      if (!state.outputCorrectionUsed) {
        state.outputCorrectionUsed = true
        run.history.append(harnessNotice("output_schema", correctionContent(validated.issues)))
        state.step += 1
        await stepFinished(run)
        return false
      }
      throw new StructuredOutputError(
        `structured output failed validation after one correction retry: ${formatIssues(validated.issues) || "the value does not match the schema"}`,
        validated.issues
      )
    }
    state.structuredObject = { value: validated.value }
  }
  await finalize(run, finalText, StopReason.END_TURN, state.step)
  return true
}

const runToolTurn = async (
  run: Run,
  view: StepView,
  message: ProviderMessage
): Promise<boolean> => {
  const { wiring, state } = run
  const rawCalls = message.tool_calls ?? []
  const { calls, deferredNames } = admitToolCalls({
    rawCalls,
    view,
    displayTitle: wiring.toolset.displayTitle
  })
  await loadDeferredCalls({
    calls,
    deferredNames,
    providerCalls: message.provider_tool_calls ?? [],
    load: (names) => wiring.toolset.load(names)
  })
  const ending = turnEndingContext(run.output, message.content, wiring.config.privateAssistantText)
  const refusal = turnEndingBatchRefusal(calls, rawCalls, view.metas, ending)
  if (refusal !== null) {
    await runTools(run, refusal.refused, refusal.refusedRaw, view.metas, {
      rejection: refusal.rejection
    })
  }
  const others = calls.filter(
    (c) => !(refusal?.refused ?? []).includes(c) && !state.streamedTools.ids.has(c.toolCall.id)
  )
  const othersRaw = rawCalls.filter(
    (c) => !state.streamedTools.ids.has(c.id) && !(refusal?.refusedRaw ?? []).includes(c)
  )
  if (refusal !== null && others.length === 0 && state.streamedTools.ids.size === 0) {
    state.noProgressSteps += 1
    state.step += 1
    if (noProgressLimitReached(run)) {
      await finalize(run, state.resultText, StopReason.NO_PROGRESS, state.step)
      return true
    }
    await stepFinished(run)
    return false
  }
  if (!reserveToolCalls(run, others.length)) {
    appendBudgetDenials(run.history, othersRaw, StopReason.MAX_TOOL_CALLS)
    await finalize(run, state.resultText, StopReason.MAX_TOOL_CALLS, state.step)
    return true
  }
  const backgroundCalls = others.filter((c) =>
    isBackgroundCall(c, view.metas.get(c.name), view.asyncMode)
  )
  await run.background.launch({ calls: backgroundCalls, metas: view.metas })
  const bgIds = new Set(backgroundCalls.map((c) => c.toolCall.id))
  const rem = await runTools(
    run,
    others.filter((c) => !bgIds.has(c.toolCall.id)),
    othersRaw.filter((c) => !bgIds.has(c.id)),
    view.metas,
    { foreground: true }
  )
  const completions = [...state.streamedTools.output.completions, ...rem.completions]
  const paused = [...state.streamedTools.output.paused, ...rem.paused]
  if (paused.length > 0) {
    state.step += 1
    await finalizePaused(run, state.step, paused)
    return true
  }
  const terminal = terminalCompletionText(completions, view.metas)
  if (terminal !== undefined) {
    state.step += 1
    await stepFinished(run)
    await finalize(run, terminal, StopReason.END_TURN, state.step)
    return true
  }
  if (completions.length > 0)
    state.noProgressSteps = nextNoProgressCount(state.noProgressSteps, completions)
  if (noProgressLimitReached(run)) {
    state.step += 1
    await finalize(run, state.resultText, StopReason.NO_PROGRESS, state.step)
    return true
  }
  if (toolCallLimitReached(run)) {
    await finalize(run, state.resultText, StopReason.MAX_TOOL_CALLS, state.step)
    return true
  }
  state.step += 1
  await stepFinished(run)
  return false
}

const step = async (run: Run): Promise<boolean> => {
  const { wiring, state } = run
  const settled = await run.background.drain({ grace: true })
  if (settled.completions.length > 0)
    state.noProgressSteps = nextNoProgressCount(state.noProgressSteps, settled.completions)
  if (noProgressLimitReached(run)) {
    await finalize(run, state.resultText, StopReason.NO_PROGRESS, state.step)
    return true
  }
  if (settled.paused.length > 0) {
    await finalizePaused(run, state.step, settled.paused)
    return true
  }
  const drained = await drainPending(run)
  if (state.inputAdmission.pending) state.inputAdmission = { pending: false }
  const newest = run.messages.at(-1)
  if (
    drained === 0 &&
    state.modelTurnCount === 0 &&
    newest !== undefined &&
    isOwnerMessage(run, newest)
  )
    await run.emit({ _tag: "InputTaken", depth: 0, parent_id: null })
  if (wiring.config.maxIterations !== undefined && state.step >= wiring.config.maxIterations) {
    await finalize(run, state.resultText, StopReason.MAX_ITERATIONS, state.step)
    return true
  }
  if (toolCallLimitReached(run)) {
    await finalize(run, state.resultText, StopReason.MAX_TOOL_CALLS, state.step)
    return true
  }
  let view = await prepare(run)
  let turnStart = run.messages.length
  let turn: ModelTurnOutput
  try {
    turn = await callModel(run, view)
  } catch (cause) {
    if (
      providerErrorCode(cause) !== PROVIDER_ERROR_CODE.contextLengthExceeded ||
      run.signal.aborted ||
      run.messages.slice(turnStart).some((m) => m.role === ROLE.assistant)
    )
      throw cause
    view = await prepare(run, true)
    if (!view.overflowAnswered) throw cause
    state.modelTurnCount -= 1
    turnStart = run.messages.length
    turn = await callModel(run, view)
  }
  const { response } = turn
  const rawCalls = response.message.tool_calls ?? []
  const undispatched = rawCalls.filter((c) => !state.streamedTools.ids.has(c.id))
  if (state.streamedTools.output.paused.length > 0) {
    await finalizePaused(run, state.step + 1, state.streamedTools.output.paused)
    return true
  }
  const hitLimit = toolCallLimitReached(run)
  if (hitLimit || response.finish_reason === FinishReason.LENGTH)
    await emitUndispatchedReset(run.emit, wiring.config.privateAssistantText, undispatched)
  if (hitLimit) {
    if (rawCalls.length > 0)
      appendBudgetDenials(run.history, undispatched, StopReason.MAX_TOOL_CALLS)
    await finalize(run, state.resultText, StopReason.MAX_TOOL_CALLS, state.step)
    return true
  }
  if (response.finish_reason === FinishReason.LENGTH) {
    if (run.output === undefined && state.outputLimitContinuations < maxOutputLimitContinuations) {
      state.outputLimitContinuations += 1
      appendOutputLimitContinuation(run.history, undispatched)
      state.step += 1
      await stepFinished(run)
      return false
    }
    if (rawCalls.length > 0)
      appendBudgetDenials(run.history, undispatched, StopReason.MAX_OUTPUT_LENGTH)
    await finalize(run, turn.finalText, StopReason.MAX_OUTPUT_LENGTH, state.step)
    return true
  }
  state.outputLimitContinuations = 0
  if (rawCalls.length === 0 && response.continuation === true && !run.background.pending) {
    state.step += 1
    return false
  }
  return rawCalls.length === 0
    ? settleTextTurn(run, view, turn, turnStart)
    : runToolTurn(run, view, response.message)
}

export const runLoop = async (
  wiring: AgentWiring,
  sourceMessages: ReadonlyArray<ChatMessage>,
  emit: Emit,
  signal: AbortSignal,
  output?: AgentOutputOptions,
  tryEmit?: (event: AgentEvent) => boolean
): Promise<void> => {
  const run = makeRun(wiring, sourceMessages, emit, signal, output, tryEmit)
  let failed = false
  try {
    await launchPendingBackground(run)
    if (await resumeIncomplete(run)) return
    while (!(await step(run))) {}
  } catch (cause) {
    failed = true
    if (isAbortError(cause) || signal.aborted) appendCancelledResults(run.history)
    else await hookCall("onError", () => wiring.hooks.onError?.(cause))
    throw cause
  } finally {
    run.toolsController.abort()
    try {
      await hookCall("onFinish", () =>
        wiring.hooks.onFinish?.(run.state.resultText, run.state.step, run.messages)
      )
    } catch (finishCause) {
      if (!failed) throw finishCause
    }
  }
}
