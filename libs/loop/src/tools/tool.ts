import { errorMessage } from "@arden-hq/std/errors"
import {
  CONTENT_BLOCK_TYPE,
  mayEndTurn,
  type ChatMessage,
  type EndsTurn,
  type EndsTurnText,
  type JsonObject,
  type ModelContentBlock,
  type StandardSchemaV1,
  type ToolApprovalContext,
  type ToolCallRequest,
  type ToolDisplayTitle,
  type ToolEntry,
  type ToolInputSource,
  type ToolMeta,
  type ToolPhase,
  type ToolProgressUpdate,
  type ToolResult,
  type Toolset
} from "../contracts/index.js"
import { canRunInBackground } from "../contracts/helpers.js"
import { PAUSE_REASON, PauseRequested, ToolExecutionError } from "../errors.js"
import { normalizeToolResult } from "../internal/validate.js"
import { withToolDisplayTitleParameter } from "./dispatch.js"

export interface ToolContext<RunCtx = void> {
  readonly beforeExecute?: ToolCallRequest["beforeExecute"]
  readonly toolCallId: string
  readonly signal: AbortSignal
  readonly approval?: ToolApprovalContext
  readonly run: RunCtx
  readonly messages: ReadonlyArray<ChatMessage>
  readonly emit?: (update: ToolProgressUpdate) => void
}

export interface ToolResultOutput {
  readonly result: string
  readonly preview?: string
  readonly data?: Readonly<Record<string, unknown>>
  readonly host?: Readonly<Record<string, unknown>>
  readonly message_extras?: Readonly<Record<string, unknown>>
  readonly model_content?: ReadonlyArray<ModelContentBlock>
}

export interface ToolApprovalPrompt<Presentation = unknown> {
  readonly preview?: string
  readonly diff?: string
  readonly presentation?: Presentation
  readonly data?: JsonObject
}

export interface LoopToolMetadata {
  readonly background?: boolean
  readonly foreground_budget_ms?: number
  readonly detached?: boolean
  readonly hosted?: boolean
  readonly changes_state?: boolean
  readonly concurrency_group?: string | null
  readonly deferred?: boolean
  readonly group?: string
  readonly input_sources?: ReadonlyArray<ToolInputSource>
  readonly ends_turn?: EndsTurn
  readonly ends_turn_text?: EndsTurnText
  readonly batch_ends_turn?: boolean
  readonly approval?: ToolApprovalPolicy
}

export type ToolMetadata<HostMeta extends object = Record<never, never>> = LoopToolMetadata &
  HostMeta

export interface ToolDefinition<
  S extends StandardSchemaV1,
  RunCtx,
  HostMeta extends object = Record<never, never>
> {
  readonly name: string
  readonly description: string
  readonly parameters: S
  readonly parameterJsonSchema?: Readonly<Record<string, unknown>>
  readonly metadata: ToolMetadata<HostMeta>
  readonly approvalPrompt?: (
    input: StandardSchemaV1.InferOutput<S>,
    ctx: ToolContext<RunCtx>
  ) => ToolApprovalPrompt | Promise<ToolApprovalPrompt>
  readonly approvalRequirement?: (
    input: StandardSchemaV1.InferOutput<S>,
    ctx: ToolContext<RunCtx>
  ) => ToolApprovalPrompt | undefined | Promise<ToolApprovalPrompt | undefined>
  readonly execute: (
    input: StandardSchemaV1.InferOutput<S>,
    ctx: ToolContext<RunCtx>
  ) => Promise<ToolResultOutput | string>
}

export interface Tool<RunCtx = void, HostMeta extends object = Record<never, never>> {
  readonly definition: ToolDefinition<StandardSchemaV1, RunCtx, HostMeta>
  readonly entry: (toJsonSchema: JsonSchemaConverter, displayTitle?: ToolDisplayTitle) => ToolEntry
  readonly execute: (
    args: Readonly<Record<string, unknown>>,
    ctx: ToolContext<RunCtx>,
    options?: ToolExecuteOptions<RunCtx, HostMeta>
  ) => Promise<Required<ToolResult>>
}

export const TOOL_APPROVAL_POLICY = { always: "always", ask: "ask", never: "never" } as const
export type ToolApprovalPolicy = (typeof TOOL_APPROVAL_POLICY)[keyof typeof TOOL_APPROVAL_POLICY]

export const TOOL_APPROVAL_DECISION = { approve: "approve", ask: "ask", deny: "deny" } as const
export type ToolApprovalDecision =
  (typeof TOOL_APPROVAL_DECISION)[keyof typeof TOOL_APPROVAL_DECISION]
type CallApprovalDecision = Exclude<ToolApprovalDecision, typeof TOOL_APPROVAL_DECISION.deny>

export interface ToolApprovalCall<RunCtx, HostMeta extends object = Record<never, never>> {
  readonly definition: ToolDefinition<StandardSchemaV1, RunCtx, HostMeta>
  readonly input: unknown
  readonly ctx: ToolContext<RunCtx>
  readonly decision: CallApprovalDecision
}

export type ToolApprovalGate<RunCtx, HostMeta extends object = Record<never, never>> = (
  call: ToolApprovalCall<RunCtx, HostMeta>,
  execute: (ctx: ToolContext<RunCtx>) => Promise<Required<ToolResult>>
) => Promise<Required<ToolResult>>

export interface ToolExecuteOptions<RunCtx, HostMeta extends object = Record<never, never>> {
  readonly decision?: CallApprovalDecision
  readonly gate?: ToolApprovalGate<RunCtx, HostMeta>
  readonly beforeExecute?: ToolCallRequest["beforeExecute"]
  readonly phase?: (phase: ToolPhase) => void
}

export type JsonSchemaConverter = (schema: never) => object

export const applyJsonSchemaConverter = (
  converter: JsonSchemaConverter,
  schema: StandardSchemaV1
): Record<string, unknown> =>
  (converter as (schema: StandardSchemaV1) => Record<string, unknown>)(schema)

export interface CreateToolsetOptions<
  RunCtx = void,
  HostMeta extends object = Record<never, never>
> {
  readonly toJsonSchema: JsonSchemaConverter
  readonly onExecuteError?: (error: unknown, request: ToolCallRequest) => ToolExecutionError
  readonly scope?: Iterable<string>
  readonly approvals?: (
    run: RunCtx,
    names: ReadonlyArray<string>
  ) =>
    | Readonly<Record<string, ToolApprovalDecision>>
    | Promise<Readonly<Record<string, ToolApprovalDecision>>>
  readonly approvalGate?: ToolApprovalGate<RunCtx, HostMeta>
  readonly refusal?: (name: string, reason: "scope" | "denied") => string
  readonly displayTitle?: ToolDisplayTitle
  readonly scrub?: (text: string) => Promise<string>
}

export const INVALID_ARGUMENTS_OUTCOME = "invalid_arguments"

const removeNullAt = (value: unknown, path: ReadonlyArray<PropertyKey>): unknown => {
  const [head, ...rest] = path
  if (value === null || typeof value !== "object" || head === undefined) return value
  if (Array.isArray(value)) {
    const idx = typeof head === "number" ? head : Number(head)
    if (!Number.isInteger(idx) || rest.length === 0) return value
    const item = removeNullAt(value[idx], rest)
    return item === value[idx] ? value : value.map((e, i) => (i === idx ? item : e))
  }
  const entries = Object.entries(value)
  const found = entries.find(([k]) => k === String(head))
  if (found === undefined) return value
  if (rest.length === 0)
    return found[1] === null ? Object.fromEntries(entries.filter(([k]) => k !== found[0])) : value
  const field = removeNullAt(found[1], rest)
  return field === found[1]
    ? value
    : Object.fromEntries(entries.map(([k, v]) => [k, k === found[0] ? field : v]))
}

const pauseUntilApproved = async <RunCtx, HostMeta extends object>(
  call: ToolApprovalCall<RunCtx, HostMeta>,
  execute: (ctx: ToolContext<RunCtx>) => Promise<Required<ToolResult>>
): Promise<Required<ToolResult>> => {
  const { definition, input, ctx } = call
  const required = await definition.approvalRequirement?.(input, ctx)
  if (
    ctx.approval !== undefined ||
    (required === undefined && call.decision !== TOOL_APPROVAL_DECISION.ask)
  )
    return execute(ctx)
  const prompt = required ??
    (await definition.approvalPrompt?.(input, ctx)) ?? { preview: definition.description }
  throw new PauseRequested(PAUSE_REASON.approval, prompt.preview, prompt)
}

export const createTool = <
  S extends StandardSchemaV1,
  RunCtx = void,
  HostMeta extends object = Record<never, never>
>(
  definition: ToolDefinition<S, RunCtx, HostMeta>
): Tool<RunCtx, HostMeta> => {
  if (typeof definition.name !== "string" || definition.name.length === 0)
    throw new TypeError("createTool requires a non-empty name")
  if (typeof definition.metadata !== "object" || definition.metadata === null)
    throw new TypeError(`createTool(${definition.name}) requires a metadata object`)
  if (typeof definition.parameters?.["~standard"]?.validate !== "function")
    throw new TypeError(`createTool(${definition.name}) requires Standard Schema parameters`)
  if (definition.metadata.background === true && !canRunInBackground(definition.metadata))
    throw new TypeError(
      `createTool(${definition.name}): hosted, turn-ending and detached tools cannot run in the background`
    )
  if (definition.metadata.ends_turn_text !== undefined && !mayEndTurn(definition.metadata))
    throw new TypeError(
      `createTool(${definition.name}): ends_turn_text requires a turn-ending tool`
    )
  if (
    definition.metadata.foreground_budget_ms !== undefined &&
    (typeof definition.metadata.foreground_budget_ms !== "number" ||
      Number.isNaN(definition.metadata.foreground_budget_ms) ||
      definition.metadata.foreground_budget_ms < 0)
  )
    throw new TypeError(
      `createTool(${definition.name}): foreground_budget_ms must be a non-negative number`
    )
  const erased = definition as unknown as ToolDefinition<StandardSchemaV1, RunCtx, HostMeta>
  const meta: ToolMeta = {
    name: definition.name,
    ...(definition.metadata.background === true ? { background: true } : {}),
    ...(definition.metadata.foreground_budget_ms === undefined
      ? {}
      : { foreground_budget_ms: definition.metadata.foreground_budget_ms }),
    ...(definition.metadata.detached === true ? { detached: true } : {}),
    ...(definition.metadata.hosted === true ? { hosted: true } : {}),
    changes_state: definition.metadata.changes_state ?? false,
    concurrency_group: definition.metadata.concurrency_group ?? null,
    ends_turn: definition.metadata.ends_turn ?? false,
    ...(definition.metadata.ends_turn_text === undefined
      ? {}
      : { ends_turn_text: definition.metadata.ends_turn_text }),
    ...(definition.metadata.batch_ends_turn === true ? { batch_ends_turn: true } : {}),
    deferred: definition.metadata.deferred ?? false,
    ...(definition.metadata.group === undefined ? {} : { group: definition.metadata.group }),
    ...(definition.metadata.input_sources === undefined
      ? {}
      : { input_sources: definition.metadata.input_sources }),
    host: { ...(definition.metadata as object) }
  }
  return Object.freeze({
    definition: erased,
    entry: (toJsonSchema: JsonSchemaConverter, displayTitle?: ToolDisplayTitle): ToolEntry => {
      const parameters =
        definition.parameterJsonSchema ??
        applyJsonSchemaConverter(toJsonSchema, definition.parameters)
      return {
        description: definition.description,
        parameters:
          displayTitle === undefined
            ? parameters
            : withToolDisplayTitleParameter(parameters, definition.name, displayTitle),
        meta
      }
    },
    execute: async (
      args: Readonly<Record<string, unknown>>,
      ctx: ToolContext<RunCtx>,
      options: ToolExecuteOptions<RunCtx, HostMeta> = {}
    ): Promise<Required<ToolResult>> => {
      const sent = ctx.approval?.edited?.arguments ?? args
      let validated = await definition.parameters["~standard"].validate(sent)
      if (validated.issues !== undefined) {
        const absent = validated.issues.reduce<unknown>((cur, issue) => {
          const path = (issue.path ?? []).map((s) => (typeof s === "object" ? s.key : s))
          return path.length === 0 ? cur : removeNullAt(cur, path)
        }, sent)
        if (absent !== sent) {
          const retried = await definition.parameters["~standard"].validate(absent)
          if (retried.issues === undefined) validated = retried
        }
      }
      if (validated.issues !== undefined) {
        const detail = validated.issues
          .map((issue) => {
            const path = (issue.path ?? [])
              .map((s) => String(typeof s === "object" && s !== null ? s.key : s))
              .join(".")
            return path.length > 0 ? `${path}: ${issue.message}` : issue.message
          })
          .join("; ")
        return normalizeToolResult({
          content: `The ${definition.name} tool was called with invalid arguments: ${detail || "the input does not match the schema"}. Rewrite the input so it satisfies the schema and retry the tool call.`,
          preview: "Invalid tool arguments",
          is_error: true,
          retryable: false,
          data: { outcome: INVALID_ARGUMENTS_OUTCOME }
        })
      }
      const input = validated.value
      const gate = options.gate ?? pauseUntilApproved
      options.phase?.("waiting")
      return gate(
        {
          definition: erased,
          input,
          ctx,
          decision:
            options.decision ??
            (definition.metadata.approval === TOOL_APPROVAL_POLICY.ask
              ? TOOL_APPROVAL_DECISION.ask
              : TOOL_APPROVAL_DECISION.approve)
        },
        async (callCtx) => {
          const refusal = await options.beforeExecute?.()
          if (refusal !== undefined) return normalizeToolResult(refusal)
          options.phase?.("executing")
          const raw = await definition.execute(input, callCtx)
          const value = typeof raw === "string" ? { result: raw } : raw
          if (typeof value !== "object" || value === null || typeof value.result !== "string")
            throw new TypeError("tool execute must return a string or a { result } object")
          return normalizeToolResult({
            content: value.result,
            preview: value.preview ?? value.result,
            ...(value.data === undefined ? {} : { data: value.data }),
            ...(value.host === undefined ? {} : { host: value.host }),
            ...(value.message_extras === undefined ? {} : { message_extras: value.message_extras }),
            ...(value.model_content === undefined ? {} : { model_content: value.model_content })
          })
        }
      )
    }
  })
}

const neverAborted = new AbortController().signal

export const createToolset = <RunCtx, HostMeta extends object = Record<never, never>>(
  tools: ReadonlyArray<Tool<RunCtx, HostMeta>>,
  options: CreateToolsetOptions<RunCtx, HostMeta>
): ((run: RunCtx) => Toolset) => {
  if (typeof options?.toJsonSchema !== "function")
    throw new TypeError("createToolset requires a toJsonSchema converter")
  const byName = new Map<string, Tool<RunCtx, HostMeta>>()
  for (const tool of tools) {
    if (byName.has(tool.definition.name))
      throw new TypeError(`createToolset received duplicate tool name: ${tool.definition.name}`)
    byName.set(tool.definition.name, tool)
  }
  const scrub = options.scrub
  const scrubResult = async (result: Required<ToolResult>): Promise<Required<ToolResult>> => {
    if (scrub === undefined) return result
    const [content, preview] = await Promise.all([scrub(result.content), scrub(result.preview)])
    const model_content = await Promise.all(
      result.model_content.map(async (b) => {
        if (b.type === CONTENT_BLOCK_TYPE.text) return { ...b, text: await scrub(b.text) }
        if (b.type === CONTENT_BLOCK_TYPE.context && typeof b.content === "string")
          return { ...b, content: await scrub(b.content) }
        return b
      })
    )
    return { ...result, content, preview, model_content }
  }
  const scrubFailure = async (failure: ToolExecutionError): Promise<ToolExecutionError> => {
    if (scrub === undefined) return failure
    const message = await scrub(failure.message)
    if (message === failure.message) return failure
    return new ToolExecutionError(message, {
      ...(failure.preview === undefined ? {} : { preview: failure.preview }),
      ...(failure.retryable === undefined ? {} : { retryable: failure.retryable }),
      ...(failure.diagnosticRef === undefined ? {} : { diagnosticRef: failure.diagnosticRef }),
      ...(failure.host === undefined ? {} : { host: failure.host })
    })
  }
  const scope = options.scope === undefined ? null : new Set(options.scope)
  const allEntries = tools.map((t) => t.entry(options.toJsonSchema, options.displayTitle))
  const entries = scope === null ? allEntries : allEntries.filter((e) => scope.has(e.meta.name))
  const metas = new Map(allEntries.map((e) => [e.meta.name, e.meta]))
  const entryNames = entries.map((e) => e.meta.name)
  const onExecuteError =
    options.onExecuteError ??
    ((error: unknown, request: ToolCallRequest) =>
      new ToolExecutionError(errorMessage(error), {
        diagnosticRef: `tool-call:${request.toolCallId}`,
        retryable: null
      }))
  const approvals = options.approvals

  return (run: RunCtx): Toolset => {
    const loaded = new Set<string>()
    const addLoaded = (names: ReadonlySet<string>): void => {
      for (const name of names) if (byName.has(name)) loaded.add(name)
    }
    return {
      ...(options.displayTitle === undefined ? {} : { displayTitle: options.displayTitle }),
      entries:
        approvals === undefined
          ? () => entries
          : async () => {
              const decisions = await approvals(run, entryNames)
              return entries.filter((e) => decisions[e.meta.name] !== TOOL_APPROVAL_DECISION.deny)
            },
      metadata: (name) => metas.get(name),
      loadedNames: () => new Set(loaded),
      load: addLoaded,
      seedLoadedNames: addLoaded,
      execute: async (request: ToolCallRequest): Promise<Required<ToolResult>> => {
        const tool = byName.get(request.name)
        if (tool === undefined)
          throw new ToolExecutionError(`Tool '${request.name}' does not exist in this toolset.`, {
            retryable: false
          })
        try {
          if (scope !== null && !scope.has(request.name)) {
            throw new ToolExecutionError(
              options.refusal?.(request.name, "scope") ??
                `Tool is outside this run's scope: ${request.name}`,
              { preview: "Tool out of scope", retryable: false }
            )
          }
          const approvalDecision =
            approvals === undefined
              ? undefined
              : ((await approvals(run, [request.name]))[request.name] ??
                TOOL_APPROVAL_DECISION.approve)
          if (approvalDecision === TOOL_APPROVAL_DECISION.deny) {
            throw new ToolExecutionError(
              options.refusal?.(request.name, "denied") ??
                `Tool denied by settings: ${request.name}`,
              { preview: "Not allowed here", retryable: false }
            )
          }
          return await scrubResult(
            await tool.execute(
              request.args,
              {
                toolCallId: request.toolCallId,
                signal: request.signal ?? neverAborted,
                ...(request.approval === undefined ? {} : { approval: request.approval }),
                run,
                messages: request.messages ?? [],
                ...(request.beforeExecute === undefined
                  ? {}
                  : { beforeExecute: request.beforeExecute }),
                ...(request.emit === undefined ? {} : { emit: request.emit })
              },
              {
                ...(approvalDecision === undefined ? {} : { decision: approvalDecision }),
                ...(options.approvalGate === undefined ? {} : { gate: options.approvalGate }),
                ...(request.beforeExecute === undefined
                  ? {}
                  : { beforeExecute: request.beforeExecute }),
                ...(request.phase === undefined ? {} : { phase: request.phase })
              }
            )
          )
        } catch (cause) {
          if (cause instanceof PauseRequested) throw cause
          if (cause instanceof ToolExecutionError) throw await scrubFailure(cause)
          throw await scrubFailure(onExecuteError(cause, request))
        }
      }
    }
  }
}
