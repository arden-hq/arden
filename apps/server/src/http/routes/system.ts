import {
  BrowserProcedureDetailSchema,
  BrowserProcedureEnabledSchema,
  BrowserProcedureListSchema,
  BrowserProcedureReceiptSchema
} from "@arden-hq/protocol/effect/browser-procedures"
import { CliToolsReportSchema } from "@arden-hq/protocol/effect/cli-tools"
import {
  ComputerPreviewSchema,
  ComputerSetupSchema,
  ComputerStatusSchema
} from "@arden-hq/protocol/effect/computer"
import { ConfigPatchRequestSchema } from "@arden-hq/protocol/effect/config"
import {
  ContextCompactionRequestSchema,
  ContextCompactionResponseSchema
} from "@arden-hq/protocol/effect/context"
import { HealthResponseSchema } from "@arden-hq/protocol/effect/health"
import {
  ModelResetRequestSchema,
  ModelSettingsResponseSchema,
  toModelSettingsPatch
} from "@arden-hq/protocol/effect/models"
import {
  decodeIntelligenceSettingsPatchRequestEffect,
  decodeLimitSettingsPatchRequestEffect,
  IntelligenceSettingsPatchRequestSchema,
  IntelligenceSettingsWireSchema,
  LimitSettingsPatchRequestSchema,
  LimitSettingsWireSchema,
  limitSettingsResponse
} from "@arden-hq/protocol/effect/settings"
import {
  SourceTitleRequestSchema,
  SourceTitleResponseSchema
} from "@arden-hq/protocol/effect/source-titles"
import { ToolCatalogResponseSchema } from "@arden-hq/protocol/effect/tools"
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
    r.get("/health", { success: HealthResponseSchema }, (_req, { config, models }) =>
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
    r.get("/config", { success: ModelSettingsResponseSchema }, (_req, { readConfig }) =>
      readConfig()
    ),
    r.patch(
      "/config",
      { success: ModelSettingsResponseSchema, payload: ConfigPatchRequestSchema },
      ({ payload }, { models, readConfig }) =>
        models.patch(toModelSettingsPatch(payload)).pipe(Effect.andThen(readConfig()))
    ),
    r.post(
      "/config/models/reset",
      { success: ModelSettingsResponseSchema, payload: ModelResetRequestSchema },
      ({ payload }, { models, readConfig }) =>
        models.reset(payload.scope).pipe(Effect.andThen(readConfig()))
    ),
    r.get("/tools", { success: ToolCatalogResponseSchema }, (_req, { registry }) =>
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
    r.get("/cli-tools", { success: CliToolsReportSchema }, (_req, { cliTools }) =>
      cliTools.current()
    ),
    r.post("/cli-tools/refresh", { success: CliToolsReportSchema }, (_req, { cliTools }) =>
      cliTools.refresh()
    ),
    r.post(
      "/source-titles",
      { success: SourceTitleResponseSchema, payload: SourceTitleRequestSchema },
      ({ payload }, { sources }) =>
        Effect.promise(async () => ({ sources: await sources.read(payload.sources) }))
    ),
    r.post(
      "/compact",
      { success: ContextCompactionResponseSchema, payload: ContextCompactionRequestSchema },
      ({ payload }, { compaction }) =>
        compaction
          .manual(payload.session_id)
          .pipe(Effect.map(compactionResponse), Effect.mapError(compactionError))
    ),
    r.get(
      "/settings/intelligence",
      { success: IntelligenceSettingsWireSchema },
      (_req, { intelligence }) => intelligence.settings().pipe(Effect.map(intelligenceResponse))
    ),
    r.patch(
      "/settings/intelligence",
      { success: IntelligenceSettingsWireSchema, payload: IntelligenceSettingsPatchRequestSchema },
      ({ payload }, { intelligence }) =>
        decodeIntelligenceSettingsPatchRequestEffect(payload).pipe(
          Effect.mapError(badRequest),
          Effect.flatMap((patch) => intelligence.updateSettings(patch)),
          Effect.map(intelligenceResponse)
        )
    ),
    r.get("/settings/limits", { success: LimitSettingsWireSchema }, (_req, { limits }) =>
      limits.settings().pipe(Effect.map(limitSettingsResponse))
    ),
    r.patch(
      "/settings/limits",
      { success: LimitSettingsWireSchema, payload: LimitSettingsPatchRequestSchema },
      ({ payload }, { limits }) =>
        decodeLimitSettingsPatchRequestEffect(payload).pipe(
          Effect.mapError(badRequest),
          Effect.flatMap((patch) => limits.updateSettings(patch)),
          Effect.map(limitSettingsResponse)
        )
    ),
    r.get("/computer/setup", { success: ComputerSetupSchema }, (_req, { computer }) =>
      Effect.sync(computer.setupStatus)
    ),
    r.post("/computer/setup/install", { success: ComputerSetupSchema }, (_req, { computer }) =>
      Effect.tryPromise(() => computer.setup.start().then(computer.setupStatus))
    ),
    r.post("/computer/setup/stop", { success: ComputerSetupSchema }, (_req, { computer }) =>
      Effect.tryPromise(() => computer.setup.stop().then(computer.setupStatus))
    ),
    r.post("/computer/setup/permissions", { success: ComputerSetupSchema }, (_req, { computer }) =>
      Effect.sync(() => {
        computer.permissions()
        return computer.setupStatus()
      })
    ),
    r.get("/computer/preview", { success: ComputerPreviewSchema }, (_req, { computer }) =>
      Effect.sync(() => computer.control.preview())
    ),
    r.get("/computer", { success: ComputerStatusSchema }, (_req, { computer }) =>
      Effect.sync(() => computer.control.status())
    ),
    r.post("/computer/pause", { success: ComputerStatusSchema }, (_req, { computer }) =>
      Effect.tryPromise(computer.pause).pipe(Effect.map(() => computer.control.status()))
    ),
    r.post("/computer/resume", { success: ComputerStatusSchema }, (_req, { computer }) =>
      Effect.tryPromise(computer.resume).pipe(Effect.map(() => computer.control.status()))
    ),
    r.get(
      "/browser-procedures",
      { success: BrowserProcedureListSchema },
      (_req, { procedureStore }) => procedureStore.list()
    ),
    r.patch(
      "/browser-procedures/settings",
      { success: BrowserProcedureReceiptSchema, payload: BrowserProcedureEnabledSchema },
      ({ payload }, { procedureStore }) =>
        procedureStore.enable(payload.enabled).pipe(Effect.as({ ok: true as const }))
    ),
    r.get(
      "/browser-procedures/:id",
      { success: BrowserProcedureDetailSchema, params: procedureId },
      ({ params }, { procedures }) => procedures.detail(params.id).pipe(Effect.flatMap(orNotFound))
    ),
    r.patch(
      "/browser-procedures/:id",
      {
        success: BrowserProcedureReceiptSchema,
        params: procedureId,
        payload: BrowserProcedureEnabledSchema
      },
      ({ params, payload }, { procedureStore }) =>
        procedureStore.enable(payload.enabled, params.id).pipe(Effect.as({ ok: true as const }))
    )
  ]
)
