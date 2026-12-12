import { checkAnswerBlock, type BlockIssue, type CheckOptions } from "@arden-hq/answer-ui/check"
import { ANSWER_UI_FENCE } from "@arden-hq/answer-ui/fence"
import {
  CACHE_TTL,
  CANONICAL_HISTORY_RESULT,
  MODEL_STREAM_ITEM_TAG,
  STRUCTURED_OUTPUT_SUPPORT,
  StopReason,
  ToolChoice,
  makeAgent,
  pendingBackgroundCalls,
  resolveModelCapabilities,
  usageInputTokens,
  type AgentStreamEvent,
  type CanonicalHistoryContext,
  type CanonicalHistoryStep,
  type CanonicalHistoryStepResult,
  type ChatMessage,
  type MessageIdMinter,
  type ModelProvider,
  type ModelRequestProjection,
  type ToolCallRequest,
  type ToolMeta,
  type ToolResult,
  type Toolset
} from "@arden-hq/loop"
import { CHAT_SENT_FROM, answerBlockBodies, answerBlockFences } from "@arden-hq/protocol/chat"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { ladderDelayMs } from "@arden-hq/std/retry"
import { randomUUID } from "node:crypto"
import { Option, Schema } from "effect"
import type { LocalInstructionManifestEntry } from "../context/local-instructions.js"
import {
  isRuntimeContextSource,
  presentedRuntimeState,
  producingTaskDirection,
  runtimeUpdate,
  type RuntimeContext
} from "../context/runtime-update.js"
import { TODO_REMINDER_SOURCE, todoReminderDue } from "../context/todo-reminder.js"
import { persistToolCallHost } from "../execution/tool-call-presentation.js"
import { ToolEffectSchema } from "../execution/tool-effect.js"
import { chatStepOutputLimit, outputLimitDelivery } from "../models/side-call.js"
import { DIRECTION_REVIEW_HOST } from "../persistence/tools/mutation-receipt.js"
import { mintedMessageId, mintedTurnRoot } from "../persistence/transcript/minted-ids.js"
import { isWrittenByPerson } from "../persistence/transcript/model.js"
import { currentIso, currentMillis } from "../runtime/clock.js"
import { SKILL_CREATE_TOOL_NAME, SKILL_UPDATE_TOOL_NAME } from "../skills/guard.js"
import {
  DEVELOPER_CONTEXT_SOURCE,
  OWNER_INSTRUCTIONS_SOURCE,
  developerContextBody,
  developerContextUpdate,
  makeLocalInstructionRuntime,
  makeLocalTimeStep,
  makeTokenBudgetStep,
  ownerInstructionsDue,
  renderOwnerInstructions,
  repairOrphanToolOutputs
} from "./local-instruction-runtime.js"
import { answerFixInHistory } from "./loop-events.js"
import {
  LOOP_COMPACTION_RESULT,
  type CompletedModelRequest,
  type LoopChatRunnerOptions
} from "./loop-runner-options.js"
import { makeModelRequestMeter, responseUsage } from "./model-request-meter.js"
import { isInteractiveTurnTrigger } from "./run-driver-support.js"
import { withStructuredReplies } from "./structured-reply.js"
import type {
  ChatRunner,
  ChatRunnerContextReport,
  ChatRunnerInput,
  ChatRunnerMessage,
  ChatRunnerToolRequest
} from "./runner-contract.js"

const hoistInitialStaticContext = (
  messages: ReadonlyArray<ChatMessage>
): ReadonlyArray<ChatMessage> => {
  const firstNonSystem = messages.findIndex((message) => message.role !== ROLE.system)
  if (firstNonSystem < 0) return messages
  const first = messages[firstNonSystem]
  if (first === undefined || first.role !== ROLE.user) return messages
  let blockEnd = firstNonSystem + 1
  while (blockEnd < messages.length && messages[blockEnd]?.role === ROLE.developer) {
    blockEnd += 1
  }
  if (blockEnd === firstNonSystem + 1) return messages
  const hoisted: Array<ChatMessage> = []
  const keptAfterUser: Array<ChatMessage> = []
  const seenSources = new Set<string>()
  for (let index = firstNonSystem + 1; index < blockEnd; index += 1) {
    const message = messages[index]
    if (message === undefined) continue
    const source =
      typeof message.arden_context_source === "string" ? message.arden_context_source : undefined
    const isStaticInstructions =
      source === DEVELOPER_CONTEXT_SOURCE.globalInstructions ||
      source === DEVELOPER_CONTEXT_SOURCE.localInstructions
    const isStaticRuntime =
      isRuntimeContextSource(source) && message.arden_context_update === "full"
    if (
      source !== undefined &&
      (isStaticInstructions || isStaticRuntime) &&
      !seenSources.has(source)
    ) {
      seenSources.add(source)
      hoisted.push(message)
    } else {
      keptAfterUser.push(message)
    }
  }
  if (hoisted.length === 0) return messages
  return [
    ...messages.slice(0, firstNonSystem),
    ...hoisted,
    first,
    ...keptAfterUser,
    ...messages.slice(blockEnd)
  ]
}

const labelToolResults = (messages: ReadonlyArray<ChatMessage>): ReadonlyArray<ChatMessage> =>
  messages.map((message) => {
    if (message.role !== ROLE.tool) return message
    const first = message.content.trimStart()[0]
    return first === "{" || first === "["
      ? { ...message, content: `[call id: ${message.tool_call_id}]\n${message.content}` }
      : message
  })

const seenToolResult = (
  messages: ReadonlyArray<ChatMessage>,
  toolCallId: string
): string | undefined => {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]
    if (
      message !== undefined &&
      message.role === ROLE.tool &&
      message.tool_call_id === toolCallId &&
      message.async_tool_launch === undefined
    )
      return message.content
  }
  return undefined
}

const MAX_LISTED_ISSUES = 12

const issueLine = (block: number | undefined, issue: BlockIssue): string => {
  const where = [
    ...(block === undefined ? [] : [`Block ${block}`]),
    ...(issue.line === undefined ? [] : [`line ${issue.line}`])
  ].join(", ")
  return where.length === 0
    ? issue.message
    : `${where.charAt(0).toUpperCase()}${where.slice(1)}: ${issue.message}`
}

const answerBlockCorrection = (
  text: string,
  toolResult?: CheckOptions["toolResult"]
): string | undefined => {
  const blocks = answerBlockBodies(text)
  const fences = answerBlockFences(text)
  const problems = [
    ...fences.flatMap((fence, index) =>
      fence.nested
        ? [
            `${fences.length > 1 ? `Block ${index + 1}` : "The block"} is inside a list item or a quote. Write it at the top level of the answer, between paragraphs, and put the list or quote text beside it.`
          ]
        : []
    ),
    ...blocks.flatMap((body, index) =>
      checkAnswerBlock(body, toolResult === undefined ? {} : { toolResult }).map((issue) =>
        issueLine(blocks.length > 1 ? index + 1 : undefined, issue)
      )
    )
  ]
  if (problems.length === 0) return undefined
  const listed = problems.slice(0, MAX_LISTED_ISSUES)
  const more = problems.length - listed.length
  return [
    `Your answer has \`${ANSWER_UI_FENCE}\` ${blocks.length > 1 ? "blocks" : "a block"} that will not draw as written; the broken parts are dropped:`,
    ...listed.map((problem) => `- ${problem}`),
    ...(more > 0 ? [`- …and ${more} more.`] : []),
    "Write your whole final answer again with these fixed. Keep everything else as it was, and do not mention the fix."
  ].join("\n")
}

const observeModelRequests =
  (
    sessionId: string,
    onComplete: ((input: CompletedModelRequest) => void) | undefined
  ): ((stream: ModelProvider["stream"]) => ModelProvider["stream"]) =>
  (stream: ModelProvider["stream"]): ModelProvider["stream"] =>
    async function* (request) {
      const startedAt = currentMillis()
      const snapshot = { ...request, messages: [...request.messages] }
      for await (const item of await stream(request)) {
        if (item._tag === MODEL_STREAM_ITEM_TAG.completed) {
          onComplete?.({
            sessionId,
            request: snapshot,
            response: item,
            startedAt
          })
        }
        yield item
      }
    }

const toLoopMessages = (messages: ReadonlyArray<ChatRunnerMessage>): ReadonlyArray<ChatMessage> =>
  messages.map((message) => ({ ...message }))

type BoundSystemPrompt = string | (() => string | PromiseLike<string>)

const initialMessages = async (
  input: ChatRunnerInput,
  systemPrompt: BoundSystemPrompt | undefined
): Promise<ReadonlyArray<ChatMessage>> => {
  const messages = toLoopMessages(input.messages)
  if (messages[0]?.role === ROLE.system) return messages
  const resolved = typeof systemPrompt === "function" ? await systemPrompt() : systemPrompt
  return resolved === undefined ? messages : [{ role: ROLE.system, content: resolved }, ...messages]
}

const tokenCount = (value: number | undefined): number =>
  value !== undefined && Number.isFinite(value) && value >= 0 ? value : 0

const previousInputTokens = (context: CanonicalHistoryContext): number | null => {
  const usage = context.previousResponse?.usage
  if (usage === undefined) return null
  if (usage.initial_input_tokens !== undefined) {
    return tokenCount(usage.initial_input_tokens) + tokenCount(usage.completion_tokens)
  }
  return tokenCount(usageInputTokens(usage))
}

const withStableSystemPrefix = (
  current: ReadonlyArray<ChatMessage>,
  replacement: ReadonlyArray<ChatMessage>
): ReadonlyArray<ChatMessage> => {
  const firstNonSystem = current.findIndex((message) => message.role !== ROLE.system)
  const prefix = firstNonSystem < 0 ? current : current.slice(0, firstNonSystem)
  return [...prefix, ...replacement.filter((message) => message.role !== ROLE.system)]
}

const PROACTIVE_BACKOFF_STEPS = [1, 2, 4] as const
const MAX_CONSECUTIVE_OVERFLOW_FAILURES = 3

export const makeCompactionStep = (
  compact: NonNullable<LoopChatRunnerOptions["compact"]>,
  input: ChatRunnerInput,
  systemPrompt?: BoundSystemPrompt
): CanonicalHistoryStep => {
  let consecutiveFailures = 0
  let skipProactiveSteps = 0
  let consecutiveOverflowFailures = 0
  return async (context) => {
    const overflow = context.contextOverflow === true
    if (overflow) {
      if (consecutiveOverflowFailures >= MAX_CONSECUTIVE_OVERFLOW_FAILURES) {
        return { kind: CANONICAL_HISTORY_RESULT.unchanged }
      }
    } else if (skipProactiveSteps > 0) {
      skipProactiveSteps -= 1
      return { kind: CANONICAL_HISTORY_RESULT.unchanged }
    }
    const pending = pendingBackgroundCalls(context.messages)
    const result = await compact({
      sessionId: input.sessionId,
      runId: input.runId,
      model: context.model,
      reasoningEffort: context.reasoningEffort ?? input.reasoningEffort,
      messages: toLoopMessages(context.messages),
      inputTokens: previousInputTokens(context),
      overflow,
      pendingCallIds: new Set(pending.map((call) => call.toolCall.id)),
      signal: input.signal
    })
    switch (result.kind) {
      case LOOP_COMPACTION_RESULT.retryableError: {
        consecutiveFailures += 1
        skipProactiveSteps = ladderDelayMs(PROACTIVE_BACKOFF_STEPS, consecutiveFailures)
        if (overflow) consecutiveOverflowFailures += 1
        return { kind: CANONICAL_HISTORY_RESULT.unchanged }
      }
      case LOOP_COMPACTION_RESULT.unchanged:
        return { kind: CANONICAL_HISTORY_RESULT.unchanged }
      case LOOP_COMPACTION_RESULT.replacement: {
        consecutiveFailures = 0
        skipProactiveSteps = 0
        consecutiveOverflowFailures = 0
        const replacement = toLoopMessages(result.messages)
        const compacted =
          typeof systemPrompt === "function"
            ? [
                { role: ROLE.system, content: await systemPrompt() },
                ...replacement.filter((message) => message.role !== ROLE.system)
              ]
            : withStableSystemPrefix(context.messages, replacement)
        return {
          kind: CANONICAL_HISTORY_RESULT.replace,
          messages: compacted,
          ...(overflow ? { overflowAnswered: true as const } : {})
        }
      }
      default: {
        const _exhaustive: never = result
        return _exhaustive
      }
    }
  }
}

const makeMessageIdMinter = (
  assistantMessageId: string,
  messages: ReadonlyArray<ChatRunnerMessage>,
  mintedMessageIds: ReadonlyArray<string>
): MessageIdMinter => {
  const claimed = new Set([
    ...mintedMessageIds,
    ...messages.flatMap((message) =>
      message.role === ROLE.assistant && typeof message.message_id === "string"
        ? [message.message_id]
        : []
    )
  ])
  let offset = 0
  while (claimed.has(mintedTurnRoot(assistantMessageId, offset))) offset += 1
  return (kind, position) =>
    mintedMessageId(mintedTurnRoot(assistantMessageId, position.turn + offset), kind, position)
}

const makeToolHistoryRepairProjection = (
  report: LoopChatRunnerOptions["onOrphanToolOutputs"],
  input: ChatRunnerInput
): ModelRequestProjection => {
  const reported = new Set<string>()
  return (request) => {
    const repair = repairOrphanToolOutputs(request.messages)
    if (repair.orphans.length === 0) return request
    const fresh = repair.orphans.filter((orphan) => !reported.has(orphan.callId))
    for (const orphan of fresh) reported.add(orphan.callId)
    if (fresh.length > 0)
      report?.({ sessionId: input.sessionId, runId: input.runId, orphans: fresh })
    return { ...request, messages: repair.messages }
  }
}

const makeGlobalInstructionsStep = ({
  load,
  input,
  onFailure,
  onSources
}: {
  readonly load: NonNullable<LoopChatRunnerOptions["globalInstructions"]>
  readonly input: ChatRunnerInput
  readonly onFailure: LoopChatRunnerOptions["onGlobalInstructionsFailure"]
  readonly onSources: (sources: ReadonlyArray<LocalInstructionManifestEntry>) => void
}): CanonicalHistoryStep => {
  let lastLoaded = developerContextBody(
    toLoopMessages(input.messages),
    DEVELOPER_CONTEXT_SOURCE.globalInstructions
  )
  let lastLoadedSources: ReadonlyArray<LocalInstructionManifestEntry> | undefined
  let warnedFailure = false
  return async (context) => {
    const snapshot = await load()
    if (snapshot.kind === "failed") {
      if (!warnedFailure) {
        warnedFailure = true
        onFailure?.({ sessionId: input.sessionId, runId: input.runId, error: snapshot.error })
      }
      onSources(lastLoadedSources ?? snapshot.sources)
      if (lastLoaded === undefined) return { kind: CANONICAL_HISTORY_RESULT.unchanged }
      return developerContextUpdate({
        messages: context.messages,
        input,
        source: DEVELOPER_CONTEXT_SOURCE.globalInstructions,
        content: lastLoaded
      })
    }
    warnedFailure = false
    lastLoaded = snapshot.content
    lastLoadedSources = snapshot.sources
    onSources(snapshot.sources)
    return developerContextUpdate({
      messages: context.messages,
      input,
      source: DEVELOPER_CONTEXT_SOURCE.globalInstructions,
      content: snapshot.content
    })
  }
}

const makeStepLimitStep =
  (input: ChatRunnerInput, maxSteps: number): CanonicalHistoryStep =>
  (context) => {
    const remaining = maxSteps - context.step
    const saveThreshold = Math.ceil(maxSteps * 0.05)
    const planThreshold = Math.ceil(maxSteps * 0.25)
    let stage: "far" | "plan" | "save" | "final" = "far"
    let note = ""
    if (remaining <= 1) {
      stage = "final"
      note = `This is the last step of this run's ${maxSteps}-step limit. Tools are off for this step. Write your final reply now: what is done, what is left, where your work is saved.`
    } else if (remaining <= saveThreshold) {
      stage = "save"
      note = `${saveThreshold} or fewer steps remain of this run's ${maxSteps}-step limit. Save your progress now (files, Task notes), then write your report.`
    } else if (remaining <= planThreshold) {
      stage = "plan"
      note = `About ${planThreshold} steps remain of this run's ${maxSteps}-step limit. Continue the task: keep to the main goal, save progress as you go, and plan how to finish. Do not stop because of this note.`
    }
    const update = developerContextUpdate({
      messages: context.messages,
      input,
      source: DEVELOPER_CONTEXT_SOURCE.stepLimit,
      content: note
    })
    return stage === "final" ? { ...update, toolChoice: ToolChoice.NONE } : update
  }

const makeTodoReminderStep =
  (
    load: NonNullable<LoopChatRunnerOptions["todoReminder"]>,
    input: ChatRunnerInput
  ): CanonicalHistoryStep =>
  async (context) => {
    if (!todoReminderDue(context.messages)) return { kind: CANONICAL_HISTORY_RESULT.unchanged }
    const reminder = await load({ sessionId: input.sessionId, signal: input.signal })
    if (reminder === undefined) return { kind: CANONICAL_HISTORY_RESULT.unchanged }
    return {
      kind: CANONICAL_HISTORY_RESULT.append,
      messages: [
        {
          role: ROLE.developer,
          message_id: `${input.runId}:context:${TODO_REMINDER_SOURCE}:${randomUUID()}`,
          created_at: currentIso(),
          turn_id: input.turnId,
          arden_context_source: TODO_REMINDER_SOURCE,
          content: reminder
        }
      ]
    }
  }

const makeOwnerInstructionsStep =
  (
    load: NonNullable<LoopChatRunnerOptions["ownerWords"]>,
    input: ChatRunnerInput
  ): CanonicalHistoryStep =>
  async (context) => {
    if (!ownerInstructionsDue(context.messages)) return { kind: CANONICAL_HISTORY_RESULT.unchanged }
    const owned = await load({
      sessionId: input.sessionId,
      messageIds: context.messages.flatMap((message) =>
        message.role === ROLE.user && typeof message.message_id === "string"
          ? [message.message_id]
          : []
      ),
      signal: input.signal
    })
    const recital = renderOwnerInstructions(context.messages, owned)
    if (recital === undefined) return { kind: CANONICAL_HISTORY_RESULT.unchanged }
    return {
      kind: CANONICAL_HISTORY_RESULT.append,
      messages: [
        {
          role: ROLE.developer,
          message_id: `${input.runId}:context:${OWNER_INSTRUCTIONS_SOURCE}:${randomUUID()}`,
          created_at: currentIso(),
          turn_id: input.turnId,
          arden_context_source: OWNER_INSTRUCTIONS_SOURCE,
          content: recital
        }
      ]
    }
  }

const NO_RUNTIME_CONTEXT: RuntimeContext = { sections: [], endNote: undefined }

const runtimeContextUpdate = (
  messages: ReadonlyArray<ChatMessage>,
  input: ChatRunnerInput,
  context: RuntimeContext
): CanonicalHistoryStepResult => {
  const records = messages.filter(
    (message) =>
      message.role === ROLE.developer && isRuntimeContextSource(message.arden_context_source)
  )
  const update = runtimeUpdate({
    presented: presentedRuntimeState(
      records.map((record) => ({
        update: record.arden_context_update,
        state: record.arden_context_state
      }))
    ),
    current: context,
    endNoteDue: !records.some((record) => record.arden_context_run_id === input.runId)
  })
  if (update === undefined) return { kind: CANONICAL_HISTORY_RESULT.unchanged }
  return {
    kind: CANONICAL_HISTORY_RESULT.append,
    messages: [
      {
        role: ROLE.developer,
        message_id: `${input.runId}:context:runtime:${randomUUID()}`,
        created_at: currentIso(),
        turn_id: input.turnId,
        arden_context_source: "runtime",
        arden_context_run_id: input.runId,
        arden_context_update: update.kind,
        arden_context_state: update.state,
        content: update.text
      }
    ]
  }
}

const makeSystemContextStep = (
  systemContext: NonNullable<LoopChatRunnerOptions["systemContext"]>,
  input: ChatRunnerInput,
  availableTools: ReadonlyArray<ToolMeta>,
  directionReviews: () => number
): CanonicalHistoryStep => {
  let cacheKey: string | null = null
  let cached: RuntimeContext | undefined
  return async (context) => {
    const messages = toLoopMessages(context.messages)
    const userIndex = messages.reduce(
      (last, message, index) =>
        message.role === ROLE.user || message.role === ROLE.interaction ? index : last,
      -1
    )
    const user = userIndex < 0 ? undefined : messages[userIndex]
    const catalogCalls = new Set(
      context.messages.flatMap((message) =>
        message.role === ROLE.assistant
          ? (message.tool_calls ?? [])
              .filter(
                (call) =>
                  call.function.name === SKILL_CREATE_TOOL_NAME ||
                  call.function.name === SKILL_UPDATE_TOOL_NAME
              )
              .map((call) => call.id)
          : []
      )
    )
    const completedCatalogCalls = context.messages.flatMap((message) =>
      message.role === ROLE.tool && catalogCalls.has(message.tool_call_id)
        ? [message.tool_call_id]
        : []
    )
    const key = JSON.stringify([
      userIndex,
      user?.message_id,
      user?.content,
      completedCatalogCalls,
      directionReviews()
    ])
    if (cacheKey !== key) {
      cached = await systemContext({
        availableTools,
        sessionId: input.sessionId,
        runId: input.runId,
        automationId: input.automationId,
        messages,
        signal: input.signal
      })
      cacheKey = key
    }
    return runtimeContextUpdate(context.messages, input, cached ?? NO_RUNTIME_CONTEXT)
  }
}

export const makeLoopChatRunner = (config: LoopChatRunnerOptions): ChatRunner =>
  async function* loopChatRunner(originalInput: ChatRunnerInput): AsyncIterable<AgentStreamEvent> {
    const initialBudget = await originalInput.executionBudget()
    const input = originalInput
    let latestGlobalSources: ReadonlyArray<LocalInstructionManifestEntry> = []
    let latestLocalSources: ReadonlyArray<LocalInstructionManifestEntry> = []
    let recordedManifest: string | undefined
    const localInstructions =
      config.localInstructions === undefined
        ? undefined
        : makeLocalInstructionRuntime({
            load: config.localInstructions,
            onSources: (sources) => {
              latestLocalSources = sources
            },
            input,
            ...(config.localInstructionDirectories === undefined
              ? {}
              : { directories: config.localInstructionDirectories })
          })
    const recordInstructionEvidence = config.recordLocalInstructions
    if (input.model === null) {
      throw new Error("The Loop Chat runner requires a selected ModelHost model")
    }
    const provider =
      config.provider.requestBudget?.forRun(
        input.sessionId === input.treeRootSessionId
          ? { kind: "root" }
          : { kind: "agent", signal: input.signal }
      ) ?? config.provider
    const capabilities = await resolveModelCapabilities({
      provider,
      model: input.model
    })
    const imageInput = capabilities.imageInput
    const window = config.modelContext?.(input.model)
    const maxOutputTokens =
      window === undefined
        ? undefined
        : chatStepOutputLimit({ context: window, delivery: outputLimitDelivery(capabilities) })
    let directionReviews = 0
    const counted = (result: ToolResult): ToolResult => {
      if (result.host?.["not_run"] === DIRECTION_REVIEW_HOST.not_run) directionReviews += 1
      return result
    }
    const sourceToolset =
      typeof config.toolset === "function"
        ? await config.toolset({
            sessionId: input.sessionId,
            runId: input.runId,
            approvalMode: input.approvalMode,
            automationId: input.automationId,
            executeTool: (request, operation, options) =>
              input.tools.execute(request, operation, options).then(counted),
            executeDetachedTool: input.tools.executeDetached,
            spawnAgent: input.tools.spawnAgent,
            cancelAgent: input.tools.cancelAgent,
            sendMessage: input.tools.sendMessage,
            detachedRun: input.tools.detachedRun,
            emitToolProgress: input.tools.emitToolProgress,
            emitToolOutput: input.tools.emitToolOutput,
            declareEffectTarget: input.tools.declareEffectTarget,
            modelUsage: { admit: input.admitModelRequest, record: input.recordModelUsage },
            ...(imageInput === undefined ? {} : { imageInput })
          })
        : config.toolset
    const renderSystem = config.systemPrompt
    const needsCatalog = typeof renderSystem === "function" || config.systemContext !== undefined
    const entries = needsCatalog ? await sourceToolset.entries() : []
    const availableTools = entries
      .map(({ meta }) => meta)
      .filter((meta) => meta.hosted !== true || capabilities.hostedTools.includes(meta.name))
    const toolNames = new Set(availableTools.map((meta) => meta.name))
    const output = await config.output?.(input)
    const liveChat = input.interactiveChat === true
    const chatFormat =
      capabilities.structuredOutput === STRUCTURED_OUTPUT_SUPPORT.native ? "messages" : "markers"
    const replyMode =
      liveChat && input.automationId === null && input.outputSchema === null && output === undefined
        ? chatFormat
        : undefined
    const systemPrompt =
      typeof renderSystem === "function" ? () => renderSystem(toolNames, replyMode) : renderSystem
    const toolMetadata = (name: string) => sourceToolset.metadata?.(name)
    const durableRequest = async (request: {
      readonly toolCallId: string
      readonly name: string
      readonly args: Readonly<Record<string, unknown>>
    }): Promise<ChatRunnerToolRequest> => {
      const metadata = await toolMetadata(request.name)
      const source = metadata?.host?.source
      const effect = Schema.decodeUnknownOption(ToolEffectSchema)(metadata?.host?.effect)
      return {
        ...request,
        changesState: metadata?.changes_state === true,
        ...(Option.isSome(effect) ? { effect: effect.value } : {}),
        ...(typeof source === "string" && source.length > 0 ? { source } : {})
      }
    }

    const executeDurably = async (
      request: ToolCallRequest,
      operation: (request: ToolCallRequest) => Promise<ToolResult> | ToolResult
    ): Promise<ToolResult> => {
      const shown =
        request.messages === undefined
          ? undefined
          : producingTaskDirection(request.messages, request.toolCallId)
      request.phase?.("waiting")
      const result = await input.tools.execute(
        { ...(await durableRequest(request)), plan: { kind: "turn", shown } },
        (context) =>
          operation({
            ...request,
            ...(context?.approval === undefined ? {} : { approval: { ...context.approval } }),
            ...(context === undefined
              ? {}
              : {
                  beforeExecute: async () =>
                    (await request.beforeExecute?.()) ?? (await context.admit())
                })
          }),
        request.backgrounded === undefined ? {} : { backgrounded: request.backgrounded }
      )
      return counted(result)
    }
    const toolset: Toolset = {
      ...sourceToolset,
      settleRefusal: (request, result) => executeDurably(request, () => result),
      execute: (request) =>
        executeDurably(request, async (effectiveRequest) => {
          const preflight = await localInstructions?.preflight(
            effectiveRequest,
            (await toolMetadata(request.name))?.host
          )
          return preflight ?? sourceToolset.execute(effectiveRequest)
        })
    }

    let context: ChatRunnerContextReport | undefined
    let seenMessages: ReadonlyArray<ChatMessage> = []
    const meter = makeModelRequestMeter({
      admit: input.admitModelRequest,
      signal: input.signal,
      report: (timing) => input.reportModelTiming?.(timing)
    })
    const observe = observeModelRequests(input.sessionId, config.onRequestComplete)
    const openSession = provider.openSession
    const compact = config.compact
    const localTime = config.localTime
    const todoReminder = config.todoReminder
    const ownerWords = config.ownerWords
    const maxSteps = config.config?.maxIterations
    const tokenBudgetStep = makeTokenBudgetStep(input, initialBudget)
    const preloadTools = await config.preloadTools?.({
      sessionId: input.sessionId,
      runId: input.runId,
      automationId: input.automationId
    })
    const meteredStream = (stream: ModelProvider["stream"]): ModelProvider["stream"] =>
      meter.stream(observe(replyMode === "messages" ? withStructuredReplies(stream) : stream))
    const resolvedOpenSession: ModelProvider["openSession"] =
      openSession === undefined
        ? undefined
        : async () => {
            const session = await openSession()
            return { ...session, stream: meteredStream(session.stream) }
          }
    const needsReply =
      output === undefined &&
      input.automationId === null &&
      isInteractiveTurnTrigger(input.messages)
    const agent = makeAgent(
      {
        ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
        ...config.config,
        model: input.model,
        cacheScope: input.treeRootSessionId,
        ...(liveChat ? { cacheTtl: CACHE_TTL.long } : {}),
        prepareCanonicalHistory: [
          async () => {
            await meter.admit()
            meter.beginPreparation()
            return { kind: CANONICAL_HISTORY_RESULT.unchanged }
          },
          ...(compact === undefined
            ? []
            : [
                makeCompactionStep(
                  (request) => meter.measure("compaction", () => compact(request)),
                  input,
                  systemPrompt
                )
              ]),
          ...(config.globalInstructions === undefined
            ? []
            : [
                makeGlobalInstructionsStep({
                  load: config.globalInstructions,
                  input,
                  onFailure: config.onGlobalInstructionsFailure,
                  onSources: (sources) => {
                    latestGlobalSources = sources
                  }
                })
              ]),
          ...(localInstructions === undefined ? [] : [localInstructions.canonicalStep]),
          ...(recordInstructionEvidence !== undefined &&
          (config.globalInstructions !== undefined || localInstructions !== undefined)
            ? [
                async () => {
                  const sources = [...latestGlobalSources, ...latestLocalSources]
                  const manifest = JSON.stringify(sources)
                  if (manifest !== recordedManifest) {
                    await recordInstructionEvidence({ runId: input.runId, sources })
                    recordedManifest = manifest
                  }
                  return { kind: CANONICAL_HISTORY_RESULT.unchanged }
                }
              ]
            : []),
          ...(config.systemContext === undefined
            ? []
            : [
                makeSystemContextStep(
                  config.systemContext,
                  input,
                  availableTools,
                  () => directionReviews
                )
              ]),
          ...(maxSteps === undefined ? [] : [makeStepLimitStep(input, maxSteps)]),
          tokenBudgetStep,
          ...(localTime === undefined ? [] : [makeLocalTimeStep(localTime, input)]),
          ...(todoReminder === undefined ? [] : [makeTodoReminderStep(todoReminder, input)]),
          ...(ownerWords === undefined ? [] : [makeOwnerInstructionsStep(ownerWords, input)]),
          ...(config.config?.prepareCanonicalHistory ?? [])
        ],
        projectModelRequest: [
          (request) => ({ ...request, messages: hoistInitialStaticContext(request.messages) }),
          (request) => ({ ...request, messages: labelToolResults(request.messages) }),
          makeToolHistoryRepairProjection(config.onOrphanToolOutputs, input),
          ...(config.config?.projectModelRequest ?? []),
          (request) => {
            meter.endPreparation(true)
            return request
          }
        ],
        toolCallMiddlewares: [],
        mintMessageId: makeMessageIdMinter(
          input.assistantMessageId,
          input.messages,
          input.mintedMessageIds
        ),
        ...(input.reasoningEffort === null ? {} : { reasoningEffort: input.reasoningEffort }),
        ...(input.serviceTier == null ? {} : { serviceTier: input.serviceTier })
      },
      {
        persistHost: persistToolCallHost,
        ...(preloadTools === undefined ? {} : { preloadTools }),
        ...config.agentOptions,
        provider: {
          ...provider,
          stream: meteredStream(provider.stream),
          ...(resolvedOpenSession === undefined ? {} : { openSession: resolvedOpenSession })
        },
        toolset,
        hooks: {
          ...config.agentOptions?.hooks,
          onResponse: async (response, messages, change) => {
            seenMessages = messages
            await meter.measure("accounting", () =>
              input.recordModelUsage({
                sampleId: meter.sampleId(),
                usage: responseUsage(response),
                servedModel: response.message.origin?.model ?? response.model,
                stopReason: response.finish_reason ?? undefined
              })
            )
            const inputTokens = usageInputTokens(response.usage)
            if (inputTokens > 0) {
              context = {
                inputTokens,
                usage: {
                  prompt: response.usage.prompt_tokens ?? 0,
                  completion: response.usage.completion_tokens ?? 0,
                  cache_read: response.usage.cache_read_tokens ?? 0,
                  cache_write: response.usage.cache_write_tokens ?? 0
                }
              }
            }
            if (!input.signal.aborted) {
              await meter.measure("checkpoint", () =>
                input.checkpointMessages(messages, context, undefined, change)
              )
            }
            await config.agentOptions?.hooks?.onResponse?.(response, messages, change)
          },
          onCheckpoint: async (messages, change) => {
            if (!input.signal.aborted)
              await input.checkpointMessages(messages, context, undefined, change)
            await config.agentOptions?.hooks?.onCheckpoint?.(messages, change)
          },
          onFinish: async (text, steps, messages) => {
            if (input.signal.aborted) input.keepStopped(messages)
            await config.agentOptions?.hooks?.onFinish?.(text, steps, messages)
          },
          onStepFinish: async (step, response, messages, change) => {
            if (!input.signal.aborted) {
              await input.checkpointMessages(messages, context, undefined, change)
            }
            await config.agentOptions?.hooks?.onStepFinish?.(step, response, messages, change)
          },
          getPendingMessages: async () => {
            if (input.signal.aborted) return []
            const pending = await input.getPendingMessages()
            return input.signal.aborted ? [] : toLoopMessages(pending)
          },
          waitForPendingMessages: input.waitForPendingMessages,
          hasPendingInput: input.peekPendingInput,
          isOwnerMessage: (message) =>
            isWrittenByPerson(message) &&
            !("sent_from" in message && message.sent_from === CHAT_SENT_FROM.cli),
          holdBackgroundCalls: (calls) => input.tools.holdBackground(calls),
          claimBackgroundCalls: (toolCallIds) => input.tools.claimBackground(toolCallIds),
          ...(answerFixInHistory(input.messages, new Set(input.mintedMessageIds)).length > 0
            ? {}
            : {
                checkFinalText: (text: string) => {
                  if (text.length === 0) {
                    return needsReply
                      ? "Your previous message had no final answer. Respond directly using the results you already have. Do not repeat completed actions."
                      : undefined
                  }
                  return answerBlockCorrection(text, (callId) =>
                    seenToolResult(seenMessages, callId)
                  )
                }
              }),
          recoverToolCalls: async (calls) =>
            input.tools.recover(
              await Promise.all(
                calls.map((call) =>
                  durableRequest({
                    toolCallId: call.toolCall.id,
                    name: call.name,
                    args: call.args
                  })
                )
              )
            )
        }
      }
    )

    try {
      for await (const event of agent.stream(await initialMessages(input, systemPrompt), {
        signal: input.signal,
        ...(output === undefined ? {} : { output })
      })) {
        if (
          !("_tag" in event) &&
          event.stop_reason === StopReason.END_TURN &&
          !input.signal.aborted
        ) {
          const last = event.messages.at(-1)
          if (
            last?.role === ROLE.tool ||
            (last?.role === ROLE.assistant && (last.tool_calls?.length ?? 0) === 0)
          ) {
            await input.checkpointMessages(event.messages, context, last.message_id)
          }
        }
        yield event
      }
    } finally {
      meter.endPreparation(false)
    }
  }
