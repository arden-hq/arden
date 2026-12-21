import {
  createTool,
  createToolset,
  FinishReason,
  makeAgent,
  MODEL_STREAM_ITEM_TAG,
  resolveModelCapabilities,
  STRUCTURED_OUTPUT_SUPPORT,
  ToolChoice,
  UnsupportedStructuredOutputError,
  type AgentConfigInput,
  type ChatMessage,
  type CompletionResponse,
  type ModelCapabilities,
  type ResponseFormat,
  type Tool
} from "@arden-hq/loop"
import type { ModelAssignment } from "@arden-hq/protocol/models"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { Context, Effect, Layer, Schema } from "effect"
import { makeModelRequestMeter, responseUsage } from "../chat/model-request-meter.js"
import type { ServerToolRun } from "../chat/runner-contract.js"
import { ModelStore } from "../persistence/models/store.js"
import { type ModelCallUsage, UsageStore } from "../persistence/usage/store.js"
import { meteredModelCall } from "./call-usage.js"
import { ModelCatalog } from "./catalog.js"
import { withUntrustedDataRule } from "./instructions.js"
import { ModelProviderService, type ModelRoute } from "./provider.js"
import {
  capReasoningEffort,
  outputLimitDelivery,
  sideCallEffort,
  sideCallOutputLimit
} from "./side-call.js"
import { STRUCTURED_OUTPUT_DIALECTS } from "./structured-output.js"

const RUN_MODEL_USAGE = { run: "run" } as const
const STRUCTURED_ROLE = { helper: "helper", background: "background" } as const

interface RunModelUsage {
  readonly kind: typeof RUN_MODEL_USAGE.run
  readonly run: NonNullable<ServerToolRun["modelUsage"]>
}

export type StructuredCompletionRole =
  | typeof STRUCTURED_ROLE.helper
  | typeof STRUCTURED_ROLE.background
  | { readonly chat: string }

export const STRUCTURED_COMPLETION_FAILURE = {
  unavailable: "unavailable",
  provider: "provider",
  invalid_output: "invalid_output"
} as const

export class StructuredCompletionError extends Schema.TaggedError<StructuredCompletionError>()(
  "StructuredCompletionError",
  {
    reason: Schema.Literals(Object.values(STRUCTURED_COMPLETION_FAILURE)),
    message: Schema.String,
    cause: Schema.optionalKey(Schema.Defect())
  }
) {}

interface CompletionImage {
  readonly mediaType: "image/png" | "image/jpeg"
  readonly data: string
}

export interface CompletionHistoryMessage {
  readonly role: typeof ROLE.user | typeof ROLE.assistant
  readonly content: string
}

export interface StructuredCompletionInput<S extends Schema.ConstraintDecoder<unknown>> {
  readonly role: StructuredCompletionRole
  readonly usage: ModelCallUsage | RunModelUsage
  readonly system: string
  readonly user: string
  readonly history?: ReadonlyArray<CompletionHistoryMessage>
  readonly images?: ReadonlyArray<CompletionImage>
  readonly output: S
  readonly onResponse?: (response: CompletionResponse) => void
  readonly outputName: string
  readonly maxOutputTokens: number
  readonly cacheScope?: string
  readonly maxReasoningEffort?: "none" | "minimal" | "low"
  readonly signal?: AbortSignal
}

export interface TextCompletionInput {
  readonly role: StructuredCompletionRole
  readonly usage: ModelCallUsage | RunModelUsage
  readonly system: string
  readonly user: string
  readonly history?: ReadonlyArray<CompletionHistoryMessage>
  readonly images?: ReadonlyArray<CompletionImage>
  readonly maxOutputTokens: number
  readonly maxCharacters: number
  readonly cacheScope?: string
  readonly maxReasoningEffort?: "none" | "minimal" | "low"
  readonly signal?: AbortSignal
  readonly onText?: (delta: string) => void
}

export interface ToolCompletionInput<S extends Schema.ConstraintDecoder<unknown>> extends Omit<
  TextCompletionInput,
  "maxCharacters" | "usage" | "history"
> {
  readonly usage: ModelCallUsage | RunModelUsage
  readonly cacheScope?: string
  readonly maxReasoningEffort?: "none" | "minimal" | "low"
  readonly result: {
    readonly schema: S
    readonly name: string
    readonly displayName: string
    readonly description: string
  }
  readonly steps?: {
    readonly tools: ReadonlyArray<Tool<void | undefined>>
    readonly maxIterations: number
    readonly maxToolCalls: number
    readonly projectModelRequest?: AgentConfigInput["projectModelRequest"]
  }
}

interface ResolvedAssignment {
  readonly assignment: ModelAssignment
  readonly label: string
  readonly model: string
  readonly efforts: ReadonlyArray<string>
  readonly outputCap: number | undefined
  readonly capabilities: ModelCapabilities
  readonly route: ModelRoute
}

const completionError = (
  reason: StructuredCompletionError["reason"],
  message: string,
  cause?: unknown
): StructuredCompletionError =>
  new StructuredCompletionError({ reason, message, ...(cause === undefined ? {} : { cause }) })

const combinedSignal = (interrupted: AbortSignal, external?: AbortSignal): AbortSignal =>
  external === undefined ? interrupted : AbortSignal.any([interrupted, external])

const completedText = (message: CompletionResponse["message"]): string => {
  const parts = message.output_parts
  if (parts !== undefined && parts !== null) {
    const finalAnswers = parts.filter(
      (part): part is Extract<(typeof parts)[number], { readonly type: "text" }> =>
        part.type === "text" && part.phase === "final_answer"
    )
    if (finalAnswers.length > 0) return finalAnswers.map((part) => part.text).join("\n")
  }
  return message.content ?? ""
}

class TruncatedCompletionError extends Error {}

const streamOnce = async (
  resolved: ResolvedAssignment,
  options: {
    readonly messages: ReadonlyArray<ChatMessage>
    readonly maxOutputTokens: number
    readonly responseFormat?: ResponseFormat
    readonly cacheScope?: string
    readonly maxReasoningEffort?: "none" | "minimal" | "low"
    readonly signal: AbortSignal
    readonly onText?: (delta: string) => void
    readonly onResponse: (response: CompletionResponse) => void
  }
): Promise<string> => {
  const assigned = resolved.assignment.reasoningEffort ?? undefined
  const reasoningEffort =
    options.maxReasoningEffort !== undefined
      ? capReasoningEffort({
          assigned,
          cap: options.maxReasoningEffort,
          declared: resolved.efforts
        })
      : sideCallEffort({
          assigned,
          declared: resolved.efforts,
          delivery: outputLimitDelivery(resolved.capabilities)
        })
  const maxOutputTokens = sideCallOutputLimit({
    answerTokens: options.maxOutputTokens,
    effort: reasoningEffort,
    outputCap: resolved.outputCap
  })
  let completed: CompletionResponse | undefined
  for await (const item of await resolved.route.provider.stream({
    messages: options.messages,
    model: resolved.model,
    maxOutputTokens,
    ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
    tools: [],
    toolChoice: ToolChoice.NONE,
    ...(options.responseFormat === undefined ? {} : { responseFormat: options.responseFormat }),
    ...(options.cacheScope === undefined ? {} : { cacheScope: options.cacheScope }),
    signal: options.signal,
    renderInteraction: () => {
      throw new Error("Structured completion has no interactions")
    }
  })) {
    if (item._tag === MODEL_STREAM_ITEM_TAG.textDelta) options.onText?.(item.content)
    else if (item._tag === MODEL_STREAM_ITEM_TAG.completed) {
      completed = item
      options.onResponse(item)
    }
  }
  if (completed === undefined)
    throw new Error("The model stream ended without a completed response")
  if (completed.finish_reason === FinishReason.LENGTH)
    throw new TruncatedCompletionError(
      `The ${resolved.label} model reached its output token limit before finishing`
    )
  return completedText(completed.message)
}

const buildMessages = (
  system: string,
  user: string,
  images: ReadonlyArray<CompletionImage> = [],
  history: ReadonlyArray<CompletionHistoryMessage> = []
): ReadonlyArray<ChatMessage> => [
  { role: ROLE.system, content: withUntrustedDataRule(system) },
  ...history.map((message) => ({ role: message.role, content: message.content })),
  {
    role: ROLE.user,
    content:
      images.length === 0
        ? user
        : [
            ...(user.length === 0 ? [] : [{ type: "text", text: user }]),
            ...images.map((image) => ({
              type: "image",
              media_type: image.mediaType,
              data: image.data
            }))
          ]
  }
]

export class StructuredCompletion extends Context.Service<
  StructuredCompletion,
  {
    readonly run: <S extends Schema.ConstraintDecoder<unknown>>(
      input: StructuredCompletionInput<S>
    ) => Effect.Effect<S["Type"], StructuredCompletionError>
    readonly runText: (
      input: TextCompletionInput
    ) => Effect.Effect<string, StructuredCompletionError>
    readonly runTool: <S extends Schema.ConstraintDecoder<unknown>>(
      input: ToolCompletionInput<S>
    ) => Effect.Effect<S["Type"], StructuredCompletionError>
  }
>()("@arden-hq/server/models/StructuredCompletion") {
  static readonly layer: Layer.Layer<
    StructuredCompletion,
    never,
    ModelStore | ModelCatalog | ModelProviderService | UsageStore
  > = Layer.effect(
    StructuredCompletion,
    Effect.gen(function* () {
      const models = yield* ModelStore
      const catalog = yield* ModelCatalog
      const modelProvider = yield* ModelProviderService
      const usageStore = yield* UsageStore
      const metered = <A, E>(
        { model }: ResolvedAssignment,
        usage: ModelCallUsage,
        call: (onResponse: (response: CompletionResponse) => void) => Effect.Effect<A, E>
      ): Effect.Effect<A, E> => meteredModelCall(usageStore, { ...usage, modelId: model }, call)

      const billed = <A, E>(
        resolved: ResolvedAssignment,
        usage: ModelCallUsage | RunModelUsage,
        signal: AbortSignal | undefined,
        call: (onResponse: (response: CompletionResponse) => void) => Effect.Effect<A, E>
      ): Effect.Effect<A, E | StructuredCompletionError> => {
        if (usage.kind !== RUN_MODEL_USAGE.run) return metered(resolved, usage, call)
        const meter = makeModelRequestMeter({
          admit: usage.run.admit,
          signal: signal ?? new AbortController().signal,
          report: () => undefined
        })
        const records: Array<Promise<void>> = []
        return Effect.tryPromise({
          try: () => meter.admit(),
          catch: (cause) =>
            completionError("provider", "The model request could not be admitted", cause)
        }).pipe(
          Effect.flatMap(() =>
            call((response) => {
              records.push(
                usage.run.record({ sampleId: meter.sampleId(), usage: responseUsage(response) })
              )
            })
          ),
          Effect.ensuring(Effect.promise(() => Promise.allSettled(records)))
        )
      }

      const resolveAssignment = Effect.fn("StructuredCompletion.resolveAssignment")(function* (
        role: StructuredCompletionRole
      ): Effect.fn.Return<ResolvedAssignment, StructuredCompletionError> {
        let label = "Chat"
        if (role === STRUCTURED_ROLE.helper) label = "Helper"
        else if (role === STRUCTURED_ROLE.background) label = "Background"
        const assignment = yield* (
          typeof role === "string" ? models.roleSelection(role) : models.selection(role.chat)
        ).pipe(
          Effect.mapError((cause) =>
            completionError("provider", `Could not select the ${label} model`, cause)
          )
        )
        const route = modelProvider.current()
        if (route === undefined || assignment.modelId === null)
          return yield* completionError("unavailable", `The ${label} model is not available`)
        const definition = catalog.installed().models.get(assignment.modelId)
        if (definition === undefined)
          return yield* completionError(
            "unavailable",
            `The ${label} model ${assignment.modelId} is not in the model list`
          )
        const model = assignment.modelId
        const capabilities = yield* Effect.tryPromise({
          try: () => resolveModelCapabilities({ provider: route.provider, model }),
          catch: (cause) =>
            completionError("provider", `Could not resolve the ${label} model capabilities`, cause)
        })
        return {
          assignment,
          label,
          model,
          efforts: definition.reasoningEfforts,
          outputCap: definition.context.outputCap,
          capabilities,
          route
        }
      })

      const run = Effect.fn("StructuredCompletion.run")(function* <
        S extends Schema.ConstraintDecoder<unknown>
      >(input: StructuredCompletionInput<S>) {
        const resolved = yield* resolveAssignment(input.role)
        const unavailableMessage = (effectiveModel: string): string =>
          `The ${resolved.label} model (${effectiveModel}) does not support constrained structured output. Choose a model with structured output support in model settings.`
        if (resolved.capabilities.structuredOutput === STRUCTURED_OUTPUT_SUPPORT.none)
          return yield* completionError("unavailable", unavailableMessage(resolved.model))
        const converted = STRUCTURED_OUTPUT_DIALECTS[resolved.route.structuredOutputDialect](
          input.output
        )
        const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(converted.codec))
        const responseFormat: ResponseFormat = {
          name: input.outputName,
          schema: converted.jsonSchema
        }
        const history = buildMessages(input.system, input.user, input.images, input.history)
        return yield* billed(resolved, input.usage, input.signal, (onResponse) =>
          Effect.tryPromise({
            try: (interrupted) =>
              streamOnce(resolved, {
                messages: history,
                maxOutputTokens: input.maxOutputTokens,
                responseFormat,
                ...(input.cacheScope === undefined ? {} : { cacheScope: input.cacheScope }),
                ...(input.maxReasoningEffort === undefined
                  ? {}
                  : { maxReasoningEffort: input.maxReasoningEffort }),
                signal: combinedSignal(interrupted, input.signal),
                onResponse: (response) => {
                  onResponse(response)
                  input.onResponse?.(response)
                }
              }),
            catch: (cause) => {
              if (cause instanceof UnsupportedStructuredOutputError)
                return completionError("unavailable", unavailableMessage(cause.model), cause)
              if (cause instanceof TruncatedCompletionError)
                return completionError("invalid_output", cause.message, cause)
              return completionError(
                "provider",
                `The ${resolved.label} model request failed`,
                cause
              )
            }
          }).pipe(
            Effect.flatMap((text) =>
              decode(text.trim(), { onExcessProperty: "error" }).pipe(
                Effect.mapError((cause) =>
                  completionError(
                    "invalid_output",
                    `The ${resolved.label} model returned invalid output`,
                    cause
                  )
                )
              )
            )
          )
        )
      })

      const runText = Effect.fn("StructuredCompletion.runText")(function* (
        input: TextCompletionInput
      ) {
        const resolved = yield* resolveAssignment(input.role)
        const raw = yield* billed(resolved, input.usage, input.signal, (onResponse) =>
          Effect.tryPromise({
            try: (interrupted) =>
              streamOnce(resolved, {
                messages: buildMessages(input.system, input.user, input.images, input.history),
                maxOutputTokens: input.maxOutputTokens,
                ...(input.cacheScope === undefined ? {} : { cacheScope: input.cacheScope }),
                ...(input.maxReasoningEffort === undefined
                  ? {}
                  : { maxReasoningEffort: input.maxReasoningEffort }),
                signal: combinedSignal(interrupted, input.signal),
                ...(input.onText === undefined ? {} : { onText: input.onText }),
                onResponse
              }),
            catch: (cause) =>
              cause instanceof TruncatedCompletionError
                ? completionError("invalid_output", cause.message, cause)
                : completionError("provider", `The ${resolved.label} model request failed`, cause)
          })
        )
        const text = raw.trim()
        if (text.length === 0 || text.length > input.maxCharacters)
          return yield* completionError(
            "invalid_output",
            `The ${resolved.label} model returned invalid text`
          )
        return text
      })

      const runTool = Effect.fn("StructuredCompletion.runTool")(function* <
        S extends Schema.ConstraintDecoder<unknown>
      >(input: ToolCompletionInput<S>) {
        const resolved = yield* resolveAssignment(input.role)
        let submitted: { readonly value: S["Type"] } | undefined
        const tool = createTool({
          name: input.result.name,
          description: input.result.description,
          parameters: Schema.toStandardSchemaV1(input.result.schema),
          metadata: {
            display_name: input.result.displayName,
            kind: "tool",
            action: "read",
            source: "_system",
            changes_state: false,
            ends_turn: true
          },
          execute: async (value) => {
            submitted = { value }
            return { result: JSON.stringify(value), preview: input.result.displayName }
          }
        })
        const toolset = createToolset([tool, ...(input.steps?.tools ?? [])], {
          toJsonSchema: (schema: Schema.Constraint): Record<string, unknown> =>
            Schema.toJsonSchemaDocument(schema).schema
        })(undefined)
        const assigned = resolved.assignment.reasoningEffort ?? undefined
        const resolveEffort = (): string | undefined => {
          if (input.maxReasoningEffort !== undefined)
            return capReasoningEffort({
              assigned,
              cap: input.maxReasoningEffort,
              declared: resolved.efforts
            })
          if (input.steps === undefined)
            return sideCallEffort({
              assigned,
              declared: resolved.efforts,
              delivery: outputLimitDelivery(resolved.capabilities)
            })
          return assigned
        }
        const reasoningEffort = resolveEffort()
        const call = (
          onResponse: (response: CompletionResponse) => void | Promise<void>,
          projectModelRequest: AgentConfigInput["projectModelRequest"] = []
        ) =>
          Effect.tryPromise({
            try: () =>
              makeAgent(
                {
                  model: resolved.model,
                  maxIterations: input.steps?.maxIterations ?? 2,
                  projectModelRequest: [
                    ...(projectModelRequest ?? []),
                    ...(input.steps?.projectModelRequest ?? [])
                  ],
                  ...(input.steps === undefined
                    ? {}
                    : {
                        foregroundBudgetMs: Infinity,
                        maxToolConcurrency: 1,
                        maxToolCalls: input.steps.maxToolCalls
                      }),
                  maxOutputTokens: sideCallOutputLimit({
                    answerTokens: input.maxOutputTokens,
                    effort: reasoningEffort,
                    outputCap: resolved.outputCap
                  }),
                  toolChoice: ToolChoice.REQUIRED,
                  ...(input.cacheScope === undefined ? {} : { cacheScope: input.cacheScope }),
                  ...(reasoningEffort === undefined ? {} : { reasoningEffort })
                },
                { provider: resolved.route.provider, toolset, hooks: { onResponse } }
              ).run(buildMessages(input.system, input.user, input.images), {
                ...(input.signal === undefined ? {} : { signal: input.signal })
              }),
            catch: (cause) =>
              completionError("provider", `The ${resolved.label} model request failed`, cause)
          })
        if (input.usage.kind === RUN_MODEL_USAGE.run) {
          const { run: runUsage } = input.usage
          const meter = makeModelRequestMeter({
            admit: runUsage.admit,
            signal: input.signal ?? new AbortController().signal,
            report: () => undefined
          })
          yield* call(
            (response) =>
              runUsage.record({ sampleId: meter.sampleId(), usage: responseUsage(response) }),
            [
              async (request) => {
                await meter.admit()
                return request
              }
            ]
          )
        } else {
          yield* metered(resolved, input.usage, call)
        }
        if (submitted === undefined)
          return yield* completionError(
            "invalid_output",
            `The ${resolved.label} model did not call its result tool`
          )
        return submitted.value
      })

      return StructuredCompletion.of({ run, runText, runTool })
    })
  )
}
