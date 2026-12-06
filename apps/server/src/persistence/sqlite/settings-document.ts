import type { SqlClient } from "effect/unstable/sql"
import { DateTime, Effect, PubSub, Schema, Stream } from "effect"
import { IntelligenceSettingsSchema, LimitSettingsSchema } from "@arden-hq/protocol/effect/settings"
import { RUN_ORIGIN } from "@arden-hq/protocol/runs"
import {
  applyIntelligenceSettingsPatch,
  applyLimitSettingsPatch,
  DEFAULT_INTELLIGENCE_SETTINGS,
  DEFAULT_LIMIT_SETTINGS,
  type IntelligenceSettingsPatch,
  type LimitSettings,
  type LimitSettingsPatch
} from "@arden-hq/protocol/settings"

import type { PersistenceDeps } from "./deps.js"
import type { SessionLifecycleEvents } from "../sessions/events.js"
import {
  DEFAULT_MODEL_ENDPOINT_SETTINGS,
  ModelEndpointSettingsPatchSchema,
  ModelEndpointSettingsSchema,
  ModelEndpointStore,
  ModelEndpointStoreError
} from "../model-endpoints/store.js"
import { GRANITE_GGUF_ID } from "../../local-models/catalog.js"
import { UnitOfWork } from "../unit-of-work.js"
import { WorkStoreError } from "../work/store.js"
import { activeRunStatusList } from "./status-sets.js"
import {
  automationTokenCap,
  type PlanLimitNotice,
  QUOTA_CLASS,
  type QuotaClass,
  type QuotaPauseReason
} from "../../models/plan-limits.js"
import {
  type EmbeddingSettings,
  EmbeddingSettingsPatchSchema,
  EmbeddingSettingsSchema,
  EmbeddingSettingsStore,
  EmbeddingSettingsStoreError,
  IntelligenceSettingsStore,
  IntelligenceSettingsStoreError,
  LimitSettingsStore,
  LimitSettingsStoreError
} from "../settings/store.js"

export type SettingsDocumentOperation = "settings" | "update_settings"

export interface SettingsDocumentFailure {
  readonly operation: SettingsDocumentOperation
  readonly reason: "invalid" | "storage"
  readonly message: string
  readonly cause?: unknown
}

export const makeSettingsDocument = Effect.fn("SqliteSettingsDocument.make")(function* <
  A,
  P extends object,
  E
>(options: {
  readonly writer: PersistenceDeps["writer"]
  readonly namespace: string
  readonly label: string
  readonly schema: Schema.Codec<A, unknown>
  readonly patchSchema: Schema.Codec<P, unknown>
  readonly defaults: A
  readonly error: new (failure: SettingsDocumentFailure) => E
}) {
  const { writer, namespace, label } = options
  const Label = label.charAt(0).toUpperCase() + label.slice(1)
  const Failure = options.error
  const sql = writer.sql
  const json = Schema.fromJsonString(options.schema)
  const failure = (
    operation: SettingsDocumentOperation,
    reason: SettingsDocumentFailure["reason"],
    message: string,
    cause?: unknown
  ) => new Failure({ operation, reason, message, ...(cause === undefined ? {} : { cause }) })
  const storage = (operation: SettingsDocumentOperation, message: string) => (cause: unknown) =>
    cause instanceof Failure ? cause : failure(operation, "storage", message, cause)
  const decode = (value: string, operation: SettingsDocumentOperation) =>
    Schema.decodeUnknownEffect(json)(value, { onExcessProperty: "error" }).pipe(
      Effect.mapError((cause) =>
        failure(operation, "storage", `Stored ${label} are corrupt`, cause)
      )
    )
  const encode = (value: A, operation: SettingsDocumentOperation) =>
    Schema.encodeEffect(json)(value).pipe(
      Effect.mapError((cause) => failure(operation, "invalid", `${Label} cannot be encoded`, cause))
    )

  const initial = yield* encode(options.defaults, "settings")
  const initializedAt = DateTime.formatIso(yield* DateTime.now)
  yield* writer
    .run(sql`INSERT INTO monitor_state (namespace, state, updated_at)
      VALUES (${namespace}, ${initial}, ${initializedAt}) ON CONFLICT(namespace) DO NOTHING`)
    .pipe(Effect.mapError(storage("settings", `Could not initialize ${label}`)))

  const read = Effect.fn("SqliteSettingsDocument.read")(function* () {
    const rows = yield* sql<{ readonly state: string }>`
      SELECT state FROM monitor_state WHERE namespace = ${namespace} LIMIT 1`.pipe(
      Effect.mapError(storage("settings", `Could not read ${label}`))
    )
    if (rows[0] === undefined)
      return yield* Effect.fail(failure("settings", "storage", `${Label} are missing`))
    return yield* decode(rows[0].state, "settings")
  })

  const updateInTransaction = Effect.fn("SqliteSettingsDocument.updateInTransaction")(function* (
    patch: P | ((current: A) => P)
  ) {
    const current = yield* read()
    const validPatch = yield* Schema.decodeUnknownEffect(options.patchSchema)(
      typeof patch === "function" ? patch(current) : patch,
      { onExcessProperty: "error" }
    ).pipe(
      Effect.mapError((cause) =>
        failure("update_settings", "invalid", `Invalid ${label} patch`, cause)
      )
    )
    const next = yield* Schema.decodeUnknownEffect(options.schema)(
      { ...current, ...validPatch },
      { onExcessProperty: "error" }
    ).pipe(
      Effect.mapError((cause) => failure("update_settings", "invalid", `Invalid ${label}`, cause))
    )
    const state = yield* encode(next, "update_settings")
    const updatedAt = DateTime.formatIso(yield* DateTime.now)
    const rows = yield* sql<{ readonly state: string }>`
      UPDATE monitor_state SET state = ${state}, updated_at = ${updatedAt}
      WHERE namespace = ${namespace} RETURNING state`.pipe(
      Effect.mapError(storage("update_settings", `Could not update ${label}`))
    )
    if (rows[0] === undefined)
      return yield* Effect.fail(failure("update_settings", "storage", `${Label} are missing`))
    return yield* decode(rows[0].state, "update_settings")
  })

  return {
    read,
    update: (patch: P | ((current: A) => P)) =>
      writer
        .transact(updateInTransaction(patch))
        .pipe(Effect.mapError(storage("update_settings", `Could not save ${label}`))),
    updateInTransaction
  }
})

const BUNDLED_GRANITE_ID = "ibm-granite/granite-embedding-97m-multilingual-r2"
const currentEmbeddingSettings = (settings: EmbeddingSettings): EmbeddingSettings =>
  settings.modelId === BUNDLED_GRANITE_ID ? { ...settings, modelId: GRANITE_GGUF_ID } : settings

export const makeEmbeddingSettingsStore = Effect.fn("SqliteEmbeddingSettingsStore.make")(
  function* ({ writer }: Pick<PersistenceDeps, "writer">) {
    const document = yield* makeSettingsDocument({
      writer,
      namespace: "embedding_settings",
      label: "embedding settings",
      schema: EmbeddingSettingsSchema,
      patchSchema: EmbeddingSettingsPatchSchema,
      defaults: { modelId: null, keepIndex: false, paused: false },
      error: EmbeddingSettingsStoreError
    })
    return EmbeddingSettingsStore.of({
      settings: () => document.read().pipe(Effect.map(currentEmbeddingSettings)),
      updateSettings: (patch) => document.update(patch).pipe(Effect.map(currentEmbeddingSettings))
    })
  }
)

export const makeIntelligenceSettingsStore = Effect.fn("SqliteIntelligenceSettingsStore.make")(
  function* ({ writer }: Pick<PersistenceDeps, "writer">) {
    yield* writer
      .run(
        writer.sql`UPDATE monitor_state
          SET state = json_remove(state, '$.compactionThreshold', '$.compactionKeepRatio', '$.summaryMaxTokens')
          WHERE namespace = 'intelligence_settings'
            AND json_valid(state)
            AND (
              json_type(state, '$.compactionThreshold') IS NOT NULL
              OR json_type(state, '$.compactionKeepRatio') IS NOT NULL
              OR json_type(state, '$.summaryMaxTokens') IS NOT NULL
            )`
      )
      .pipe(
        Effect.mapError(
          (cause) =>
            new IntelligenceSettingsStoreError({
              operation: "settings",
              reason: "storage",
              message: "Could not retire legacy compaction settings",
              cause
            })
        )
      )
    const document = yield* makeSettingsDocument({
      writer,
      namespace: "intelligence_settings",
      label: "intelligence settings",
      schema: IntelligenceSettingsSchema,
      patchSchema: IntelligenceSettingsSchema,
      defaults: DEFAULT_INTELLIGENCE_SETTINGS,
      error: IntelligenceSettingsStoreError
    })
    return IntelligenceSettingsStore.of({
      settings: document.read,
      updateSettings: (patch: IntelligenceSettingsPatch) =>
        document.update((current) => applyIntelligenceSettingsPatch(current, patch))
    })
  }
)

export const makeModelEndpointStore = Effect.fn("SqliteModelEndpointStore.make")(function* ({
  writer
}: Pick<PersistenceDeps, "writer">) {
  const document = yield* makeSettingsDocument({
    writer,
    namespace: "model_endpoint_settings",
    label: "model endpoint settings",
    schema: ModelEndpointSettingsSchema,
    patchSchema: ModelEndpointSettingsPatchSchema,
    defaults: DEFAULT_MODEL_ENDPOINT_SETTINGS,
    error: ModelEndpointStoreError
  })
  return ModelEndpointStore.of({ settings: document.read, updateSettings: document.update })
})

const workConflict = (message: string, cause?: unknown) =>
  new WorkStoreError({ reason: "conflict", message, ...(cause === undefined ? {} : { cause }) })

const quotaClass = (kind: string | null, purpose: string | null): QuotaClass => {
  if (purpose !== null) return QUOTA_CLASS.background
  return kind === RUN_ORIGIN.automation || kind === RUN_ORIGIN.task
    ? QUOTA_CLASS.background
    : QUOTA_CLASS.interactive
}

export const runQuotaClass = Effect.fn("PlanQuota.runClass")(function* (
  sql: SqlClient.SqlClient,
  runId: string
) {
  const rows = yield* sql<{
    readonly kind: string | null
    readonly purpose: string | null
    readonly automation_id: string | null
  }>`
    SELECT json_extract(run.metadata_json, '$.run_context.origin.kind') AS kind,
      job.purpose AS purpose, job.task_id AS automation_id
    FROM chat_runs AS run
    LEFT JOIN scheduled_tasks AS job ON job.task_id = json_extract(run.metadata_json, '$.automation.task_id')
    WHERE run.run_id = ${runId}`.pipe(
    Effect.mapError((cause) => workConflict("Could not classify the Run for plan limits", cause))
  )
  const row = rows[0]
  if (row === undefined) return yield* workConflict("This Run no longer exists")
  return {
    quotaClass: quotaClass(row.kind, row.purpose),
    automationId: row.automation_id ?? undefined
  }
})

export const parkRunForQuota = Effect.fn("PlanQuota.park")(function* (
  sql: SqlClient.SqlClient,
  input: {
    readonly runId: string
    readonly reason: QuotaPauseReason
    readonly until: string
    readonly timestamp: string
  }
) {
  const parked = yield* sql`
    UPDATE chat_runs
    SET status = 'pending', updated_at = ${input.timestamp},
        metadata_json = json_set(metadata_json, '$.quota_pause',
          json_object('reason', ${input.reason}, 'until', ${input.until}))
    WHERE run_id = ${input.runId} AND status IN ${activeRunStatusList}
    RETURNING run_id`.pipe(
    Effect.mapError((cause) => workConflict("Could not pause the Run for its plan limit", cause))
  )
  if (parked.length === 0) return yield* workConflict("This Run has stopped")
})

const releaseQuotaPauses = (
  sql: SqlClient.SqlClient,
  { reason }: { readonly reason?: QuotaPauseReason } = {}
) =>
  sql`UPDATE chat_runs SET metadata_json = json_remove(metadata_json, '$.quota_pause')
    WHERE status = 'pending' AND json_extract(metadata_json, '$.quota_pause') IS NOT NULL
      AND ${reason === undefined ? sql`TRUE` : sql`json_extract(metadata_json, '$.quota_pause.reason') = ${reason}`}`.pipe(
    Effect.mapError((cause) => workConflict("Could not release runs paused on a plan limit", cause))
  )

export const NOTICE_NAMESPACE = "plan_limit_notice"

const limitStorage = (message: string) => (cause: unknown) =>
  cause instanceof LimitSettingsStoreError
    ? cause
    : new LimitSettingsStoreError({
        operation: "update_settings",
        reason: "storage",
        message,
        cause
      })

export const makeLimitSettingsStore = Effect.fn("SqliteLimitSettingsStore.make")(function* ({
  writer,
  sessionEvents
}: Pick<PersistenceDeps, "writer"> & {
  readonly sessionEvents: Pick<SessionLifecycleEvents["Service"], "appendEventInTransaction">
}) {
  const document = yield* makeSettingsDocument({
    writer,
    namespace: "limit_settings",
    label: "limit settings",
    schema: LimitSettingsSchema,
    patchSchema: LimitSettingsSchema,
    defaults: DEFAULT_LIMIT_SETTINGS,
    error: LimitSettingsStoreError
  })
  const changed = yield* PubSub.unbounded<LimitSettings>()

  return LimitSettingsStore.of({
    settings: document.read,
    automationTokenCap: (automationId: string) =>
      document.read().pipe(Effect.map((settings) => automationTokenCap(settings, automationId))),
    changes: Stream.fromPubSub(changed),
    updateSettings: Effect.fn("SqliteLimitSettingsStore.updateSettings")(function* (
      patch: LimitSettingsPatch
    ) {
      return yield* writer
        .transact(
          Effect.gen(function* () {
            const settings = yield* document.updateInTransaction((current) =>
              applyLimitSettingsPatch(current, patch)
            )
            yield* releaseQuotaPauses(writer.sql)
            yield* (yield* UnitOfWork).afterCommit(
              PubSub.publish(changed, settings).pipe(Effect.asVoid)
            )
            return settings
          })
        )
        .pipe(Effect.mapError(limitStorage("Could not update limits and release paused runs")))
    }),
    recheckPausedRuns: () =>
      writer
        .transact(releaseQuotaPauses(writer.sql, { reason: "plan_used_up" }))
        .pipe(Effect.mapError(limitStorage("Could not recheck runs paused on a plan limit"))),
    recordNotice: Effect.fn("SqliteLimitSettingsStore.recordNotice")(function* (
      notice: PlanLimitNotice | undefined
    ) {
      const sql = writer.sql
      const now = DateTime.formatIso(yield* DateTime.now)
      yield* writer
        .transact(
          Effect.gen(function* () {
            if (notice === undefined) {
              yield* sql`DELETE FROM monitor_state WHERE namespace = ${NOTICE_NAMESPACE}`
              return
            }
            const rows = yield* sql<{
              readonly state: string
              readonly level: string
              readonly resets_at: string
              readonly since: string
            }>`SELECT state, json_extract(state, '$.level') AS level,
                 json_extract(state, '$.resetsAt') AS resets_at,
                 json_extract(state, '$.since') AS since
               FROM monitor_state WHERE namespace = ${NOTICE_NAMESPACE}`
            const previous = rows[0]
            const crossed =
              previous === undefined ||
              previous.level !== notice.level ||
              previous.resets_at !== notice.resetsAt
            const state = JSON.stringify({ ...notice, since: crossed ? now : previous.since })
            if (state === previous?.state) return
            if (crossed) {
              yield* sessionEvents.appendEventInTransaction({
                type: "limit_crossed",
                level: notice.level,
                used_percent: notice.usedPercent,
                limit_percent: notice.limitPercent,
                window_seconds: notice.windowSeconds,
                resets_at: notice.resetsAt,
                produced_by: null,
                chain_depth: 0
              })
            }
            yield* sql`
              INSERT INTO monitor_state (namespace, state, updated_at)
              VALUES (${NOTICE_NAMESPACE}, ${state}, ${now})
              ON CONFLICT(namespace) DO UPDATE SET state = excluded.state, updated_at = excluded.updated_at`
          })
        )
        .pipe(Effect.mapError(limitStorage("Could not record the plan limit notice")))
    })
  })
})
