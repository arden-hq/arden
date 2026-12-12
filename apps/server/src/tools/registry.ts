import {
  createToolset,
  failedToolResult,
  ToolExecutionError,
  type ToolCallRequest,
  type ToolResult,
  type Toolset
} from "@arden-hq/loop"
import {
  PERMISSION_RULE_DECISION,
  PERMISSION_RULE_SUBJECT,
  SESSION_PERMISSION,
  type NewPermissionRule
} from "@arden-hq/protocol/permissions"
import type { ToolCatalogResponse, ToolDisplay } from "@arden-hq/protocol/tools"
import { Context, Effect, Layer, Option, Schema } from "effect"

import {
  ManagedOutputs,
  managedOutputHandle,
  readManagedOutputDescriptor,
  type ManagedOutputWriter
} from "../artifacts/managed-output/managed-output.js"
import { validateProcedureCall } from "../browser/procedures/service.js"
import { ServerConfig } from "../config/service.js"
import type { RunToolset, ServerToolRun } from "../chat/runner-contract.js"
import { APPROVAL_SOURCE } from "../execution/approval-source.js"
import { authorityScopes } from "../execution/authority.js"
import { RUN_CAPABILITY, type ToolScopeKey } from "../execution/policy.js"
import { readCommandViews, readJobShell, readRunRules, type RunRules } from "../execution/rules.js"
import { TOOL_DISPLAY_TITLE } from "../execution/tool-call-presentation.js"
import { withMiddleware, type ToolsetMiddleware } from "../execution/toolset-middleware.js"
import { canonicalRulePath } from "../fs/protected-paths.js"
import { parseMcpSource } from "../mcp/naming.js"
import { mcpServiceTitle } from "../mcp/transport.js"
import { meteredModelCall } from "../models/call-usage.js"
import { ModelCatalog } from "../models/catalog.js"
import { ModelProviderService } from "../models/provider.js"
import { StructuredCompletion } from "../models/structured-completion.js"
import { AutomationCatalog } from "../persistence/automations/catalog.js"
import { BrowserProcedureStore } from "../persistence/browser-procedures/store.js"
import { JsonObjectSchema } from "../persistence/json.js"
import { McpStore } from "../persistence/mcp/store.js"
import { ModelStore } from "../persistence/models/store.js"
import { ApprovalPolicyStore } from "../persistence/permissions/approval-policy.js"
import {
  PermissionRules,
  PermissionRulesError,
  wordsRuleText,
  type RuleDecision,
  type RuleSubject
} from "../persistence/permissions/rules.js"
import { PermissionStore } from "../persistence/permissions/store.js"
import { RunQueries } from "../persistence/runs/queries.js"
import { SessionLifecycleEvents } from "../persistence/sessions/events.js"
import { SessionQueries } from "../persistence/sessions/queries.js"
import { cleanApprovalDraft } from "../persistence/tools/approval-draft.js"
import { DeferredToolCalls } from "../persistence/tools/deferred.js"
import {
  ToolExecutionStore,
  type ApprovalAlternativeInput,
  type ApprovalEditsInput
} from "../persistence/tools/store.js"
import { ROLE_TOOLS } from "../persistence/tools/tool-roles.js"
import { TranscriptQueries } from "../persistence/transcript/queries.js"
import { UsageStore } from "../persistence/usage/store.js"
import { WorkStore } from "../persistence/work/store.js"
import { ResearchWorkspace } from "../research/workspace.js"
import { skillGuard } from "../skills/guard.js"
import { WorkflowHost } from "../workflows/host.js"
import type { ScriptHost } from "../workflows/runtime/contract.js"
import { makeApprovalGate } from "./approval-gate.js"
import { isHostedToolDenied, makeToolApprovalPolicy, reachOf, toolRule } from "./approval-policy.js"
import { canonicalSiteRuleTool } from "../execution/rules.js"
import { approvalReviewAuthority } from "./approval-review-authority.js"
import { makeApprovalReview } from "./approval-review.js"
import { makeCodeModeHost } from "./code-mode-host.js"
import { summaryOf, type ServerTool } from "./define.js"
import { makePermissionOffers } from "./permission-offer.js"
import { ONBOARDING_ONLY_TOOLS } from "./onboarding.js"
import {
  builtinTools,
  catalogEntry,
  makeExecutionProfile,
  toolProviders,
  type RuleNames,
  type ScopedToolsetOptions
} from "./registry-profile.js"
import { captureResearchSources } from "./research-capture.js"
import { compileWords, type CompiledWords } from "./rule-compile.js"
import {
  makeBrowserObservationRegistry,
  makeObservationRegistry,
  observedKey,
  type ObservationRegistry,
  type ServerRunContext
} from "./run-context.js"
import { COMMAND_TOOL } from "../persistence/permissions/command-policy.js"
import { projectCommandEntry } from "./command-input.js"
import { namedCommandGrant } from "./shell-policy.js"
import {
  applyToolCatalog,
  ownedToolNames,
  preloadToolNames,
  refusalText,
  treeToolNames,
  type ChatPreload
} from "./tool-catalog.js"
import { checkToolContract } from "./tool-contract.js"
import { toolRefusal } from "./tool-failure.js"
import { toolParametersJsonSchema } from "./tool-json-schema.js"
import { runEffect } from "./tool-kit.js"
import {
  isMcpSourceName,
  isMcpToolName,
  TOOL_PROFILE,
  toolAllowedByProfile,
  validateStaticToolProfile
} from "./tool-profile.js"
import { scopedRunToolNames, scopedToolNames } from "./tool-scopes.js"
import { vaultResultScrub } from "./vault.js"
import { makeWorkflowNodeRunner } from "./workflow-node-runner.js"

export class ServerToolRegistry extends Context.Service<
  ServerToolRegistry,
  {
    readonly catalog: () => Effect.Effect<ToolCatalogResponse>
    readonly ruleNames: () => Effect.Effect<RuleNames, PermissionRulesError>
    readonly settingsRuleSubjects: (
      subject: NewPermissionRule["subject"]
    ) => Effect.Effect<ReadonlyArray<RuleSubject>, PermissionRulesError>
    readonly compileWords: (input: {
      readonly text: string
      readonly decision?: RuleDecision
      readonly sessionId: string | null
    }) => Effect.Effect<CompiledWords, PermissionRulesError>
    readonly runToolset: (
      run: ServerToolRun,
      options?: Pick<ScopedToolsetOptions, "omitSkills" | "declareTree">
    ) => Effect.Effect<RunToolset>
    readonly workflowHost: (scope: ToolScopeKey, run: ServerToolRun) => ScriptHost
    readonly ownedTools: (scopes: ReadonlyArray<ToolScopeKey>) => ReadonlyArray<string>
    readonly preloadTools: (preload: ChatPreload) => ReadonlyArray<string>
    readonly applyApprovalEdits: ApprovalEditsInput["apply"]
    readonly offersApprovalDraft: ApprovalAlternativeInput["offeredBy"]
  }
>()("@arden-hq/server/tools/ServerToolRegistry") {
  static readonly layer = Layer.effect(
    ServerToolRegistry,
    Effect.gen(function* () {
      const models = yield* ModelStore
      const modelCatalog = yield* ModelCatalog
      const rules = yield* PermissionRules
      const policy = yield* ApprovalPolicyStore
      const transcript = yield* TranscriptQueries
      const runs = yield* RunQueries
      const sessionEvents = yield* SessionLifecycleEvents
      const sessions = yield* SessionQueries
      const automations = yield* AutomationCatalog
      const permissions = yield* PermissionStore
      const deferred = yield* DeferredToolCalls
      const executions = yield* ToolExecutionStore
      const structured = yield* StructuredCompletion
      const work = yield* WorkStore
      const mcpServers = yield* McpStore
      const modelProvider = yield* ModelProviderService
      const usageStore = yield* UsageStore
      const researchWorkspace = yield* ResearchWorkspace
      const outputs = yield* ManagedOutputs
      const procedureStore = yield* BrowserProcedureStore
      const config = yield* ServerConfig
      const approvalPolicy = makeToolApprovalPolicy({ policy, rules })
      const scrub = yield* vaultResultScrub
      const builtins = yield* builtinTools
      const missingRole = ROLE_TOOLS.find(
        (name) => !builtins.some((tool) => tool.definition.name === name)
      )
      if (missingRole !== undefined) {
        return yield* Effect.die(new Error(`Tool role names an unregistered tool: ${missingRole}`))
      }
      const providers = yield* toolProviders
      yield* checkToolContract([...builtins, ...providers[0].catalog()])
      const profile = config.toolProfile
      const profileError = validateStaticToolProfile(
        profile,
        [...builtins, ...providers[0].catalog()]
          .filter((tool) => !tool.meta.internal_catalog)
          .map((tool) => ({ name: tool.definition.name, source: tool.meta.source }))
      )
      if (profileError !== undefined) return yield* Effect.fail(profileError)
      const filterByProfile = (tools: ReadonlyArray<ServerTool>): ReadonlyArray<ServerTool> =>
        profile.kind === TOOL_PROFILE.all
          ? tools
          : tools.filter((tool) =>
              toolAllowedByProfile(profile, {
                name: tool.definition.name,
                source: tool.meta.source,
                internalCatalog: tool.meta.internal_catalog
              })
            )
      const visibleBuiltins = filterByProfile(builtins)
      const executionProfile = makeExecutionProfile(visibleBuiltins)
      const listMcpServers = () =>
        mcpServers.list().pipe(Effect.mapError(rulesError("Could not read the connectors")))
      const allTools = (): ReadonlyArray<ServerTool> =>
        filterByProfile([...builtins, ...providers.flatMap((provider) => provider.catalog())])
      const cardTool = (name: string): ServerTool | undefined =>
        allTools().find((tool) => tool.definition.name === name)
      const publicTools = () => allTools().filter((tool) => !tool.meta.internal_catalog)
      const serverOf = (tool: ServerTool): string | null =>
        parseMcpSource(tool.meta.source)?.serverName ?? null
      const rulesError = (message: string) => (cause: unknown) =>
        new PermissionRulesError({ operation: "list", reason: "storage", message, cause })
      const invalidRule = (message: string) =>
        new PermissionRulesError({ operation: "save", reason: "invalid", message })

      const ruleNames = Effect.fn("ServerToolRegistry.ruleNames")(function* () {
        const servers = yield* listMcpServers()
        const titles = new Map(servers.map((server) => [server.name, mcpServiceTitle(server)]))
        const tools = new Map(publicTools().map((tool) => [tool.definition.name, tool]))
        return {
          tool: (name) => {
            const tool = tools.get(name)
            if (tool === undefined) return undefined
            const server = serverOf(tool)
            return { title: toolTitle(tool, server), server }
          },
          connector: (server) => titles.get(server)
        } satisfies RuleNames
      })

      const settingsRuleSubjects = Effect.fn("ServerToolRegistry.settingsRuleSubjects")(function* (
        subject: NewPermissionRule["subject"]
      ): Effect.fn.Return<ReadonlyArray<RuleSubject>, PermissionRulesError> {
        switch (subject.kind) {
          case PERMISSION_RULE_SUBJECT.tool: {
            const tool = publicTools().find(
              (candidate) => candidate.definition.name === subject.tool
            )
            if (tool === undefined) return yield* invalidRule(`Unknown tool: ${subject.tool}`)
            if (tool.meta.always_ask === true)
              return yield* invalidRule("Arden always asks before this")
            return [{ kind: "tool", tool: subject.tool, server: serverOf(tool) }]
          }
          case PERMISSION_RULE_SUBJECT.connector:
            return [{ kind: "connector", server: subject.server }]
          case PERMISSION_RULE_SUBJECT.command: {
            const plan = yield* Effect.promise(() =>
              namedCommandGrant({ own: undefined, rules: [] }, subject.command)
            )
            const matched = plan.offer?.rules ?? []
            if (matched.length !== 1)
              return yield* invalidRule("Arden keeps one lasting rule for one command")
            return matched.map((rule) => ({
              kind: "command" as const,
              executable: rule.executable_path,
              argumentPrefix: rule.argument_prefix
            }))
          }
          case PERMISSION_RULE_SUBJECT.hostCommands:
            return [{ kind: "host_commands" }]
          case PERMISSION_RULE_SUBJECT.words:
            return [{ kind: "words", text: wordsRuleText(subject.text) }]
          case PERMISSION_RULE_SUBJECT.path: {
            const kept = yield* Effect.promise(() => canonicalRulePath(subject.path))
            if (kept === undefined) return yield* invalidRule("Pick a folder by its full path")
            return [{ kind: "path", path: kept, access: subject.access }]
          }
        }
      })

      const compileFor = Effect.fn("ServerToolRegistry.compileWords")(function* ({
        text,
        decision,
        sessionId
      }: {
        readonly text: string
        readonly decision?: RuleDecision
        readonly sessionId: string | null
      }): Effect.fn.Return<CompiledWords, PermissionRulesError> {
        const servers = yield* listMcpServers()
        return yield* compileWords({
          text,
          ...(decision === undefined ? {} : { decision }),
          sessionId,
          role: sessionId === null ? "helper" : { chat: sessionId },
          structured,
          tools: publicTools()
            .filter((tool) => tool.meta.always_ask !== true)
            .map((tool) => ({
              name: tool.definition.name,
              title: toolTitle(tool, serverOf(tool))
            })),
          connectors: servers.map((server) => ({
            name: server.name,
            title: mcpServiceTitle(server)
          })),
          subjects: settingsRuleSubjects
        })
      })

      const offers = makePermissionOffers({
        permissions,
        work,
        live: (run) =>
          runEffect(approvalPolicy.live({ runId: run.runId, authority: run.authority })),
        modeHolder: (run) => {
          const follows = run.authority.approval.follows
          if (follows.kind !== APPROVAL_SOURCE.chat) return Promise.resolve(undefined)
          return runEffect(
            Effect.gen(function* () {
              const permission = yield* policy.session(follows.session_id)
              if (permission.kind !== SESSION_PERMISSION.chat) return undefined
              const session = yield* sessions.loadHistoryHeader(follows.session_id)
              return {
                sessionId: follows.session_id,
                name: session?.name ?? "",
                mode: permission.approval_mode
              }
            })
          )
        },
        commandGrant: async (run, command) => {
          const views = await runEffect(readCommandViews(rules, run.authority))
          return {
            grant: await namedCommandGrant(views.run, command),
            system: await namedCommandGrant(views.system, command),
            alwaysAsk: views.alwaysAsk
          }
        },
        compileWords: (input) => runEffect(compileFor(input)),
        connectorTitles: () =>
          runEffect(
            mcpServers
              .list()
              .pipe(
                Effect.map(
                  (servers) =>
                    new Map(servers.map((server) => [server.name, mcpServiceTitle(server)]))
                )
              )
          )
      })

      const approvalReview = makeApprovalReview({
        structured,
        endings: (runId) => runEffect(policy.reviewEndings(runId)),
        record: (record) => runEffect(policy.recordReview(record)),
        authority: approvalReviewAuthority({ runs, sessions, transcript, automations, work }),
        source: (sessionId) => {
          const reviewer = modelProvider.current()?.approvalReview
          if (reviewer === undefined) return undefined
          return {
            modelId: reviewer.modelId,
            complete: (input) =>
              runEffect(
                meteredModelCall(
                  usageStore,
                  {
                    kind: "helper_review",
                    owner: { type: "session", sessionId },
                    modelId: reviewer.modelId
                  },
                  (onResponse) =>
                    Effect.tryPromise(async () => {
                      const response = await reviewer.complete(input)
                      onResponse(response)
                      return response
                    })
                ),
                input.signal
              )
          }
        }
      })

      const catalog = Effect.fn("ServerToolRegistry.catalog")(function* () {
        const [, mcp] = providers
        const external = new Set(mcp.catalog().map((tool) => tool.definition.name))
        const tools = publicTools()
        return {
          tools: tools.map((tool) =>
            catalogEntry(
              tool,
              external.has(tool.definition.name)
                ? tool.definition.description
                : (summaryOf(tool.definition) ?? "")
            )
          ),
          unlisted: unlistedToolDisplay(
            (name) => tools.find((tool) => tool.definition.name === name)?.meta.display
          )
        }
      })

      const observedState = (): Pick<ServerRunContext, "observations" | "browserObservations"> => ({
        observations: makeObservationRegistry(),
        browserObservations: makeBrowserObservationRegistry()
      })

      const bindTools = (
        scope: ToolScopeKey,
        options: ScopedToolsetOptions,
        run: ServerToolRun,
        observed: ReturnType<typeof observedState>
      ): { readonly toolset: RunToolset; readonly workflowHost: ScriptHost } => {
        const runTools = filterByProfile(providers.flatMap((provider) => provider.forRun(run)))
        const current = [...visibleBuiltins, ...runTools]
        const scopes = scopedToolNames(current)
        const omitTools = options.omitTools
        const rawScopeNames = scopedRunToolNames(
          current,
          scopes,
          scope,
          options.intersectScopes ?? [],
          { kind: "run", actor: run.authority.actor },
          options.shellByRules ?? false
        )
        const scopeNames =
          omitTools === undefined || omitTools.size === 0
            ? rawScopeNames
            : new Set([...rawScopeNames].filter((name) => !omitTools.has(name)))
        const byName = new Map(current.map((tool) => [tool.definition.name, tool]))
        const approvals = async (_run: unknown, names: ReadonlyArray<string>) =>
          runEffect(
            approvalPolicy.decisions({
              runId: run.runId,
              authority: run.authority,
              tools: names.flatMap((name) => byName.get(name) ?? []),
              scopeNames: scopes
            })
          )
        const approvalGate = makeApprovalGate({
          review: approvalReview,
          policy: {
            live: (current) => runEffect(approvalPolicy.live(current)),
            defer: ({ run: current, toolCallId, name, args, changesState, prompt }) =>
              runEffect(
                Effect.gen(function* () {
                  const decoded = Schema.decodeUnknownOption(JsonObjectSchema)(args)
                  if (Option.isNone(decoded))
                    return yield* Effect.die(new Error(`${name} arguments are not JSON`))
                  const presentation = cleanApprovalDraft(prompt.presentation)
                  return yield* deferred.defer({
                    call: {
                      runId: current.runId,
                      sessionId: current.sessionId,
                      toolCallId,
                      toolName: name,
                      arguments: decoded.value,
                      changesState,
                      data: prompt.data
                    },
                    prompt: {
                      ...(prompt.preview === undefined ? {} : { preview: prompt.preview }),
                      ...(prompt.diff === undefined ? {} : { diff: prompt.diff }),
                      ...(prompt.data === undefined ? {} : { data: prompt.data }),
                      ...(presentation === undefined ? {} : { presentation })
                    }
                  })
                })
              ),
            offer: async ({ run: current, toolCallId, name, site }) => {
              const targetName = site === undefined ? name : canonicalSiteRuleTool(name)
              const tool = byName.get(targetName)
              if (tool === undefined) return
              await offers
                .offer({
                  run: current,
                  toolCallId,
                  request:
                    site === undefined
                      ? { kind: "tool", tool: name, decision: "approve" }
                      : { kind: "site", tool: targetName, origin: site },
                  tools: [tool],
                  source: { kind: "approvals" }
                })
                .catch((cause: unknown) =>
                  runEffect(Effect.logWarning("Permission offer failed", { tool: name, cause }))
                )
            },
            refusals: ({ run: current, name }) =>
              runEffect(policy.refusedCalls({ runId: current.runId, toolName: name })),
            planned: (call) => runEffect(executions.admitPlanned(call)),
            reach: ({ run: current, name, live }) => {
              const tool = byName.get(name)
              return tool === undefined
                ? { available: false, unattended_scope: false }
                : reachOf({ authority: current.authority, live, tool, scopeNames: scopes })
            }
          }
        })
        let bound: Toolset | undefined
        const codeMode = makeCodeModeHost({
          run,
          tools: current,
          scope: scopeNames,
          toolset: () => bound,
          browserObservations: observed.browserObservations,
          hydrateResult: (result) =>
            outputs.hydrateToolResult({ sessionId: run.sessionId, result }),
          deniedTools: async () => {
            const runRules = await runEffect(readRunRules(rules, run.authority))
            return new Set(
              current
                .filter(
                  (tool) =>
                    toolRule({ rules: runRules }, tool.definition) ===
                    PERMISSION_RULE_DECISION.never
                )
                .map((tool) => tool.definition.name)
            )
          },
          validateCall: (request) =>
            validateProcedureCall(procedureStore, run.runId, request, observed.browserObservations)
        })
        const nodes = makeWorkflowNodeRunner({
          tools: current,
          toolset: () => bound,
          scope: scopeNames,
          executionProfile: executionProfile(runTools),
          run,
          runs,
          transcript,
          sessionEvents,
          models,
          catalog: modelCatalog
        })
        const scriptHost: ScriptHost = {
          ...nodes,
          agent: async (request, observer) => {
            if (
              (await runEffect(procedureStore.scope(run.runId, request.parentToolCallId))) !==
              undefined
            )
              throw toolRefusal(
                "A saved browser procedure cannot start agents.",
                "Browser steps only"
              )
            return nodes.agent(request, observer)
          },
          tool: codeMode.call,
          changesState: codeMode.changesState,
          describe: codeMode.describe,
          search: codeMode.search,
          list: codeMode.list,
          concurrencyGroup: codeMode.concurrencyGroup
        }
        const runScopeKeys = [scope, ...(options.intersectScopes ?? [])]
        const visibility = toolVisibility(current, scopeNames, () =>
          runEffect(readRunRules(rules, run.authority))
        )
        const localTools = visibility.localTools
        const coreToolset = createToolset(current, {
          toJsonSchema: toolParametersJsonSchema,
          approvals,
          approvalGate,
          displayTitle: TOOL_DISPLAY_TITLE,
          scrub,
          scope: scopeNames,
          refusal: refusalText(run.authority)
        })({
          ...run,
          ...observed,
          localTools,
          mayUseBrowserTab: async (tabRef, toolCallId) => {
            const owner = await runEffect(procedureStore.tabOwner(tabRef))
            if (owner === undefined) return true
            if (owner.runId !== run.runId || toolCallId === undefined) return false
            return runEffect(
              executions.descends({ runId: run.runId, toolCallId }, owner.parentToolCallId)
            )
          },
          codeMode,
          scriptHost,
          scriptHostFor: (other) => bindTools(scope, options, other, observedState()).workflowHost,
          offerPermission: ({ toolCallId, request }) =>
            offers.offer({ run, toolCallId, request, tools: current, source: { kind: "message" } }),
          readPermissions: () => offers.read(run, current)
        })
        bound = withMiddleware(coreToolset, [
          localizeOutputs({
            outputs,
            localTools,
            observations: observed.observations,
            sessionId: run.sessionId,
            onResult: codeMode.captureResult
          }),
          ...(scope === RUN_CAPABILITY.agentResearch
            ? [
                captureResearchSources({
                  run,
                  tools: current,
                  sessions,
                  workspace: researchWorkspace
                })
              ]
            : [])
        ])
        const guarded = withMiddleware(bound, [
          skillGuard(options.omitSkills === undefined ? {} : { omit: new Set(options.omitSkills) })
        ])
        const catalogScopes = options.declareTree === true ? (["all"] as const) : runScopeKeys
        const declared = (hiddenLocal: ReadonlySet<string>) =>
          options.declareTree === true
            ? Promise.resolve(
                (() => {
                  const names = treeToolNames(current, scopes, runScopeKeys, hiddenLocal)
                  return current
                    .filter(
                      (tool) =>
                        names.has(tool.definition.name) &&
                        !(omitTools?.has(tool.definition.name) ?? false)
                    )
                    .map((tool) => tool.entry(toolParametersJsonSchema, TOOL_DISPLAY_TITLE))
                })()
              )
            : Promise.resolve(guarded.entries())
        return {
          toolset: {
            ...guarded,
            ...(options.declareTree === true ? { runScope: scopeNames } : {}),
            entries: async () => {
              const { hiddenLocal, hiddenHosted, tools } = await visibility.catalog()
              const entries = await declared(hiddenLocal)
              const allowed = entries.filter(
                (entry) => !hiddenLocal.has(entry.meta.name) && !hiddenHosted.has(entry.meta.name)
              )
              return applyToolCatalog(allowed, { scopes: catalogScopes, tools: byName }).map(
                (entry) =>
                  entry.meta.name === COMMAND_TOOL ? projectCommandEntry(entry, tools) : entry
              )
            }
          },
          workflowHost: scriptHost
        }
      }

      const profileAllowsMcp =
        profile.kind !== TOOL_PROFILE.only ||
        profile.sources.some(isMcpSourceName) ||
        profile.tools.some(isMcpToolName)

      const toolsRevision = () =>
        profileAllowsMcp ? providers.map((provider) => provider.revision?.() ?? "").join("\n") : ""

      const bindRun =
        (scope: ToolScopeKey, options: ScopedToolsetOptions = {}) =>
        (run: ServerToolRun): RunToolset => {
          const observed = observedState()
          const revision = toolsRevision()
          return liveToolset({
            revision: toolsRevision,
            build: () => bindTools(scope, options, run, observed).toolset,
            initial: { revision, toolset: bindTools(scope, options, run, observed).toolset },
            onBuildFailure: (cause) =>
              void runEffect(
                Effect.logWarning("A running chat kept its tools: the new tool list failed", {
                  runId: run.runId,
                  cause
                })
              )
          })
        }

      return ServerToolRegistry.of(
        Object.freeze({
          catalog,
          ruleNames,
          settingsRuleSubjects,
          compileWords: compileFor,
          runToolset: Effect.fn("ServerToolRegistry.runToolset")(function* (run, options = {}) {
            const [scope, ...intersectScopes] = authorityScopes(run.authority)
            const shellByRules = yield* readJobShell(rules, run.authority)
            return bindRun(scope, { ...options, intersectScopes, shellByRules })(run)
          }),
          workflowHost: (scope, run) =>
            bindTools(scope, { omitTools: ONBOARDING_ONLY_TOOLS }, run, observedState())
              .workflowHost,
          ownedTools: (scopes) => ownedToolNames(visibleBuiltins, scopes),
          preloadTools: (preload) => preloadToolNames(visibleBuiltins, preload),
          applyApprovalEdits: ({ toolName, requested, patch }) => {
            const editor = cardTool(toolName)?.approvalEditor
            return editor === undefined
              ? { _tag: "Refused", reason: "This tool takes no edits on its approval card" }
              : editor.apply(requested, patch)
          },
          offersApprovalDraft: (toolName) => cardTool(toolName)?.offersDraft === true
        })
      )
    })
  )
}

export const RegistryWorkflowHost = Layer.effect(
  WorkflowHost,
  Effect.gen(function* () {
    const registry = yield* ServerToolRegistry
    return WorkflowHost.of({ forRun: (run) => registry.workflowHost("all", run) })
  })
)

const UNLISTED_TOOL_DISPLAY: Readonly<Record<string, ToolDisplay>> = {
  no_reply: [{ fact: "trail", value: "hidden" }],
  automation_blocked: [{ fact: "row", value: "blocked" }],
  load_tools: [{ fact: "result", value: "tool_list" }],
  tool_search: [{ fact: "result", value: "tool_list" }]
}

const unlistedToolDisplay = (
  displayOf: (name: string) => ToolDisplay | undefined
): Readonly<Record<string, ToolDisplay>> => ({
  ...UNLISTED_TOOL_DISPLAY,
  bash: displayOf("exec_command") ?? []
})

const toolTitle = (tool: ServerTool, server: string | null): string => {
  const name = tool.meta.display_name
  const suffix = server === null ? "" : ` (${server})`
  return suffix !== "" && name.endsWith(suffix)
    ? name.slice(0, -suffix.length).replace(/[_-]+/gu, " ").trim()
    : name
}

const liveToolset = (options: {
  readonly revision: () => string
  readonly build: () => RunToolset
  readonly initial: { readonly revision: string; readonly toolset: RunToolset }
  readonly onBuildFailure?: (cause: unknown) => void
}): RunToolset => {
  let built = options.initial
  let rebuilding: Promise<Toolset> | undefined
  let failedRevision: string | undefined
  const seed = (toolset: Toolset, names: ReadonlySet<string>) =>
    toolset.seedLoadedNames === undefined ? toolset.load(names) : toolset.seedLoadedNames(names)
  const rebuild = async (revision: string): Promise<Toolset> => {
    let toolset: Toolset
    try {
      toolset = options.build()
    } catch (cause) {
      failedRevision = revision
      options.onBuildFailure?.(cause)
      return built.toolset
    }
    const loaded = await built.toolset.loadedNames()
    if (loaded.size > 0) await seed(toolset, loaded)
    built = { revision, toolset }
    return toolset
  }
  const current = (): Toolset | Promise<Toolset> => {
    if (rebuilding !== undefined) return rebuilding
    const revision = options.revision()
    if (revision === built.revision || revision === failedRevision) return built.toolset
    rebuilding = rebuild(revision).finally(() => {
      rebuilding = undefined
    })
    return rebuilding
  }
  const { displayTitle } = built.toolset
  return {
    ...(displayTitle === undefined ? {} : { displayTitle }),
    ...(built.toolset.runScope === undefined ? {} : { runScope: built.toolset.runScope }),
    entries: async () => (await current()).entries(),
    metadata: async (name) => (await current()).metadata?.(name),
    loadedNames: async () => (await current()).loadedNames(),
    load: async (names) => (await current()).load(names),
    seedLoadedNames: async (names) => void (await seed(await current(), names)),
    execute: async (request: ToolCallRequest) => (await current()).execute(request),
    decorateResult: (request: ToolCallRequest, result: ToolResult) =>
      built.toolset.decorateResult?.(request, result) ?? result
  }
}

const toolVisibility = (
  current: ReadonlyArray<ServerTool>,
  scope: ReadonlySet<string>,
  readRules: () => Promise<RunRules>
) => {
  const hosted = current.filter((tool) => tool.meta.hosted === true)
  const local = (rules: RunRules) => {
    const hiddenLocal = new Set<string>()
    const tools = new Set<string>()
    for (const tool of current) {
      if (tool.meta.hosted === true) continue
      const { name } = tool.definition
      if (toolRule({ rules }, tool.definition) === PERMISSION_RULE_DECISION.never)
        hiddenLocal.add(name)
      else if (scope.has(name)) tools.add(name)
    }
    return { hiddenLocal, tools }
  }
  let cached: Promise<ReturnType<typeof local>> | undefined
  const readLocal = (rules?: Promise<RunRules>) => {
    if (cached !== undefined) return cached
    const pending = (rules ?? readRules()).then(local)
    cached = pending
    void pending.catch(() => {
      if (cached === pending) cached = undefined
    })
    return pending
  }
  return {
    localTools: async () => (await readLocal()).tools,
    catalog: async () => {
      if (hosted.length === 0) return { ...(await readLocal()), hiddenHosted: new Set<string>() }
      const pending = readRules()
      const [visible, rules] = await Promise.all([readLocal(pending), pending])
      const hiddenHosted = new Set(
        hosted
          .filter((tool) => isHostedToolDenied({ rules }, tool))
          .map((tool) => tool.definition.name)
      )
      return { ...visible, hiddenHosted }
    }
  }
}

export const localizeOutputs = (options: {
  readonly outputs: Pick<ManagedOutputWriter, "localizeToolResult">
  readonly localTools?: ServerRunContext["localTools"]
  readonly observations?: ObservationRegistry
  readonly sessionId: string
  readonly onResult?: (request: ToolCallRequest, result: ToolResult) => void
}): ToolsetMiddleware => {
  const localize = async (request: ToolCallRequest, result: ToolResult): Promise<ToolResult> => {
    const tools = await options.localTools?.()
    const useCommand =
      (request.name === COMMAND_TOOL || request.name === "write_stdin") &&
      tools?.has(COMMAND_TOOL) &&
      !tools.has("file_read")
    const localized = await options.outputs.localizeToolResult({
      sessionId: options.sessionId,
      ...(tools === undefined || tools.has("file_read")
        ? {}
        : { reader: useCommand ? COMMAND_TOOL : null }),
      result,
      source: { kind: "tool", name: request.name, call_id: request.toolCallId }
    })
    if (useCommand && localized !== result) {
      const descriptor = readManagedOutputDescriptor(localized.host?.["managed_output"])
      if (descriptor !== null)
        options.observations?.observe(
          observedKey.commandOutput(managedOutputHandle(descriptor)),
          descriptor.ref
        )
    }
    return localized
  }
  return {
    execute: async (request, next) => {
      let result: ToolResult
      try {
        result = await next(request)
      } catch (cause) {
        if (!(cause instanceof ToolExecutionError)) throw cause
        const failure = failedToolResult(cause)
        const localized = await localize(request, failure)
        if (localized === failure) throw cause
        return localized
      }
      options.onResult?.(request, result)
      return localize(request, result)
    }
  }
}
