import { errorMessage } from "@arden-hq/std/errors"
import { abortError, isAbortError, raceAbort } from "../abort.js"
import {
  SERVICE_TIER,
  ToolChoice,
  type AgentHooks,
  type AgentStreamEvent,
  type CacheTtl,
  type CanonicalHistoryStep,
  type ChatMessage,
  type JsonObject,
  type MessageIdMinter,
  type Metadata,
  type ModelProvider,
  type ModelRequestProjection,
  type Result,
  type RunPolicy,
  type ServiceTier,
  type ToolCallMiddleware,
  type Toolset
} from "../contracts/index.js"
import {
  AgentCallbackError,
  AgentInvariantError,
  InvalidAgentConfigError,
  LoopError
} from "../errors.js"
import { EventQueue } from "../internal/stream.js"
import { runLoop, type AgentWiring, type Emit } from "./run.js"
import type { AgentOutputOptions } from "./support.js"

interface AgentLimits {
  readonly maxIterations?: number
  readonly maxToolCalls?: number
  readonly maxNoProgressSteps: number
}

export interface AgentConfigInput extends Partial<AgentLimits> {
  readonly model: string
  readonly maxOutputTokens?: number
  readonly toolChoice?: ToolChoice
  readonly reasoningEffort?: string
  readonly serviceTier?: ServiceTier
  readonly cacheScope?: string
  readonly cacheTtl?: CacheTtl
  readonly maxToolConcurrency?: number
  readonly backgroundGraceMs?: number
  readonly foregroundBudgetMs?: number
  readonly prepareCanonicalHistory?: ReadonlyArray<CanonicalHistoryStep>
  readonly projectModelRequest?: ReadonlyArray<ModelRequestProjection>
  readonly toolCallMiddlewares?: ReadonlyArray<ToolCallMiddleware>
  readonly policy?: RunPolicy
  readonly mintMessageId?: MessageIdMinter
  readonly privateAssistantText?: boolean
}

export interface AgentConfig extends AgentLimits {
  readonly model: string
  readonly maxOutputTokens?: number
  readonly toolChoice: ToolChoice
  readonly maxToolConcurrency: number
  readonly backgroundGraceMs: number
  readonly foregroundBudgetMs: number
  readonly prepareCanonicalHistory: ReadonlyArray<CanonicalHistoryStep>
  readonly projectModelRequest: ReadonlyArray<ModelRequestProjection>
  readonly toolCallMiddlewares: ReadonlyArray<ToolCallMiddleware>
  readonly policy: RunPolicy
  readonly reasoningEffort?: string
  readonly serviceTier?: ServiceTier
  readonly cacheScope?: string
  readonly cacheTtl?: CacheTtl
  readonly mintMessageId?: MessageIdMinter
  readonly privateAssistantText?: boolean
}

export interface AgentOptions {
  readonly provider: ModelProvider
  readonly toolset: Toolset
  readonly hooks?: AgentHooks
  readonly clock?: () => number
  readonly persistHost?: (host: Metadata) => JsonObject
  readonly preloadTools?: ReadonlyArray<string>
}

export interface AgentInvocationOptions {
  readonly signal?: AbortSignal
  readonly output?: AgentOutputOptions
}

export interface Agent {
  readonly config: AgentConfig
  readonly stream: (
    messages: ReadonlyArray<ChatMessage>,
    options?: AgentInvocationOptions
  ) => AsyncIterable<AgentStreamEvent>
  readonly run: (
    messages: ReadonlyArray<ChatMessage>,
    options?: AgentInvocationOptions
  ) => Promise<Result>
}

const TOOL_CHOICES = new Set<unknown>(Object.values(ToolChoice))
const SERVICE_TIERS = new Set<unknown>(Object.values(SERVICE_TIER))
const nonNegInt = (v: number | undefined): boolean =>
  v === undefined || (Number.isSafeInteger(v) && v >= 0)
const posInt = (v: number): boolean => Number.isSafeInteger(v) && v >= 1

const validateConfig = (input: AgentConfigInput): AgentConfig => {
  const fail = (field: string): never => {
    throw new InvalidAgentConfigError(`invalid agent config field: ${field}`)
  }
  if (typeof input.model !== "string" || input.model.length === 0) fail("model")
  if (input.maxOutputTokens !== undefined && !posInt(input.maxOutputTokens)) fail("maxOutputTokens")
  const maxNoProgressSteps = input.maxNoProgressSteps ?? 0
  if (
    !nonNegInt(input.maxIterations) ||
    !nonNegInt(input.maxToolCalls) ||
    !nonNegInt(maxNoProgressSteps)
  ) {
    throw new InvalidAgentConfigError(
      "iteration, tool-call, and no-progress limits must be non-negative integers"
    )
  }
  const toolChoice = input.toolChoice ?? ToolChoice.AUTO
  if (!TOOL_CHOICES.has(toolChoice)) fail("toolChoice")
  const maxToolConcurrency = input.maxToolConcurrency ?? 6
  if (!posInt(maxToolConcurrency)) fail("maxToolConcurrency")
  const backgroundGraceMs = input.backgroundGraceMs ?? 1_000
  if (!Number.isFinite(backgroundGraceMs) || backgroundGraceMs < 0) fail("backgroundGraceMs")
  const foregroundBudgetMs = input.foregroundBudgetMs ?? 10_000
  if (Number.isNaN(foregroundBudgetMs) || foregroundBudgetMs < 0) fail("foregroundBudgetMs")
  if (input.serviceTier !== undefined && !SERVICE_TIERS.has(input.serviceTier)) fail("serviceTier")
  return Object.freeze({
    model: input.model,
    ...(input.maxOutputTokens === undefined ? {} : { maxOutputTokens: input.maxOutputTokens }),
    ...(input.maxIterations === undefined ? {} : { maxIterations: input.maxIterations }),
    ...(input.maxToolCalls === undefined ? {} : { maxToolCalls: input.maxToolCalls }),
    maxNoProgressSteps,
    toolChoice,
    maxToolConcurrency,
    backgroundGraceMs,
    foregroundBudgetMs,
    prepareCanonicalHistory: Object.freeze([...(input.prepareCanonicalHistory ?? [])]),
    projectModelRequest: Object.freeze([...(input.projectModelRequest ?? [])]),
    toolCallMiddlewares: Object.freeze([...(input.toolCallMiddlewares ?? [])]),
    policy: Object.freeze({
      ...(input.policy?.fallbackResultText === undefined
        ? {}
        : { fallbackResultText: input.policy.fallbackResultText })
    }),
    ...(input.reasoningEffort === undefined ? {} : { reasoningEffort: input.reasoningEffort }),
    ...(input.serviceTier === undefined ? {} : { serviceTier: input.serviceTier }),
    ...(input.cacheScope === undefined ? {} : { cacheScope: input.cacheScope }),
    ...(input.cacheTtl === undefined ? {} : { cacheTtl: input.cacheTtl }),
    ...(input.mintMessageId === undefined ? {} : { mintMessageId: input.mintMessageId }),
    ...(input.privateAssistantText === undefined
      ? {}
      : { privateAssistantText: input.privateAssistantText })
  })
}

const isResult = (event: AgentStreamEvent): event is Result =>
  !Object.prototype.hasOwnProperty.call(event, "_tag") && "stop_reason" in event

export const makeAgent = (input: AgentConfigInput, options: AgentOptions): Agent => {
  if (options?.provider === undefined || options?.toolset === undefined) {
    throw new TypeError("makeAgent requires provider and toolset")
  }
  const config = validateConfig(input)
  const wiring: AgentWiring = {
    config,
    provider: options.provider,
    toolset: options.toolset,
    hooks: options.hooks ?? {},
    clock: options.clock ?? (() => performance.now()),
    ...(options.persistHost === undefined ? {} : { persistHost: options.persistHost }),
    ...(options.preloadTools === undefined ? {} : { preloadTools: options.preloadTools })
  }

  const stream: Agent["stream"] = (messages, invocationOptions) => {
    const sourceMessages = structuredClone(messages)
    return {
      [Symbol.asyncIterator]() {
        const queue = new EventQueue<AgentStreamEvent>()
        const controller = new AbortController()
        const signal = controller.signal
        const callerSignal = invocationOptions?.signal
        const forwardAbort = () => controller.abort()
        if (callerSignal?.aborted) forwardAbort()
        else callerSignal?.addEventListener("abort", forwardAbort, { once: true })
        const cleanup = () => callerSignal?.removeEventListener("abort", forwardAbort)
        const emit: Emit = (event) => raceAbort(queue.push(event), signal)
        const tryEmit = (event: AgentStreamEvent): boolean => queue.tryPush(event)
        let started = false
        const start = () => {
          started = true
          const execute = async () => {
            const session = await wiring.provider.openSession?.()
            try {
              await runLoop(
                session === undefined
                  ? wiring
                  : { ...wiring, provider: { ...wiring.provider, stream: session.stream } },
                sourceMessages,
                emit,
                signal,
                invocationOptions?.output,
                tryEmit
              )
            } finally {
              await session?.close()
            }
          }
          const running =
            wiring.provider.openSession === undefined
              ? runLoop(wiring, sourceMessages, emit, signal, invocationOptions?.output, tryEmit)
              : execute()
          void running.then(
            () => queue.end(),
            (cause) => {
              if (isAbortError(cause) || signal.aborted) queue.fail(abortError())
              else if (cause instanceof LoopError) queue.fail(cause)
              else queue.fail(new AgentCallbackError("runtime", errorMessage(cause), cause))
            }
          )
        }
        return {
          async next(): Promise<IteratorResult<AgentStreamEvent>> {
            if (!started) start()
            try {
              const next = await raceAbort(queue.next(), signal)
              if (next.done) cleanup()
              return next
            } catch (cause) {
              controller.abort()
              cleanup()
              throw cause
            }
          },
          async return(value?: unknown): Promise<IteratorResult<AgentStreamEvent>> {
            controller.abort()
            cleanup()
            return { done: true, value: value as never }
          },
          async throw(error: unknown): Promise<IteratorResult<AgentStreamEvent>> {
            controller.abort()
            cleanup()
            throw error
          }
        }
      }
    }
  }

  const run: Agent["run"] = async (messages, invocationOptions) => {
    let terminal: Result | null = null
    for await (const event of stream(messages, invocationOptions)) {
      if (isResult(event)) terminal = event
    }
    if (terminal !== null) return terminal
    if (invocationOptions?.signal?.aborted) throw abortError()
    throw new AgentInvariantError("agent stream ended without a Result")
  }

  return Object.freeze({ config, stream, run })
}
