import { BrowserProcedureEnabledSchema } from "@arden-hq/protocol/effect/browser-procedures"
import { ConfigPatchRequestSchema } from "@arden-hq/protocol/effect/config"
import { ContextCompactionRequestSchema } from "@arden-hq/protocol/effect/context"
import { ModelResetRequestSchema, toModelSettingsPatch } from "@arden-hq/protocol/effect/models"
import {
  decodeIntelligenceSettingsPatchRequestEffect,
  decodeLimitSettingsPatchRequestEffect,
  IntelligenceSettingsPatchRequestSchema,
  LimitSettingsPatchRequestSchema,
  limitSettingsResponse
} from "@arden-hq/protocol/effect/settings"
import { SourceTitleRequestSchema } from "@arden-hq/protocol/effect/source-titles"
import { CONTEXT_COMPACTION_STATUS } from "@arden-hq/protocol/context"
import type { IntelligenceSettings } from "@arden-hq/protocol/settings"
import type { ToolPolicy } from "@arden-hq/protocol/tools"
import { Effect, Schema } from "effect"
import { BrowserProcedures } from "../../browser/procedures/service.js"
import { CliTools } from "../../cli-tools/service.js"
import { ComputerService } from "../../computer/service.js"
import { ServerConfig } from "../../config/service.js"
import {
  CONTEXT_COMPACTION_FAILURE,
  ContextCompaction,
  type ContextCompactionError,
  type ManualCompactionResult
} from "../../context/service.js"
import { GoogleConnections } from "../../google/service.js"
import { ModelCatalog } from "../../models/catalog.js"
import { ModelProviderService } from "../../models/provider.js"
import { AutomationCatalog } from "../../persistence/automations/catalog.js"
import { BrowserProcedureStore } from "../../persistence/browser-procedures/store.js"
import { ModelStore } from "../../persistence/models/store.js"
import { RunQueries } from "../../persistence/runs/queries.js"
import { SessionQueries } from "../../persistence/sessions/queries.js"
import { IntelligenceSettingsStore, LimitSettingsStore } from "../../persistence/settings/store.js"
import { ServerToolRegistry } from "../../tools/registry.js"
import { makeSourceReferences } from "../../tools/source-references.js"
import { badRequest, orNotFound, serviceUnavailable, storeErrorToHttp } from "../errors.js"
import { defineRoutes } from "../route.js"
import { modelSettingsResponse } from "./models.js"

const policyResponse = (policy: ToolPolicy) => ({
  action: policy.action,
  scope: policy.scope,
  requires_approval: policy.requiresApproval,
  permissions: [...policy.permissions]
})

const compactionError = (cause: ContextCompactionError) =>
  cause.reason === CONTEXT_COMPACTION_FAILURE.provider
    ? serviceUnavailable()
    : storeErrorToHttp({ reason: cause.reason, message: cause.message })

const compactionResponse = (result: ManualCompactionResult) => {
  switch (result.status) {
    case CONTEXT_COMPACTION_STATUS.noSession:
      return result
    case CONTEXT_COMPACTION_STATUS.nothingToCompact:
      return {
        status: result.status,
        message: result.message,
        message_count: result.messageCount
      } as const
    case CONTEXT_COMPACTION_STATUS.compacted:
      return {
        status: result.status,
        message: result.message,
        before_messages: result.beforeMessages,
        after_messages: result.afterMessages,
        messages_compressed: result.messagesCompressed
      } as const
  }
}

const intelligenceResponse = (settings: IntelligenceSettings) => ({
  assistant_name: settings.assistantName,
  max_agent_depth: settings.maxAgentDepth,
  max_concurrent_agents: settings.maxConcurrentAgents,
  max_concurrent_workers: settings.maxConcurrentWorkers,
  compaction_threshold: settings.compactionThreshold,
  compaction_keep_ratio: settings.compactionKeepRatio,
  summary_max_tokens: settings.summaryMaxTokens
})

const procedureId = { id: Schema.String }

export const healthRoutes = defineRoutes(
  Effect.gen(function* () {
    const config = yield* ServerConfig
    const models = yield* ModelProviderService
    return { config, models }
  }),
  (r) => [
    r.get("/health", (_req, { config, models }) =>
      Effect.succeed({
        status: "ok" as const,
        version: config.version,
        has_providers: models.current() !== undefined
      })
    )
  ]
)

export const systemRoutes = defineRoutes(
  Effect.gen(function* () {
    const modelCatalog = yield* ModelCatalog
    const models = yield* ModelStore
    const registry = yield* ServerToolRegistry
    const cliTools = yield* CliTools
    const compaction = yield* ContextCompaction
    const intelligence = yield* IntelligenceSettingsStore
    const limits = yield* LimitSettingsStore
    const computer = yield* ComputerService
    const procedureStore = yield* BrowserProcedureStore
    const procedures = yield* BrowserProcedures
    const sources = makeSourceReferences({
      google: yield* GoogleConnections,
      automations: yield* AutomationCatalog,
      runs: yield* RunQueries,
      sessions: yield* SessionQueries
    })

    const readConfig = Effect.fn("ConfigRoutes.read")(function* () {
      const [catalog, settings] = yield* Effect.all([modelCatalog.catalog(), models.snapshot()])
      return modelSettingsResponse(catalog, settings)
    })

    return {
      models,
      registry,
      cliTools,
      compaction,
      intelligence,
      limits,
      computer,
      procedureStore,
      procedures,
      sources,
      readConfig
    }
  }),
  (r) => [
    r.get("/config", (_req, { readConfig }) => readConfig()),
    r.patch(
      "/config",
      { payload: ConfigPatchRequestSchema },
      ({ payload }, { models, readConfig }) =>
        models.patch(toModelSettingsPatch(payload)).pipe(Effect.andThen(readConfig()))
    ),
    r.post(
      "/config/models/reset",
      { payload: ModelResetRequestSchema },
      ({ payload }, { models, readConfig }) =>
        models.reset(payload.scope).pipe(Effect.andThen(readConfig()))
    ),
    r.get("/tools", (_req, { registry }) =>
      registry.catalog().pipe(
        Effect.map(({ tools, unlisted }) => ({
          unlisted,
          tools: tools.map((tool) => ({
            name: tool.name,
            display_name: tool.displayName,
            description: tool.description,
            kind: tool.kind,
            source: tool.source,
            policy: policyResponse(tool.effectivePolicy),
            default_approval: tool.defaultApproval,
            display: tool.display
          }))
        }))
      )
    ),
    r.get("/cli-tools", (_req, { cliTools }) => cliTools.current()),
    r.post("/cli-tools/refresh", (_req, { cliTools }) => cliTools.refresh()),
    r.post("/source-titles", { payload: SourceTitleRequestSchema }, ({ payload }, { sources }) =>
      Effect.promise(async () => ({ sources: await sources.read(payload.sources) }))
    ),
    r.post("/compact", { payload: ContextCompactionRequestSchema }, ({ payload }, { compaction }) =>
      compaction
        .manual(payload.session_id)
        .pipe(Effect.map(compactionResponse), Effect.mapError(compactionError))
    ),
    r.get("/settings/intelligence", (_req, { intelligence }) =>
      intelligence.settings().pipe(Effect.map(intelligenceResponse))
    ),
    r.patch(
      "/settings/intelligence",
      { payload: IntelligenceSettingsPatchRequestSchema },
      ({ payload }, { intelligence }) =>
        decodeIntelligenceSettingsPatchRequestEffect(payload).pipe(
          Effect.mapError(badRequest),
          Effect.flatMap((patch) => intelligence.updateSettings(patch)),
          Effect.map(intelligenceResponse)
        )
    ),
    r.get("/settings/limits", (_req, { limits }) =>
      limits.settings().pipe(Effect.map(limitSettingsResponse))
    ),
    r.patch(
      "/settings/limits",
      { payload: LimitSettingsPatchRequestSchema },
      ({ payload }, { limits }) =>
        decodeLimitSettingsPatchRequestEffect(payload).pipe(
          Effect.mapError(badRequest),
          Effect.flatMap((patch) => limits.updateSettings(patch)),
          Effect.map(limitSettingsResponse)
        )
    ),
    r.get("/computer/setup", (_req, { computer }) => Effect.sync(computer.setupStatus)),
    r.post("/computer/setup/install", (_req, { computer }) =>
      Effect.tryPromise(() => computer.setup.start().then(computer.setupStatus))
    ),
    r.post("/computer/setup/stop", (_req, { computer }) =>
      Effect.tryPromise(() => computer.setup.stop().then(computer.setupStatus))
    ),
    r.post("/computer/setup/permissions", (_req, { computer }) =>
      Effect.sync(() => {
        computer.permissions()
        return computer.setupStatus()
      })
    ),
    r.get("/computer/preview", (_req, { computer }) =>
      Effect.sync(() => computer.control.preview())
    ),
    r.get("/computer", (_req, { computer }) => Effect.sync(() => computer.control.status())),
    r.post("/computer/pause", (_req, { computer }) =>
      Effect.tryPromise(computer.pause).pipe(Effect.map(() => computer.control.status()))
    ),
    r.post("/computer/resume", (_req, { computer }) =>
      Effect.tryPromise(computer.resume).pipe(Effect.map(() => computer.control.status()))
    ),
    r.get("/browser-procedures", (_req, { procedureStore }) => procedureStore.list()),
    r.patch(
      "/browser-procedures/settings",
      { payload: BrowserProcedureEnabledSchema },
      ({ payload }, { procedureStore }) =>
        procedureStore.enable(payload.enabled).pipe(Effect.as({ ok: true as const }))
    ),
    r.get("/browser-procedures/:id", { params: procedureId }, ({ params }, { procedures }) =>
      procedures.detail(params.id).pipe(Effect.flatMap(orNotFound))
    ),
    r.patch(
      "/browser-procedures/:id",
      { params: procedureId, payload: BrowserProcedureEnabledSchema },
      ({ params, payload }, { procedureStore }) =>
        procedureStore.enable(payload.enabled, params.id).pipe(Effect.as({ ok: true as const }))
    )
  ]
)
