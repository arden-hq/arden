import {
  createTool,
  ENDS_TURN_TEXT,
  PauseRequested,
  ToolExecutionError,
  toToolFailure,
  type StandardSchemaV1,
  type Tool,
  type ToolApprovalPrompt,
  type ToolContext,
  type ToolDefinition,
  type ToolResultOutput
} from "@arden-hq/loop"
import type { ApprovalPresentationDraft } from "../persistence/tools/approval-draft.js"
import {
  CHANGE_ENTRY_OUTCOME,
  TOOL_APPROVAL_ALTERNATIVE,
  ToolKindSchema
} from "@arden-hq/protocol/chat"
import { ToolDisplaySchema } from "@arden-hq/protocol/effect/tools"
import { Effect, Option, Predicate, Schema } from "effect"

import { LocalTargetSchema } from "../execution/local-target.js"
import type { ServerToolRun } from "../chat/runner-contract.js"
import type { ServerRunContext } from "./run-context.js"
import {
  executeEdited,
  makeApprovalEditor,
  type ApprovalEditor,
  type ServerApprovalEdits
} from "./approval-edits.js"
import { SCOPE_KEYS } from "../execution/policy.js"
import type { CallImpact } from "../execution/impact.js"
import {
  makeCallEffectLedger,
  MAX_CALL_TARGETS,
  TOOL_EFFECT,
  ToolEffectSchema,
  UNCONFIRMED_CHANGE_GUIDANCE,
  type CallEffectLedger,
  type CallEffects,
  type EffectTarget
} from "../execution/tool-effect.js"
import {
  mutationOperationId,
  mutationReceiptHost,
  readOperationReceipt,
  type MakeMutationReceiptInput
} from "../persistence/tools/mutation-receipt.js"

export const TOOL_REQUIREMENT = { boundary: "boundary" } as const
const opt = Schema.optionalKey

const ServerToolMetadataInputSchema = Schema.Struct({
  display_name: Schema.String,
  kind: ToolKindSchema,
  action: Schema.Literals(["read", "write", "execute"]),
  source: Schema.String,
  changes_state: Schema.Boolean,
  concurrency_group: Schema.NullOr(Schema.String),
  destructive: Schema.NullOr(Schema.Boolean),
  approval_preview: opt(Schema.String),
  default_approval: opt(Schema.Literals(["approve", "ask"])),
  policy_scope: opt(Schema.Literals(["internal", "external"])),
  permissions: opt(Schema.Array(Schema.String)),
  open_world: opt(Schema.Boolean),
  idempotent: opt(Schema.Boolean),
  internal_catalog: opt(Schema.Boolean),
  invocation_only: opt(Schema.Literal(true)),
  scopes: opt(Schema.Array(Schema.Literals(SCOPE_KEYS))),
  actor: opt(Schema.Literal("user_automation")),
  outcome: opt(Schema.Boolean),
  effect: ToolEffectSchema,
  unattended_scope: opt(Schema.Literals(SCOPE_KEYS)),
  private_scope: opt(Schema.Literals(SCOPE_KEYS)),
  code_mode: opt(Schema.Boolean),
  read_only_mode: opt(Schema.Literal("self_gated")),
  local_target: opt(LocalTargetSchema),
  presentation: opt(Schema.Literals(["work", "conversation", "status"])),
  display: opt(ToolDisplaySchema),
  background: opt(Schema.Boolean),
  foreground_budget_ms: opt(Schema.Number.check(Schema.isGreaterThanOrEqualTo(0))),
  detached: opt(Schema.Boolean),
  hosted: opt(Schema.Boolean),
  ends_turn: opt(
    Schema.Union([
      Schema.Boolean,
      Schema.Struct({
        argument: Schema.String,
        equals: Schema.Union([Schema.String, Schema.Boolean])
      })
    ])
  ),
  ends_turn_text: opt(Schema.Literals(Object.values(ENDS_TURN_TEXT))),
  batch_ends_turn: opt(Schema.Boolean),
  approval_bypass: opt(Schema.Boolean),
  requirement: opt(Schema.Literal(TOOL_REQUIREMENT.boundary)),
  always_ask: opt(Schema.Boolean),
  refuse_unattended: opt(Schema.Boolean),
  standing: opt(Schema.Literals(["always", "requirement"])),
  target: opt(Schema.Literal("reported")),
  draft: opt(Schema.Boolean)
}).check(
  Schema.makeFilter((metadata) =>
    metadata.invocation_only === true &&
    (!metadata.internal_catalog || metadata.changes_state || metadata.effect !== TOOL_EFFECT.none)
      ? [
          {
            path: ["invocation_only"],
            issue: "requires an internal protocol with no external effect"
          }
        ]
      : []
  )
)
export type ServerToolMetadataInput = typeof ServerToolMetadataInputSchema.Type
const decodeServerToolMetadataInput = Schema.decodeUnknownOption(ServerToolMetadataInputSchema, {
  onExcessProperty: "error"
})

type DefaultedKey =
  | "default_approval"
  | "policy_scope"
  | "permissions"
  | "open_world"
  | "idempotent"
  | "internal_catalog"
  | "scopes"
  | "outcome"
  | "code_mode"

export type ServerToolMetadata = Omit<ServerToolMetadataInput, DefaultedKey> &
  Required<Pick<ServerToolMetadataInput, DefaultedKey>>

export type ServerApprovalPrompt = ToolApprovalPrompt<ApprovalPresentationDraft>

export interface ServerToolDefinition<S extends StandardSchemaV1> extends Omit<
  ToolDefinition<S, ServerRunContext, ServerToolMetadataInput>,
  "approvalPrompt" | "approvalRequirement" | "execute"
> {
  readonly summary?: string
  readonly discovery?: ToolDiscovery
  readonly outputSchema?: Readonly<Record<string, unknown>>
  readonly execute: (
    input: StandardSchemaV1.InferOutput<S>,
    ctx: ToolContext<ServerRunContext>,
    effects: CallEffects
  ) => Promise<ToolResultOutput | string>
  readonly approvalPrompt?: (
    input: StandardSchemaV1.InferOutput<S>,
    ctx: ToolContext<ServerRunContext>
  ) => ServerApprovalPrompt | Promise<ServerApprovalPrompt>
  readonly enrichApprovalCard?: (
    input: StandardSchemaV1.InferOutput<S>,
    ctx: ToolContext<ServerRunContext>,
    prompt: ToolApprovalPrompt
  ) => ToolApprovalPrompt | Promise<ToolApprovalPrompt>
  readonly approvalRequirement?: (
    input: StandardSchemaV1.InferOutput<S>,
    ctx: ToolContext<ServerRunContext>
  ) => ServerApprovalPrompt | undefined | Promise<ServerApprovalPrompt | undefined>
  readonly approvalEdits?: ServerApprovalEdits<StandardSchemaV1.InferOutput<S>>
  readonly approvalDraft?: ServerToolDefinition<S>["execute"]
  readonly shellCommand?: (
    input: StandardSchemaV1.InferOutput<S>,
    ctx: ToolContext<ServerRunContext>
  ) => Promise<ShellCommand | undefined>
  readonly impact?: (
    input: StandardSchemaV1.InferOutput<S>,
    ctx: ToolContext<ServerRunContext>
  ) => CallImpact
  readonly site?: (input: StandardSchemaV1.InferOutput<S>) => string | undefined
}

export interface ShellCommand {
  readonly command: string
  readonly cwd: string | undefined
}

type ShellCommandOf = (
  input: unknown,
  ctx: ToolContext<ServerRunContext>
) => Promise<ShellCommand | undefined>

const SHELL_COMMANDS = new WeakMap<object, ShellCommandOf>()

type ImpactOf = (input: unknown, ctx: ToolContext<ServerRunContext>) => CallImpact

const IMPACTS = new WeakMap<object, ImpactOf>()

type SiteOf = (input: unknown) => string | undefined

const SITES = new WeakMap<object, SiteOf>()

export const siteOf = (definition: object): SiteOf | undefined => SITES.get(definition)

type EnrichApprovalCardOf = (
  input: unknown,
  ctx: ToolContext<ServerRunContext>,
  prompt: ToolApprovalPrompt
) => ToolApprovalPrompt | Promise<ToolApprovalPrompt>

const APPROVAL_CARD_ENRICHERS = new WeakMap<object, EnrichApprovalCardOf>()

export const approvalCardEnricherOf = (definition: object): EnrichApprovalCardOf | undefined =>
  APPROVAL_CARD_ENRICHERS.get(definition)

export const summaryOf = (definition: object): string | undefined =>
  "summary" in definition && typeof definition.summary === "string" ? definition.summary : undefined

export const DIRECT_TOOL = "direct"

export type ToolDiscovery = typeof DIRECT_TOOL | { readonly group: string; readonly core?: true }

const GROUP_NAME = /^(?!browser$)(?!mcp_)[a-z][a-z0-9_]*$/

const validDiscovery = (value: unknown): value is ToolDiscovery =>
  value === DIRECT_TOOL ||
  (Predicate.isObject(value) &&
    Object.keys(value).every((key) => key === "group" || key === "core") &&
    "group" in value &&
    typeof value.group === "string" &&
    GROUP_NAME.test(value.group) &&
    (!("core" in value) || value.core === true))

export const discoveryOf = (definition: object): ToolDiscovery | undefined =>
  "discovery" in definition && validDiscovery(definition.discovery)
    ? definition.discovery
    : undefined

export const isCoreTool = (definition: object): boolean => {
  const discovery = discoveryOf(definition)
  return discovery !== undefined && discovery !== DIRECT_TOOL && discovery.core === true
}

export const impactOf = (definition: object): ImpactOf | undefined => IMPACTS.get(definition)

export const shellCommandOf = (definition: object): ShellCommandOf | undefined =>
  SHELL_COMMANDS.get(definition)

export const draftToolOf = (definition: object | undefined): "email_draft" | undefined =>
  definition !== undefined &&
  "approvalDraft" in definition &&
  typeof definition.approvalDraft === "function"
    ? "email_draft"
    : undefined

export interface ServerTool extends Tool<ServerRunContext, ServerToolMetadataInput> {
  readonly meta: ServerToolMetadata
  readonly approvalEditor?: ApprovalEditor
}

export const defineServerTool = <S extends StandardSchemaV1>(
  definition: ServerToolDefinition<S>
): ServerTool => {
  const decoded = decodeServerToolMetadataInput(definition.metadata)
  if (Option.isNone(decoded)) {
    throw new Error(`Invalid server metadata for tool ${definition.name}`)
  }
  const metadata = decoded.value
  if (metadata.always_ask === true && definition.approvalPrompt === undefined) {
    throw new Error(`Tool ${definition.name} always asks but has no approvalPrompt`)
  }
  if (metadata.outcome === true && metadata.effect !== TOOL_EFFECT.runRecord) {
    throw new Error(`Outcome tool ${definition.name} must declare effect "run_record"`)
  }
  if (metadata.changes_state && metadata.effect === TOOL_EFFECT.none) {
    throw new Error(`Tool ${definition.name} changes state but declares no effect`)
  }
  if (metadata.changes_state && metadata.target === undefined) {
    throw new Error(`Tool ${definition.name} changes state but does not declare its target`)
  }
  if (definition.discovery !== undefined && !validDiscovery(definition.discovery)) {
    throw new Error(
      `Tool ${definition.name} has an invalid discovery: ${JSON.stringify(definition.discovery)}`
    )
  }
  const edits = definition.approvalEdits
  const draft = definition.approvalDraft
  const tool = createTool({
    ...definition,
    execute: (input, ctx) => {
      const named = new Set<string>()
      const linked = new Map<string, EffectTarget>()
      const ledger = makeCallEffectLedger((target, origin, answered) => {
        named.add(JSON.stringify([target.source, target.objectId]))
        if (target.href !== undefined && target.title !== undefined) linked.set(target.href, target)
        if (!answered && named.size > MAX_CALL_TARGETS)
          return Promise.reject(
            new ToolExecutionError(
              `One call can change at most ${MAX_CALL_TARGETS} objects; split it into smaller calls.`,
              { preview: "Not sent", retryable: false }
            )
          )
        const stored = ctx.run
          .declareEffectTarget({ toolCallId: ctx.toolCallId, target, origin })
          .catch((cause: unknown) => {
            Effect.runSync(
              Effect.logWarning("Could not record a call's target", {
                tool: definition.name,
                toolCallId: ctx.toolCallId,
                origin,
                cause
              })
            )
            throw cause
          })
        if (answered) return stored.catch(() => undefined)
        return stored.catch(() => {
          throw new ToolExecutionError("Could not record what this call is about to change.", {
            preview: "Not sent",
            retryable: true
          })
        })
      })
      const perform =
        ctx.approval?.alternative === TOOL_APPROVAL_ALTERNATIVE.draft ? draft : definition.execute
      if (perform === undefined)
        throw new ToolExecutionError("This call cannot be saved as a draft.", {
          preview: "No draft",
          retryable: false
        })
      const isDraft =
        metadata.draft === true || ctx.approval?.alternative === TOOL_APPROVAL_ALTERNATIVE.draft
      const executed = executeEdited(
        {
          ...definition,
          execute: (args, context) => perform(args, context, ledger)
        },
        input,
        ctx
      )
      const wrapped = metadata.changes_state ? withReceipt(executed, ledger, ctx, linked) : executed
      return isDraft ? markDraftOutput(wrapped) : wrapped
    }
  })
  if (definition.shellCommand !== undefined)
    SHELL_COMMANDS.set(tool.definition, definition.shellCommand)
  if (definition.impact !== undefined) IMPACTS.set(tool.definition, definition.impact)
  if (definition.site !== undefined) SITES.set(tool.definition, definition.site)
  if (definition.enrichApprovalCard !== undefined)
    APPROVAL_CARD_ENRICHERS.set(tool.definition, definition.enrichApprovalCard)
  return {
    ...tool,
    ...(edits === undefined
      ? {}
      : { approvalEditor: makeApprovalEditor(definition.parameters, edits) }),
    meta: {
      ...metadata,
      default_approval: metadata.default_approval ?? "approve",
      policy_scope: metadata.policy_scope ?? "internal",
      permissions: metadata.permissions ?? ["session"],
      open_world: metadata.open_world ?? false,
      idempotent: metadata.idempotent ?? true,
      internal_catalog: metadata.internal_catalog ?? false,
      scopes: metadata.scopes ?? [],
      outcome: metadata.outcome ?? false,
      code_mode: metadata.code_mode ?? true
    }
  }
}

const markDraftOutput = async (
  executed: Promise<ToolResultOutput | string>
): Promise<ToolResultOutput> => {
  const output = await executed
  const original = typeof output === "string" ? { result: output } : output
  return { ...original, host: { ...original.host, operation_draft: true } }
}

const withReceipt = async (
  executed: Promise<ToolResultOutput | string>,
  ledger: CallEffectLedger,
  ctx: ToolContext<ServerRunContext>,
  linked: ReadonlyMap<string, EffectTarget>
): Promise<ToolResultOutput> => {
  const identity = { runId: ctx.run.runId, toolCallId: ctx.toolCallId }
  const receipt = (outcome: MakeMutationReceiptInput["outcome"]) =>
    mutationReceiptHost({ identity, outcome, resource: { kind: "none" } })
  try {
    const output = await executed
    const original = typeof output === "string" ? { result: output } : output
    const sources = [...linked.entries()].slice(0, MAX_CALL_TARGETS).map(([href, target]) => ({
      provider: target.source,
      kind: "result",
      ref: href,
      title: target.title ?? href,
      href
    }))
    const value =
      sources.length === 0
        ? original
        : {
            ...original,
            result: `${original.result}\n\nResult links: ${JSON.stringify(sources)}`,
            data: {
              ...original.data,
              source_refs: [
                ...(Array.isArray(original.data?.source_refs) ? original.data.source_refs : []),
                ...sources
              ]
            },
            host: {
              ...original.host,
              source_refs: [
                ...(Array.isArray(original.host?.["source_refs"])
                  ? original.host["source_refs"]
                  : []),
                ...sources
              ]
            }
          }
    const supplied = readOperationReceipt(value.host, mutationOperationId(identity))
    const outcome = supplied?.outcome ?? ledger.outcome("succeeded").outcome
    const result =
      supplied === undefined ? { ...value, host: { ...value.host, ...receipt(outcome) } } : value
    if (outcome !== CHANGE_ENTRY_OUTCOME.unconfirmed) return result
    return {
      ...result,
      model_content: [
        ...(result.model_content ?? []),
        {
          type: "context",
          content_type: "unconfirmed_change",
          content: UNCONFIRMED_CHANGE_GUIDANCE
        }
      ]
    }
  } catch (cause) {
    if (cause instanceof PauseRequested || ctx.signal.aborted) throw cause
    const failure = toToolFailure(cause)
    if (failure instanceof PauseRequested) throw failure
    throw new ToolExecutionError(failure.message, {
      ...(failure.preview === undefined ? {} : { preview: failure.preview }),
      retryable: failure.retryable ?? (cause instanceof ToolExecutionError ? false : null),
      diagnosticRef: failure.diagnosticRef ?? `tool-call:${ctx.toolCallId}`,
      ...(failure.data === undefined ? {} : { data: failure.data }),
      host: { ...failure.host, ...receipt(ledger.outcome("threw").outcome) }
    })
  }
}

export interface ToolProvider {
  readonly catalog: () => ReadonlyArray<ServerTool>
  readonly forRun: (run: ServerToolRun) => ReadonlyArray<ServerTool>
  readonly revision?: () => string
}
