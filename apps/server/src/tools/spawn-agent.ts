import {
  REASONING_EFFORT,
  ToolExecutionError,
  type ToolApprovalContext,
  type ToolResult
} from "@arden-hq/loop"
import { AGENT_MODE, type AgentMode, type ChatApprovalMode } from "@arden-hq/protocol/chat"
import { AgentModeSchema, PersistedChildAgentMetadataSchema } from "@arden-hq/protocol/effect/chat"
import { DECISION_WORD } from "@arden-hq/protocol/permissions"
import { INTERACTION_KIND, INTERACTION_SOURCE } from "@arden-hq/std/message-vocabulary"
import { isWithin } from "@arden-hq/std/paths"
import { Effect, Schema } from "effect"

import { ConversationArtifacts } from "../artifacts/conversation.js"
import { waivesRequirement } from "../execution/decide.js"
import { recordApplied } from "../execution/tool-effect.js"
import { ModelCatalog } from "../models/catalog.js"
import { ModelProviderService } from "../models/provider.js"
import { outputSchemaProblem } from "../models/structured-output.js"
import { JsonObjectSchema } from "../persistence/json.js"
import { PermissionRules } from "../persistence/permissions/rules.js"
import { RunQueries } from "../persistence/runs/queries.js"
import { sessionLineage } from "../persistence/sessions/lineage.js"
import { SessionQueries } from "../persistence/sessions/queries.js"
import { SessionStore } from "../persistence/sessions/store.js"
import { SpaceStore } from "../persistence/spaces/store.js"
import { STORE_REASON } from "../persistence/errors.js"
import { WorkStore } from "../persistence/work/store.js"
import { SPAWN_AGENT_TOOL } from "../persistence/tools/tool-roles.js"
import { DataRoot } from "../runtime/data-root.js"
import { RequiredAgentTools } from "../workflows/runtime/contract.js"
import type { CodeAgentWorkspace } from "../sessions/agent-mode.js"
import { chatHref, chatRefOf } from "../sessions/chat-href.js"
import {
  resolveLocalDirectory,
  sessionPathPolicy,
  type LocalPathServices
} from "../storage/local-paths.js"
import { appliedReceipt, chatTarget } from "./call-receipt.js"
import {
  defineServerTool,
  type ServerApprovalPrompt,
  type ServerTool,
  type ServerToolMetadataInput
} from "./define.js"
import { folderGrantFor, grantData, type FolderGrant } from "./folder-grant.js"
import type { ServerRunContext } from "./run-context.js"
import type { AgentToolModel } from "./tool-catalog.js"
import { toolFailure, toolFault, toolRefusal } from "./tool-failure.js"
import {
  approvalCard,
  nonEmptyField,
  optBool,
  optDesc,
  optStr,
  optTrim,
  params,
  runEffect,
  runTool,
  trimField,
  writeToolMeta
} from "./tool-kit.js"

const ParametersSchema = Schema.Struct({
  required_tools: optDesc(
    RequiredAgentTools,
    "Tool names the task requires. Arden checks the child's scope before starting it. Actions still need their usual permissions."
  ),
  output_schema: optDesc(
    JsonObjectSchema,
    "JSON Schema for the child's final answer. Set when code or another agent must consume JSON fields; uses native structured output. Omit for a prose answer; never rely on reply text merely prompted to look like JSON."
  ),
  task_ref: optDesc(
    Schema.NonEmptyString,
    "Optional existing Task's task_ref (the name in its link, arden:task/<task_ref>) to attach this attempt. Omit for one-off work; a worker does not require a Task."
  ),
  name: optTrim("A concise 3-7 word display name for this child agent's work.", 1, 80),
  task: trimField(
    "The child's complete brief, up to 20,000 characters. A fresh child sees only this, so put the whole brief here rather than pointing it at another chat.",
    1,
    20_000
  ),
  model: optTrim(
    "Optional exact model id from model_catalog for a fresh child. Omit it to run on your model with reasoning effort raised to at least high when supported; a forked child always keeps your model and effort.",
    1,
    512
  ),
  reasoning_effort: optTrim(
    "Optional reasoning effort for the selected model. Requires model.",
    1,
    128
  ),
  fork_context: optBool(
    "true starts the child from this conversation so far, so it already knows what you know and the task only says what to do next. Choose it when the work depends on what was said here and a brief would lose part of it. It is cheap because the child reuses this conversation's cache. Omit for a fresh child that sees only its task."
  ),
  mode: AgentModeSchema.annotate({
    description:
      "Research reads evidence without shell access; its Code Mode runs inline read-only scripts with blob, llm, decide, scratch, deliver, and research sub-agents. Code writes and tests in one Local folder with working_directory. Work handles other authorized actions with inherited permissions."
  }),
  working_directory: optStr(
    "Directory the code agent works in. Required when mode is code. A directory outside the Space's attached folders asks for approval unless this run uses Never ask.",
    1,
    4_096
  )
}).check(
  Schema.makeFilter((input) => {
    if (input.mode !== AGENT_MODE.code && input.working_directory !== undefined)
      return { path: ["working_directory"], issue: "is available only when mode is code" }
    if (input.reasoning_effort !== undefined && input.model === undefined)
      return { path: ["reasoning_effort"], issue: "requires model" }
    if (input.fork_context === true && input.model !== undefined)
      return {
        path: ["model"],
        issue: "is not allowed with fork_context; a forked child inherits the parent model"
      }
  })
)

const ResultSchema = Schema.Struct({
  content: Schema.String,
  preview: Schema.String,
  data: Schema.StructWithRest(Schema.Struct({ child_agent: PersistedChildAgentMetadataSchema }), [
    JsonObjectSchema
  ])
})

type SpawnAgentInput = (typeof ParametersSchema)["Type"]

export const checkAgentTools = async (
  run: Pick<ServerRunContext, "agentTools">,
  mode: AgentMode,
  required: ReadonlyArray<string> | undefined,
  model: AgentToolModel
): Promise<void> => {
  if (required === undefined || required.length === 0) return
  const available = await run.agentTools({ mode, required, model })
  const missing = required.filter((name) => !available.has(name))
  if (missing.length > 0)
    throw toolRefusal(
      `A ${mode} agent cannot use ${missing.join(", ")} here. Prepare the input yourself or choose a mode authorized for the task.`,
      "Required tools unavailable"
    )
}

interface ResolvedWorkspace {
  readonly workspace: CodeAgentWorkspace
  readonly expandsAccess: boolean
  readonly grant: FolderGrant | undefined
}

export const spawnFailure = (cause: unknown): ToolExecutionError =>
  cause instanceof ToolExecutionError
    ? new ToolExecutionError(cause.message, {
        preview: cause.preview ?? "Agent was not started",
        retryable: cause.retryable === true
      })
    : toolFault("The agent Session could not be started", "Agent was not started")

const validateRequestedModel = async (
  models: Pick<ModelCatalog["Service"], "catalog">,
  input: SpawnAgentInput,
  signal: AbortSignal
): Promise<void> => {
  if (input.model === undefined) return
  const catalog = await runEffect(models.catalog(), signal).catch((cause: unknown) => {
    if (signal.aborted) throw cause
    throw toolFault(
      "Could not check available models. Omit model to use the default: your model (with reasoning raised to at least high when supported).",
      "Model catalog unavailable"
    )
  })
  const definition = catalog.providers
    .flatMap((provider) => provider.models)
    .find((model) => model.id === input.model)
  if (definition === undefined)
    throw toolRefusal(
      `${input.model} is not in Arden's current model catalog. Call model_catalog for exact available IDs, or omit model to use the default.`,
      "Agent model unavailable"
    )
  if (
    input.reasoning_effort !== undefined &&
    !definition.reasoningEfforts.includes(input.reasoning_effort)
  )
    throw toolRefusal(
      `${input.model} does not support ${input.reasoning_effort} reasoning. Supported: ${definition.reasoningEfforts.join(", ") || "none"}.`,
      "Agent reasoning unavailable"
    )
}

const resolveWorkspace = async (
  services: LocalPathServices,
  input: SpawnAgentInput,
  ctx: { readonly run: ServerRunContext; readonly signal: AbortSignal }
): Promise<ResolvedWorkspace | null> => {
  if (input.mode !== AGENT_MODE.code) return null
  const policy = await sessionPathPolicy(services, {
    sessionId: ctx.run.sessionId,
    runId: ctx.run.runId,
    signal: ctx.signal
  })
  if (input.working_directory === undefined)
    throw toolRefusal(
      "A code agent needs working_directory: the folder it works in.",
      "Folder required"
    )
  const requested = await resolveLocalDirectory(
    input.working_directory,
    policy.cwd,
    policy.stateRoot,
    policy.pathRules
  )
  const attachedRoot = policy.localRoots.reduce<string | null>((selected, root) => {
    if (!isWithin(root, requested)) return selected
    return selected === null || isWithin(selected, root) ? root : selected
  }, null)
  if (attachedRoot !== null) {
    return {
      workspace: { root: attachedRoot, cwd: requested },
      expandsAccess: false,
      grant: undefined
    }
  }
  return {
    workspace: { root: requested, cwd: requested },
    expandsAccess: true,
    grant: await folderGrantFor(services, ctx, requested)
  }
}

const workspacePrompt = (resolved: ResolvedWorkspace): ServerApprovalPrompt =>
  approvalCard({
    preview: `${DECISION_WORD.allow} code-agent access to ${resolved.workspace.root}?`,
    title: "Allow this Local folder?",
    fields: [
      ["Local folder", resolved.workspace.root],
      resolved.workspace.cwd !== resolved.workspace.root && ["Starts in", resolved.workspace.cwd]
    ],
    body: {
      label: "Access",
      text: "This child can read and write inside the Local folder for this task."
    },
    data: {
      sandbox_root: resolved.workspace.root,
      working_directory: resolved.workspace.cwd,
      ...(resolved.grant === undefined ? {} : grantData(resolved.grant))
    }
  })

const SPAWN_METADATA = {
  effect: "arden_db",
  detached: true,
  scopes: ["agent_research", "agent_code"],
  code_mode: false,
  display_name: "Spawn Agent",
  kind: "agent",
  action: "execute",
  approval_preview: "Start a separate agent for this part of the work.",
  source: "_agents",
  changes_state: true,
  target: "reported",
  concurrency_group: "agent_spawn",
  destructive: false,
  approval_bypass: true
} satisfies ServerToolMetadataInput

const verifyApproval = (
  resolved: ResolvedWorkspace,
  approval: ToolApprovalContext | undefined,
  approvalMode: ChatApprovalMode
): void => {
  if (approval === undefined) {
    if (resolved.expandsAccess && !waivesRequirement(approvalMode, SPAWN_METADATA)) {
      throw toolRefusal(
        "This Local folder requires user approval.",
        "Local folder approval required"
      )
    }
    return
  }
  const data = approval.data
  if (
    data?.["sandbox_root"] !== resolved.workspace.root ||
    data?.["working_directory"] !== resolved.workspace.cwd
  ) {
    throw toolRefusal(
      "The Local folder changed after it was approved. Request approval again.",
      "Local folder changed"
    )
  }
}

const EFFORT_RANK: ReadonlyArray<string> = Object.values(REASONING_EFFORT)

const resolveChildReasoningEffort = async (
  services: {
    readonly runs: Pick<RunQueries["Service"], "get">
    readonly models: Pick<ModelCatalog["Service"], "catalog">
  },
  runId: string,
  signal: AbortSignal
): Promise<string | undefined> => {
  const parent = await runEffect(services.runs.get(runId), signal)
  if (parent === null || parent.modelId === null) return undefined
  const catalog = await runEffect(services.models.catalog(), signal).catch((cause: unknown) => {
    if (signal.aborted) throw cause
    return undefined
  })
  if (catalog === undefined) return undefined
  const definition = catalog.providers
    .flatMap((provider) => provider.models)
    .find((model) => model.id === parent.modelId)
  if (definition === undefined) return undefined
  const target = [REASONING_EFFORT.high, REASONING_EFFORT.medium].find((effort) =>
    definition.reasoningEfforts.includes(effort)
  )
  if (target === undefined) return undefined
  if (parent.reasoningEffort !== null) {
    const currentRank = EFFORT_RANK.indexOf(parent.reasoningEffort)
    if (currentRank === -1 || currentRank >= EFFORT_RANK.indexOf(target)) return undefined
  }
  return target
}

export const spawnAgentTools = Effect.gen(function* () {
  const services = {
    sessions: yield* SessionQueries,
    spaces: yield* SpaceStore,
    work: yield* WorkStore,
    runs: yield* RunQueries,
    artifacts: yield* ConversationArtifacts,
    models: yield* ModelCatalog,
    provider: yield* ModelProviderService,
    rules: yield* PermissionRules,
    dataDir: (yield* DataRoot).dir
  }
  const validateLaunch = async (
    input: SpawnAgentInput,
    ctx: { readonly run: ServerRunContext; readonly signal: AbortSignal }
  ): Promise<void> => {
    await validateRequestedModel(services.models, input, ctx.signal)
    await checkAgentTools(
      ctx.run,
      input.mode,
      input.required_tools,
      input.model ?? { from: "parent" }
    )
  }
  return [
    defineServerTool({
      name: SPAWN_AGENT_TOOL,
      summary: "Starts a separate agent to handle one part of the work.",
      discovery: "direct",
      description:
        "Start an independent child agent for one task: research for evidence-only work, code to write and test code in a Local folder, or work for other authorized actions. Research and code parents can spawn children only in their own mode, within the configured depth limit and inherited permissions. Returns immediately with the child's reference for agent_message; its completion is delivered here automatically at a model-step boundary while you work, or starts a continuation if you are idle. Load the work-coordination Skill before the first call. Do not claim its findings before that notification arrives.",
      parameters: Schema.toStandardSchemaV1(ParametersSchema),
      metadata: SPAWN_METADATA,
      approvalRequirement: async (input, ctx) => {
        await validateLaunch(input, ctx)
        const resolved = await resolveWorkspace(services, input, ctx)
        return resolved?.expandsAccess === true ? workspacePrompt(resolved) : undefined
      },
      approvalPrompt: async (input, ctx) => {
        const resolved = await resolveWorkspace(services, input, ctx)
        return resolved === null
          ? {
              preview:
                input.mode === AGENT_MODE.work ? "Start this worker?" : "Start this research agent?"
            }
          : workspacePrompt(resolved)
      },
      execute: async (input, ctx) => {
        await validateLaunch(input, ctx)
        const defaultReasoningEffort =
          input.model === undefined && input.fork_context !== true
            ? await resolveChildReasoningEffort(services, ctx.run.runId, ctx.signal)
            : undefined
        if (input.output_schema !== undefined) {
          const route = services.provider.current()
          const problem =
            route === undefined
              ? "No model provider is available for structured output"
              : outputSchemaProblem(input.output_schema, route.structuredOutputDialect)
          if (problem !== undefined) throw toolRefusal(problem, "Agent output schema unsupported")
        }
        const resolved = await resolveWorkspace(services, input, ctx)
        if (resolved !== null) verifyApproval(resolved, ctx.approval, ctx.run.approvalMode)
        const task =
          input.task_ref === undefined
            ? undefined
            : await runTool(
                services.work.get({ kind: "ref", taskRef: input.task_ref }),
                ctx.signal,
                (error) =>
                  error.reason === STORE_REASON.not_found
                    ? toolRefusal(`No Task has task_ref ${input.task_ref}`, "Task not found")
                    : toolFailure(error, "Task unavailable")
              )
        const shared = {
          toolCallId: ctx.toolCallId,
          arguments: input,
          task: input.task,
          ...(input.output_schema === undefined ? {} : { outputSchema: input.output_schema }),
          ...(task === undefined ? {} : { taskItemId: task.item_id }),
          ...(input.fork_context === true ? { forkHistory: ctx.messages } : {}),
          ...(input.model === undefined ? {} : { model: input.model }),
          ...(input.reasoning_effort === undefined
            ? {}
            : { reasoningEffort: input.reasoning_effort }),
          ...(defaultReasoningEffort === undefined ? {} : { defaultReasoningEffort }),
          ...(input.name === undefined ? {} : { name: input.name })
        }
        let raw: ToolResult
        try {
          if (input.mode === AGENT_MODE.code) {
            if (resolved === null) throw new Error("Code-agent workspace was not resolved")
            raw = await ctx.run.spawnAgent({
              ...shared,
              mode: "code",
              workspace: resolved.workspace,
              ...(input.working_directory === undefined
                ? {}
                : { requestedWorkingDirectory: input.working_directory })
            })
          } else {
            raw = await ctx.run.spawnAgent({ ...shared, mode: input.mode })
          }
        } catch (cause) {
          throw spawnFailure(cause)
        }
        const { host, ...spawned } = raw
        const decoded = await runEffect(
          Schema.decodeUnknownEffect(ResultSchema)(spawned, { onExcessProperty: "error" }).pipe(
            Effect.mapError(() =>
              toolRefusal(
                "The agent Session returned an invalid reference",
                "Agent was not started"
              )
            )
          )
        )
        return {
          result: decoded.content,
          preview: decoded.preview,
          data: decoded.data,
          ...(host === undefined ? {} : { host })
        }
      }
    })
  ] satisfies ReadonlyArray<ServerTool>
})

export const agentMessageTools = Effect.gen(function* () {
  const sessions = yield* SessionQueries
  const store = yield* SessionStore
  return [
    defineServerTool({
      name: "agent_message",
      summary: "Sends a note to another agent that is working for you.",
      discovery: "direct",
      description:
        "Send a correction, question, or follow-up to your parent, child, or another agent in this conversation's family; interim news for whoever waits on your run goes through tell. Use its exact session_ref or arden:session/ link. A running recipient receives it at a model-step boundary; an idle recipient starts a continuation unless wake is false. A parent woken by a child's message keeps the permissions its task already had. Sending does not interrupt a running tool or widen anyone's permissions. Do not send acknowledgments or repeat automatically delivered final results.",
      parameters: params({
        wake: optBool(
          "Default true: start a turn if idle. False: store for the next turn. Neither interrupts an active turn."
        ),
        session_ref: nonEmptyField(
          "Exact session_ref or arden:session/<session_ref> link from agent context or spawn_agent.",
          300
        ),
        message: trimField(
          "Self-contained information or follow-up within the existing authorized task.",
          1,
          20_000
        )
      }),
      metadata: writeToolMeta({
        effect: "arden_db",
        scopes: ["agent_research", "agent_code"],
        code_mode: false,
        display_name: "Message Agent",
        action: "execute",
        source: "_agents",
        approval_preview: "Send a note to another agent working for you.",
        concurrency_group: "agent_messages",
        destructive: false
      }),
      execute: async (input, ctx, effects) => {
        const fail = (msg: string) => Effect.fail(toolRefusal(msg))
        const result = await runEffect(
          Effect.gen(function* () {
            const [target] = yield* store.list({
              scope: "all",
              sessionRef: chatRefOf(input.session_ref),
              limit: 1
            })
            if (!target || target.sessionId === ctx.run.sessionId)
              return yield* fail("Choose another existing Session in this agent family.")
            const [sender, recipient] = yield* Effect.all(
              [
                sessionLineage(sessions, ctx.run.sessionId),
                sessionLineage(sessions, target.sessionId)
              ],
              { concurrency: "unbounded" }
            )
            if (sender.at(-1)?.sessionId !== recipient.at(-1)?.sessionId)
              return yield* fail(
                "This Session is outside your agent family. Use session_send_message for separately authorized cross-conversation work."
              )
            const [source, destination] = [sender[0], recipient[0]]
            if (!source || !destination) return yield* fail("Agent family identity is unavailable.")
            const [sourceSession] = yield* store.list({
              scope: "all",
              sessionRef: source.publicRef,
              limit: 1
            })
            if (!sourceSession) return yield* fail("Agent sender identity is unavailable.")
            return {
              target,
              source,
              sourceName: sourceSession.name?.trim() || source.publicRef,
              destination
            }
          }),
          ctx.signal
        )
        const targetLink = chatHref({ publicRef: result.destination.publicRef })
        const receipt = await recordApplied(
          effects,
          ctx.run.sendMessage({
            sessionId: result.target.sessionId,
            clientId: `agent-message:${ctx.run.runId}:${ctx.toolCallId}`,
            wake: input.wake ?? true,
            message: input.message,
            sender: {
              kind: INTERACTION_KIND.message,
              from: {
                source: INTERACTION_SOURCE.agent,
                id: result.source.publicRef,
                name: result.sourceName
              },
              to: { source: INTERACTION_SOURCE.agent, id: result.destination.publicRef },
              caused_by: { type: "tool_call", id: ctx.toolCallId }
            }
          })
        )
        return {
          result: `Sent to [${result.destination.publicRef}](${targetLink}). Stored for the recipient; this receipt does not confirm that it has read or applied the message.`,
          preview: "Agent message sent",
          data: { status: receipt.status, session_ref: result.destination.publicRef },
          host: appliedReceipt(
            ctx,
            chatTarget(
              result.destination,
              result.destination.name?.trim() || result.destination.publicRef
            )
          )
        }
      }
    })
  ] satisfies ReadonlyArray<ServerTool>
})
