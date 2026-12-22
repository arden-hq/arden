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
import { AGENT_MODE } from "@arden-hq/protocol/chat"
import type { ToolCatalogResponse, ToolDisplay } from "@arden-hq/protocol/tools"
import { Context, Effect, Layer } from "effect"

import {
  ManagedOutputs,
  managedOutputHandle,
  readManagedOutputDescriptor,
  type ManagedOutputWriter
} from "../artifacts/managed-output/managed-output.js"
import { validateProcedureCall } from "../browser/procedures/service.js"
import { ServerConfig } from "../config/service.js"
import type { ServerToolRun, StageAgentContext } from "../chat/runner-contract.js"
import { APPROVAL_SOURCE } from "../execution/approval-source.js"
import { ACTOR, authorityScopes } from "../execution/authority.js"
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
import { deferApproval } from "./defer-approval.js"
import { McpStore } from "../persistence/mcp/store.js"
import { ModelStore } from "../persistence/models/store.js"
import { ApprovalPolicyStore } from "../persistence/permissions/approval-policy.js"
import {
  PermissionRules,
  PermissionRulesError,
  wordsRuleText,
  type RuleSubject
} from "../persistence/permissions/rules.js"
import { PermissionStore } from "../persistence/permissions/store.js"
import { RunQueries } from "../persistence/runs/queries.js"
import { ScriptJournal } from "../persistence/scripts/journal.js"
import { SessionLifecycleEvents } from "../persistence/sessions/events.js"
import { SessionQueries } from "../persistence/sessions/queries.js"
import { DeferredToolCalls } from "../persistence/tools/deferred.js"
import {
  ToolExecutionStore,
  type ApprovalAlternativeInput,
  type ApprovalEditsInput
} from "../persistence/tools/store.js"
import { CODE_MODE_TOOL, ROLE_TOOLS, RUN_ACTION_TOOL } from "../persistence/tools/tool-roles.js"
import { TranscriptQueries } from "../persistence/transcript/queries.js"
import { UsageStore } from "../persistence/usage/store.js"
import { WorkStore } from "../persistence/work/store.js"
import { ResearchWorkspace } from "../research/workspace.js"
import { skillGuard } from "../skills/guard.js"
import { WorkflowHost } from "../workflows/host.js"
import type { ScriptHost } from "../workflows/runtime/contract.js"
import { makeApprovalGate } from "./approval-gate.js"
import { isHostedToolDenied, makeToolApprovalPolicy, reachOf, toolRule } from "./approval-policy.js"
import { readOnlyAccess } from "../execution/decide.js"
import { toolFacts } from "./approval-decision.js"
import { canonicalSiteRuleTool } from "../execution/rules.js"
import { approvalReviewAuthority } from "./approval-review-authority.js"
import { makeApprovalReview } from "./approval-review.js"
import { makeCodeModeHost } from "./code-mode-host.js"
import { ContextVmStore } from "../persistence/context-vm/store.js"
import { makeScriptRlmHost, stageSharedOutputs } from "./code-mode-rlm.js"
import { draftToolOf, summaryOf, type ServerTool } from "./define.js"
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
import { makeActionHost } from "./action-host.js"
import {
  inToolCatalog,
  makeAgentToolCatalog,
  reachToolEntries,
  refusalText,
  TOOL_REACH,
  toolReach
} from "./tool-catalog.js"
import { makeCodeModeSdk } from "./code-mode-sdk.js"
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

import { GoogleConnections } from "../google/service.js"
import { MailStore } from "../persistence/mail/store.js"
import { mailAccessFor, type MailAccessLookup } from "./mail-access.js"

export class ServerToolRegistry extends Context.Service<
  ServerToolRegistry,
  {
    readonly catalog: () => Effect.Effect<ToolCatalogResponse>
    readonly ruleNames: () => Effect.Effect<RuleNames, PermissionRulesError>
    readonly settingsRuleSubjects: (
      subject: NewPermissionRule["subject"]
    ) => Effect.Effect<ReadonlyArray<RuleSubject>, PermissionRulesError>
    readonly mailAccess: MailAccessLookup
    readonly runToolset: (
      run: ServerToolRun,
      options?: Pick<ScopedToolsetOptions, "omitSkills" | "omitTools">
    ) => Effect.Effect<Toolset>
    readonly workflowHost: (scope: ToolScopeKey, run: ServerToolRun) => ScriptHost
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
      const journal = yield* ScriptJournal
      const google = yield* GoogleConnections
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
      const contextVm = yield* ContextVmStore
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
      const visibleBuiltins = filterByProfile(builtins).filter(
        (tool) => config.userFacing || tool.definition.name !== "email_compose"
      )
      const executionProfile = makeExecutionProfile(visibleBuiltins)
      const listMcpServers = () =>
        mcpServers.list().pipe(Effect.mapError(rulesError("Could not read the connectors")))
      const allTools = (): ReadonlyArray<ServerTool> => [
        ...visibleBuiltins,
        ...filterByProfile(providers.flatMap((provider) => provider.catalog()))
      ]
      const mailAccess = mailAccessFor({
        policy: approvalPolicy,
        runs,
        google,
        drafts: yield* MailStore,
        tools: allTools
      })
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
            const facts = toolFacts(tool.definition)
            return {
              title: toolTitle(tool, server),
              server,
              readOnly: readOnlyAccess(facts),
              alwaysAsk: facts.always_ask,
              standing: facts.standing === "always"
            }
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
      ): { readonly toolset: Toolset; readonly workflowHost: ScriptHost } => {
        const runTools = filterByProfile(providers.flatMap((provider) => provider.forRun(run)))
        const current = [...visibleBuiltins, ...runTools]
        const scopes = scopedToolNames(current)
        const omitTools = options.omitTools
        const rawScopeNames = scopedRunToolNames(
          current,
          scopes,
          scope,
          options.intersectScopes ?? [],
          run.authority.actor,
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
            defer: deferApproval(deferred),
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
        const visibility = toolVisibility(current, scopeNames, () =>
          runEffect(readRunRules(rules, run.authority))
        )
        const { agentTools, agentModes } = makeAgentToolCatalog({
          run,
          tools: byName,
          scopeNames: scopes,
          omitTools,
          deniedTools: visibility.deniedTools,
          provider: () => modelProvider.current()?.provider,
          parent: async () => (await runEffect(runs.get(run.runId)))?.modelId,
          background: async () =>
            (await runEffect(models.snapshot())).effective.roles.background.modelId
        })
        const runScopeKeys = [scope, ...(options.intersectScopes ?? [])]
        const actor = run.authority.actor
        const readOnlyCodeMode =
          runScopeKeys.includes(RUN_CAPABILITY.agentResearch) ||
          (actor.kind === ACTOR.agent && actor.mode === AGENT_MODE.research)
        const sdk = makeCodeModeSdk(current)
        const codeMode = makeCodeModeHost({
          run,
          sdk,
          readOnly: readOnlyCodeMode,
          agentModes,
          tools: current,
          scope: scopeNames,
          toolset: () => bound,
          browserObservations: observed.browserObservations,
          hydrateResult: (result) =>
            outputs.hydrateToolResult({ sessionId: run.sessionId, result }),
          deniedTools: visibility.deniedTools,
          projectEntry: async (entry) =>
            entry.meta.name === COMMAND_TOOL
              ? projectCommandEntry(entry, await visibility.localTools())
              : entry,
          validateCall: (request) =>
            validateProcedureCall(procedureStore, run.runId, request, observed.browserObservations)
        })
        const actions = makeActionHost({
          run,
          actions: current.filter(
            (tool) =>
              scopeNames.has(tool.definition.name) &&
              inToolCatalog(tool) &&
              toolReach(tool, { scope, readOnly: readOnlyCodeMode }) === TOOL_REACH.action
          ),
          deniedTools: visibility.deniedTools,
          toolset: () => bound,
          browserObservations: observed.browserObservations
        })
        const sharedSpawns = new Map<string, StageAgentContext>()
        const nodes = makeWorkflowNodeRunner({
          executeSharedSpawn: async (request, refs) => {
            if (sharedSpawns.has(request.toolCallId))
              throw new Error("The workflow child is already being prepared")
            if (bound === undefined) throw new Error("The workflow toolset is unavailable")
            sharedSpawns.set(
              request.toolCallId,
              stageSharedOutputs({
                outputs,
                parentSessionId: run.sessionId,
                refs,
                signal: request.signal
              })
            )
            try {
              return await bound.execute(request)
            } finally {
              sharedSpawns.delete(request.toolCallId)
            }
          },
          tools: current,
          toolset: () => bound,
          scope: scopeNames,
          executionProfile: executionProfile(runTools),
          run,
          journal,
          sessionEvents,
          models,
          catalog: modelCatalog,
          outputs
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
          readOnly: readOnlyCodeMode,
          rlm: makeScriptRlmHost({
            run,
            outputs,
            structured,
            context: {
              store: contextVm,
              defaultMode: config.contextVmMode,
              contextWindow: async () => {
                const modelId = (await runEffect(runs.get(run.runId)))?.modelId
                return modelId === undefined || modelId === null
                  ? undefined
                  : modelCatalog.installed().models.get(modelId)?.context.hardLimit
              }
            },
            readOnly: readOnlyCodeMode
          }),
          changesState: codeMode.changesState,
          describe: codeMode.describe,
          search: codeMode.search,
          list: codeMode.list,
          sdk: codeMode.sdk,
          concurrencyGroup: codeMode.concurrencyGroup
        }
        const localTools = visibility.localTools
        const research =
          scope === RUN_CAPABILITY.agentResearch
            ? captureResearchSources({
                run,
                tools: current,
                sessions,
                workspace: researchWorkspace,
                scrub
              })
            : undefined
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
          spawnAgent: (request) => {
            const stageContext = sharedSpawns.get(request.toolCallId)
            return run.spawnAgent(
              stageContext === undefined ? request : { ...request, stageContext }
            )
          },
          ...observed,
          ...(options.omitSkills === undefined
            ? {}
            : { omittedSkills: new Set(options.omitSkills) }),
          mailAccess,
          ...(research === undefined ? {} : { offerSource: research.offerSource }),
          localTools,
          agentTools,
          mayUseBrowserTab: async (tabRef, toolCallId) => {
            const owner = await runEffect(procedureStore.tabOwner(tabRef))
            if (owner === undefined) return true
            if (owner.runId !== run.runId || toolCallId === undefined) return false
            return runEffect(
              executions.descends({ runId: run.runId, toolCallId }, owner.parentToolCallId)
            )
          },
          codeMode,
          actions,
          emitToolProgress: (request) =>
            run.emitToolProgress({
              ...request,
              toolCallId: actions.activityId(request.toolCallId)
            }),
          scriptHost,
          scriptHostFor: (other) =>
            bindTools(
              scope,
              {
                ...options,
                intersectScopes: [
                  ...(options.intersectScopes ?? []),
                  ...authorityScopes(other.authority)
                ]
              },
              other,
              observedState()
            ).workflowHost,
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
          ...(research === undefined ? [] : [research])
        ])
        const guarded = withMiddleware(bound, [
          skillGuard(options.omitSkills === undefined ? {} : { omit: new Set(options.omitSkills) })
        ])
        return {
          toolset: {
            ...guarded,
            lockFor: (call) =>
              call.name === RUN_ACTION_TOOL ? actions.lockFor(call.args) : undefined,
            entries: async () => {
              const { hiddenLocal, hiddenHosted, tools } = await visibility.catalog()
              const entries = await guarded.entries()
              const projected = entries
                .filter(
                  (entry) => !hiddenLocal.has(entry.meta.name) && !hiddenHosted.has(entry.meta.name)
                )
                .map((entry) =>
                  entry.meta.name === COMMAND_TOOL ? projectCommandEntry(entry, tools) : entry
                )
              const bus = { sdk, readOnly: readOnlyCodeMode }
              return reachToolEntries(projected, { tools: byName, scope, bus })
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
        (run: ServerToolRun): Toolset => {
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
          mailAccess,
          ruleNames,
          settingsRuleSubjects,
          runToolset: Effect.fn("ServerToolRegistry.runToolset")(function* (run, options = {}) {
            const [scope, ...intersectScopes] = authorityScopes(run.authority)
            const shellByRules = yield* readJobShell(rules, run.authority)
            return bindRun(scope, { ...options, intersectScopes, shellByRules })(run)
          }),
          workflowHost: (scope, run) =>
            bindTools(
              scope,
              { omitTools: ONBOARDING_ONLY_TOOLS, intersectScopes: authorityScopes(run.authority) },
              run,
              observedState()
            ).workflowHost,
          applyApprovalEdits: ({ toolName, requested, patch }) => {
            const editor = cardTool(toolName)?.approvalEditor
            return editor === undefined
              ? { _tag: "Refused", reason: "This tool takes no edits on its approval card" }
              : editor.apply(requested, patch)
          },
          offersApprovalDraft: (toolName) =>
            draftToolOf(cardTool(toolName)?.definition) !== undefined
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
  readonly build: () => Toolset
  readonly initial: { readonly revision: string; readonly toolset: Toolset }
  readonly onBuildFailure?: (cause: unknown) => void
}): Toolset => {
  let built = options.initial
  let failedRevision: string | undefined
  const current = (): Toolset => {
    const revision = options.revision()
    if (revision === built.revision || revision === failedRevision) return built.toolset
    try {
      built = { revision, toolset: options.build() }
    } catch (cause) {
      failedRevision = revision
      options.onBuildFailure?.(cause)
    }
    return built.toolset
  }
  const { displayTitle } = built.toolset
  return {
    ...(displayTitle === undefined ? {} : { displayTitle }),
    entries: () => current().entries(),
    metadata: (name) => current().metadata?.(name),
    lockFor: (call) => current().lockFor?.(call),
    execute: (request: ToolCallRequest) => current().execute(request),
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
    deniedTools: async () => {
      const rules = await readRules()
      return new Set(
        current
          .filter((tool) => toolRule({ rules }, tool.definition) === PERMISSION_RULE_DECISION.never)
          .map((tool) => tool.definition.name)
      )
    },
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
      !tools.has(CODE_MODE_TOOL) &&
      !tools.has("file_read")
    let reader: typeof COMMAND_TOOL | typeof CODE_MODE_TOOL | "file_read" | null | undefined
    if (tools !== undefined) {
      if (tools.has(CODE_MODE_TOOL)) reader = CODE_MODE_TOOL
      else if (useCommand) reader = COMMAND_TOOL
      else if (tools.has("file_read")) reader = "file_read"
      else reader = null
    }
    const localized = await options.outputs.localizeToolResult({
      sessionId: options.sessionId,
      ...(reader === undefined ? {} : { reader }),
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
