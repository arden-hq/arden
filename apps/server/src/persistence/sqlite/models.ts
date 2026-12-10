import { AUTOMATION_CONTEXT_MODE } from "@arden-hq/protocol/automations"
import {
  SERVICE_TIER,
  ServiceTierSchema,
  type ElevatedServiceTier,
  type ModelResetScope,
  type ModelRole,
  type ModelSettingsPatch,
  type ServiceTier
} from "@arden-hq/protocol/models"
import { CONTEXT_LIMIT } from "@arden-hq/protocol/chat"
import { Effect, Result, Schema } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { ModelCatalogError, type ModelCatalog } from "../../models/catalog.js"
import { ModelStore, ModelStoreError, type ModelStoreOperation } from "../models/store.js"
import {
  applyPatch,
  emptySnapshot,
  selectModel,
  selectRole,
  resetScope,
  SettingsJson,
  snapshot as toSnapshot,
  validTarget,
  type ModelSettingsRuntime,
  type PersistedModelSettings,
  type SettingsFault
} from "../models/settings.js"
import type { PersistenceDeps } from "./deps.js"
import { preserveOrMap } from "./store-helpers.js"

const Id = Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(512))
const BudgetInput = Schema.Struct({
  modelId: Schema.NullOr(Id),
  inputTokens: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  messageCount: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
})
interface SettingsRow {
  readonly settings_json: string | null
}

const error = (
  operation: ModelStoreOperation,
  reason: ModelStoreError["reason"],
  message: string,
  sessionId?: string,
  cause?: unknown
) =>
  new ModelStoreError({
    operation,
    reason,
    message,
    ...(sessionId === undefined ? {} : { sessionId }),
    ...(cause === undefined ? {} : { cause })
  })

const preserve = (operation: ModelStoreOperation, message: string, sessionId?: string) =>
  preserveOrMap(
    (cause): cause is ModelStoreError => cause instanceof ModelStoreError,
    (cause) => error(operation, "storage", message, sessionId, cause)
  )

const lift = <A>(
  result: Result.Result<A, SettingsFault>,
  operation: ModelStoreOperation,
  sessionId?: string
) =>
  Effect.fromResult(result).pipe(
    Effect.mapError((fault) => error(operation, fault.reason, fault.message, sessionId))
  )

const encode = (value: PersistedModelSettings, operation: ModelStoreOperation) =>
  Schema.encodeEffect(SettingsJson)(value).pipe(
    Effect.mapError((cause) =>
      error(operation, "invalid", "Model settings cannot be encoded", undefined, cause)
    )
  )

const loadSettings = Effect.fn("SqliteModelStore.loadSettings")(function* (
  sql: SqlClient.SqlClient,
  operation: ModelStoreOperation
) {
  const rows = yield* sql<SettingsRow>`
    SELECT settings_json FROM model_settings WHERE singleton_id = 1`.pipe(
    Effect.mapError(preserve(operation, "Could not read model settings"))
  )
  const value = rows[0]?.settings_json
  if (value === undefined)
    return yield* error(operation, "storage", "Model settings singleton is missing")
  if (value === null)
    return yield* error(operation, "storage", "Model settings are not initialized")
  return yield* Schema.decodeUnknownEffect(SettingsJson)(value, {
    onExcessProperty: "error"
  }).pipe(Effect.mapError(preserve(operation, "Stored model settings are corrupt")))
})

export const makeModelDefaultsSeed = ({
  writer
}: Pick<PersistenceDeps, "writer">): ((
  runtime: ModelSettingsRuntime
) => Effect.Effect<void, ModelCatalogError, never>) => {
  let seeded = false
  return Effect.fn("SqliteModelStore.seed")(function* (runtime: ModelSettingsRuntime) {
    if (seeded || !runtime.available) return
    const json = yield* encode(runtime.defaults, "settings").pipe(
      Effect.mapError(
        (cause) => new ModelCatalogError({ reason: "storage", message: cause.message, cause })
      )
    )
    yield* writer
      .transact(
        writer.sql`UPDATE model_settings SET settings_json = ${json}
          WHERE singleton_id = 1 AND settings_json IS NULL`
      )
      .pipe(
        Effect.mapError(
          (cause) =>
            new ModelCatalogError({
              reason: "storage",
              message: "Could not initialize model settings",
              cause
            })
        )
      )
    seeded = true
  })
}

export type ModelRequest = { readonly modelId: string } | { readonly modelRole: ModelRole }

export const readRequestedModel = Effect.fn("SqliteModelStore.readRequestedModel")(function* (
  sql: SqlClient.SqlClient,
  runtime: ModelSettingsRuntime,
  request: ModelRequest
) {
  if (!runtime.available) {
    if ("modelId" in request)
      return yield* error("selection", "unavailable", `Model ${request.modelId} is not available`)
    return { modelId: null, reasoningEffort: null, serviceTier: null }
  }
  const stored = yield* loadSettings(sql, "selection")
  return yield* lift(
    "modelId" in request
      ? selectModel(stored, request.modelId, runtime)
      : selectRole(stored, request.modelRole, runtime),
    "selection"
  )
})

export const runInheritsChatModel = (
  contextMode: "fresh" | "continue" | "fork" | undefined,
  chatModel: string | null
): boolean =>
  contextMode !== undefined && contextMode !== AUTOMATION_CONTEXT_MODE.fresh && chatModel !== null

const resolveSessionServiceTier = (
  runtime: ModelSettingsRuntime,
  modelId: string | null,
  sessionTier: ServiceTier | null,
  inheritedTier: ElevatedServiceTier | null
): ElevatedServiceTier | null => {
  if (sessionTier === null) return inheritedTier
  if (sessionTier === SERVICE_TIER.standard || modelId === null) return null
  const model = runtime.models.get(modelId)
  return model?.serviceTiers?.includes(sessionTier) === true ? sessionTier : null
}

const sessionTierSupported = (
  runtime: ModelSettingsRuntime,
  modelId: string | null,
  tier: ServiceTier
): boolean => {
  if (modelId === null) return false
  const model = runtime.models.get(modelId)
  return model?.serviceTiers?.includes(tier) === true
}

export const readModelSelection = Effect.fn("SqliteModelStore.readSelection")(function* (
  sql: SqlClient.SqlClient,
  runtime: ModelSettingsRuntime,
  sessionId: string
) {
  const rows = yield* sql<{
    readonly chat_model: string | null
    readonly service_tier: ServiceTier | null
  }>`
    SELECT chat_model, service_tier FROM sessions WHERE session_id = ${sessionId}`.pipe(
    Effect.mapError(preserve("selection", "Could not resolve the Session model", sessionId))
  )
  if (rows[0] === undefined)
    return yield* error("selection", "not_found", "Session not found", sessionId)
  if (!runtime.available) return { modelId: null, reasoningEffort: null, serviceTier: null }
  const selected = yield* lift(
    selectModel(yield* loadSettings(sql, "selection"), rows[0].chat_model, runtime),
    "selection",
    sessionId
  )
  return {
    ...selected,
    serviceTier: resolveSessionServiceTier(
      runtime,
      selected.modelId,
      rows[0].service_tier,
      selected.serviceTier
    )
  }
})

export const makeModelStore = ({
  writer,
  catalog
}: Pick<PersistenceDeps, "writer"> & {
  readonly catalog: ModelCatalog["Service"]
}): ModelStore["Service"] => {
  const sql = writer.sql
  const currentRuntime = () =>
    catalog
      .runtime()
      .pipe(
        Effect.mapError((cause) => error("catalog", cause.reason, cause.message, undefined, cause))
      )
  const validSessionId = (value: string, op: ModelStoreOperation) =>
    Schema.decodeUnknownEffect(Id)(value).pipe(
      Effect.mapError((cause) =>
        error(op, "invalid", "Session id must not be empty", undefined, cause)
      )
    )
  const updateSettings = Effect.fn("SqliteModelStore.updateSettings")(function* (
    op: "reset" | "patch",
    build: (
      current: PersistedModelSettings,
      runtime: ModelSettingsRuntime
    ) => Effect.Effect<
      { readonly next: PersistedModelSettings; readonly defaults: PersistedModelSettings },
      ModelStoreError
    >
  ) {
    const runtime = yield* currentRuntime()
    if (!runtime.available) return yield* error(op, "unavailable", "No model catalog is configured")
    return yield* writer
      .transact(
        Effect.gen(function* () {
          const { next, defaults } = yield* build(yield* loadSettings(sql, op), runtime)
          const json = yield* encode(next, op)
          const rows = yield* sql<SettingsRow>`
            UPDATE model_settings SET settings_json = ${json}
            WHERE singleton_id = 1 RETURNING settings_json`
          if (rows.length === 0)
            return yield* error(op, "storage", "Model settings singleton is missing")
          return toSnapshot(next, defaults)
        })
      )
      .pipe(Effect.mapError(preserve(op, `Could not complete model settings ${op}`)))
  })

  return ModelStore.of({
    snapshot: Effect.fn("SqliteModelStore.snapshot")(function* () {
      const runtime = yield* currentRuntime()
      return runtime.available
        ? toSnapshot(yield* loadSettings(sql, "settings"), runtime.defaults)
        : emptySnapshot()
    }),
    reset: (scope: ModelResetScope) =>
      updateSettings("reset", (current, runtime) => {
        const next = resetScope(current, runtime.defaults, scope)
        return Effect.succeed({ next, defaults: next })
      }),
    patch: (input: ModelSettingsPatch) =>
      updateSettings("patch", (current, runtime) =>
        lift(applyPatch(current, input, runtime), "patch").pipe(
          Effect.map((next) => ({ next, defaults: runtime.defaults }))
        )
      ),
    selection: Effect.fn("SqliteModelStore.selection")(function* (value: string) {
      const sessionId = yield* validSessionId(value, "selection")
      return yield* readModelSelection(sql, yield* currentRuntime(), sessionId)
    }),
    roleSelection: Effect.fn("SqliteModelStore.roleSelection")(function* (role: ModelRole) {
      return yield* readRequestedModel(sql, yield* currentRuntime(), { modelRole: role })
    }),
    setSessionModel: Effect.fn("SqliteModelStore.setSessionModel")(function* (
      value: string,
      inputModelId: string | null
    ) {
      const sessionId = yield* validSessionId(value, "set_session_model")
      const modelId = yield* Schema.decodeUnknownEffect(Schema.NullOr(Id))(inputModelId).pipe(
        Effect.mapError((cause) =>
          error("set_session_model", "invalid", "Invalid Session model", sessionId, cause)
        )
      )
      const runtime = yield* currentRuntime()
      if (!runtime.available) {
        return yield* error(
          "set_session_model",
          "unavailable",
          "No model catalog is configured",
          sessionId
        )
      }
      yield* lift(validTarget(runtime, modelId), "set_session_model", sessionId)
      return yield* writer
        .transact(
          Effect.gen(function* () {
            const selected = yield* lift(
              selectModel(yield* loadSettings(sql, "set_session_model"), modelId, runtime),
              "set_session_model",
              sessionId
            )
            if (selected.modelId === null)
              return yield* error(
                "set_session_model",
                "unavailable",
                "No Chat model is configured",
                sessionId
              )
            const existing = yield* sql<{ readonly service_tier: ServiceTier | null }>`
              SELECT service_tier FROM sessions WHERE session_id = ${sessionId}`
            if (existing[0] === undefined)
              return yield* error("set_session_model", "not_found", "Session not found", sessionId)
            const currentTier = existing[0].service_tier
            const nextTier =
              currentTier !== null && sessionTierSupported(runtime, selected.modelId, currentTier)
                ? currentTier
                : null
            yield* sql<{ readonly session_id: string }>`
              UPDATE sessions SET chat_model = ${modelId}, service_tier = ${nextTier}
              WHERE session_id = ${sessionId} RETURNING session_id`
            return {
              sessionId,
              overrideModelId: modelId,
              overrideServiceTier: nextTier,
              ...selected,
              serviceTier: resolveSessionServiceTier(
                runtime,
                selected.modelId,
                nextTier,
                selected.serviceTier
              )
            }
          })
        )
        .pipe(
          Effect.mapError(
            preserve("set_session_model", "Could not complete the Session model update", sessionId)
          )
        )
    }),
    setSessionServiceTier: Effect.fn("SqliteModelStore.setSessionServiceTier")(function* (
      value: string,
      inputTier: ServiceTier | null
    ) {
      const sessionId = yield* validSessionId(value, "set_session_service_tier")
      const tier = yield* Schema.decodeUnknownEffect(Schema.NullOr(ServiceTierSchema))(
        inputTier
      ).pipe(
        Effect.mapError((cause) =>
          error(
            "set_session_service_tier",
            "invalid",
            "Invalid Session speed tier",
            sessionId,
            cause
          )
        )
      )
      const runtime = yield* currentRuntime()
      if (!runtime.available) {
        return yield* error(
          "set_session_service_tier",
          "unavailable",
          "No model catalog is configured",
          sessionId
        )
      }
      return yield* writer
        .transact(
          Effect.gen(function* () {
            const existing = yield* sql<{ readonly chat_model: string | null }>`
              SELECT chat_model FROM sessions WHERE session_id = ${sessionId}`
            if (existing[0] === undefined)
              return yield* error(
                "set_session_service_tier",
                "not_found",
                "Session not found",
                sessionId
              )
            const selected = yield* lift(
              selectModel(
                yield* loadSettings(sql, "set_session_service_tier"),
                existing[0].chat_model,
                runtime
              ),
              "set_session_service_tier",
              sessionId
            )
            if (selected.modelId === null)
              return yield* error(
                "set_session_service_tier",
                "unavailable",
                "No Chat model is configured",
                sessionId
              )
            if (tier !== null && !sessionTierSupported(runtime, selected.modelId, tier)) {
              return yield* error(
                "set_session_service_tier",
                "invalid",
                `Model ${selected.modelId} does not support speed tier ${tier}`,
                sessionId
              )
            }
            yield* sql<{ readonly session_id: string }>`
              UPDATE sessions SET service_tier = ${tier}
              WHERE session_id = ${sessionId} RETURNING session_id`
            return {
              sessionId,
              overrideServiceTier: tier,
              ...selected,
              serviceTier: resolveSessionServiceTier(
                runtime,
                selected.modelId,
                tier,
                selected.serviceTier
              )
            }
          })
        )
        .pipe(
          Effect.mapError(
            preserve(
              "set_session_service_tier",
              "Could not complete the Session speed update",
              sessionId
            )
          )
        )
    }),
    contextBudget: Effect.fn("SqliteModelStore.contextBudget")(function* (input: {
      readonly modelId: string | null
      readonly inputTokens: number
      readonly messageCount: number
    }) {
      const valid = yield* Schema.decodeUnknownEffect(BudgetInput)(input, {
        onExcessProperty: "error"
      }).pipe(
        Effect.mapError((cause) =>
          error("context_budget", "invalid", "Invalid context budget input", undefined, cause)
        )
      )
      const runtime = catalog.installed()
      if (!runtime.available)
        return yield* error("context_budget", "unavailable", "No model catalog is configured")
      const stored = valid.modelId === null ? yield* loadSettings(sql, "context_budget") : null
      const modelId = valid.modelId ?? stored?.chatModelId
      if (modelId === null || modelId === undefined)
        return yield* error("context_budget", "unavailable", "No Chat model is configured")
      const selected = runtime.models.get(modelId)
      if (selected === undefined)
        return yield* error("context_budget", "unavailable", `Model ${modelId} is not available`)
      return {
        kind: CONTEXT_LIMIT.resolved,
        model: selected.id,
        hard_limit: selected.context.hardLimit,
        compaction_trigger: selected.context.compactionTrigger,
        input_tokens: valid.inputTokens,
        message_count: valid.messageCount
      }
    })
  })
}
