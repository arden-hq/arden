import { WORKFLOW_STATUS } from "@arden-hq/protocol/workflows"
import { sha256Hex } from "@arden-hq/std/hash"
import { DateTime, Effect, Schema } from "effect"
import type { SqlError } from "effect/unstable/sql/SqlError"

import type { WriterDeps } from "./deps.js"
import {
  MAX_TOTAL_STATE_BYTES,
  SAVED_SCRIPT_SLUG_PATTERN,
  SAVED_SCRIPT_STATUS,
  SavedScriptStore,
  SavedScriptStoreError,
  extractSubScriptRefs,
  parseSavedScriptRef,
  type SaveScriptInput,
  type SaveScriptResult,
  type SavedScriptDependents,
  type SavedScriptStatus,
  type SavedScriptSummary,
  type SavedScriptStateSnapshot,
  type ScriptStateBatchEntry
} from "../scripts/saved-store.js"

interface SavedScriptRow {
  readonly slug: string
  readonly space_id: string | null
  readonly description: string
  readonly tags_json: string
  readonly inputs_json: string
  readonly allowed_tools_json: string | null
  readonly active_version: number
  readonly state_version: number
  readonly status: string
  readonly run_count: number
  readonly failure_count: number
  readonly last_run_at: string | null
  readonly last_error: string | null
  readonly created_at: string
  readonly updated_at: string
}

interface SavedScriptRevisionRow {
  readonly slug: string
  readonly version: number
  readonly code: string
  readonly code_sha256: string
  readonly allowed_tools_json: string | null
  readonly notes: string | null
  readonly created_at: string
}

interface SavedScriptRevisionMetaRow {
  readonly slug: string
  readonly version: number
  readonly code_sha256: string
  readonly allowed_tools_json: string | null
  readonly notes: string | null
  readonly created_at: string
}

interface SavedScriptStateRow {
  readonly state_key: string
  readonly value_json: string
}

const storageError = (message: string) => (cause: unknown) =>
  cause instanceof SavedScriptStoreError
    ? cause
    : new SavedScriptStoreError({ reason: "storage", message, cause })

const StringArrayFromJson = Schema.fromJsonString(Schema.Array(Schema.String))
const JsonObjectFromJson = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json))
const JsonValueFromJson = Schema.fromJsonString(Schema.Json)

const parseStringArray = (raw: string): ReadonlyArray<string> => {
  try {
    return Schema.decodeUnknownSync(StringArrayFromJson)(raw)
  } catch {
    return []
  }
}

const parseJsonObject = (raw: string): Readonly<Record<string, Schema.Json>> => {
  try {
    return Schema.decodeUnknownSync(JsonObjectFromJson)(raw)
  } catch {
    return {}
  }
}

const parseJsonValue = (raw: string): Schema.Json =>
  Schema.decodeUnknownSync(JsonValueFromJson)(raw)

const parseStatus = (raw: string): SavedScriptStatus =>
  raw === SAVED_SCRIPT_STATUS.archived ? SAVED_SCRIPT_STATUS.archived : SAVED_SCRIPT_STATUS.active

const parseOptionalTools = (raw: string | null): ReadonlyArray<string> | undefined =>
  raw === null ? undefined : parseStringArray(raw)

const toSummary = (row: SavedScriptRow): SavedScriptSummary => ({
  slug: row.slug,
  spaceId: row.space_id ?? undefined,
  description: row.description,
  tags: parseStringArray(row.tags_json),
  inputs: parseJsonObject(row.inputs_json),
  allowedTools: parseOptionalTools(row.allowed_tools_json),
  activeVersion: row.active_version,
  status: parseStatus(row.status),
  runCount: row.run_count,
  failureCount: row.failure_count,
  lastRunAt: row.last_run_at ?? undefined,
  lastError: row.last_error ?? undefined,
  createdAt: row.created_at,
  updatedAt: row.updated_at
})

const nowIso = (): Effect.Effect<string> => DateTime.now.pipe(Effect.map(DateTime.formatIso))

const escapeRegex = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")

const promptMentionsSlug = (prompt: string, slug: string): boolean =>
  new RegExp(`(?<![a-z0-9-])${escapeRegex(slug)}(?:@v[1-9]\\d*)?(?![a-z0-9-])`, "u").test(prompt)

const visibleInSpace = (
  scriptSpaceId: string | null,
  callerSpaceId: string | null | undefined
): boolean => {
  if (scriptSpaceId === null) return true
  if (callerSpaceId === undefined || callerSpaceId === null) return false
  return scriptSpaceId === callerSpaceId
}

const normalizeAllowedToolsJson = (
  tools: ReadonlyArray<string> | null | undefined
): string | null | undefined => {
  if (tools === undefined) return undefined
  if (tools === null) return null
  return JSON.stringify([...new Set(tools.map((t) => t.trim()).filter(Boolean))].sort())
}

const matchesTerms = (row: SavedScriptRow, terms: ReadonlyArray<string>): boolean => {
  if (terms.length === 0) return true
  const haystack =
    `${row.slug} ${row.description} ${row.tags_json} ${row.inputs_json}`.toLowerCase()
  return terms.every((term) => haystack.includes(term))
}

export const readScriptState = Effect.fn("SavedScriptStore.readState")(function* (
  reader: WriterDeps["writer"]["reader"],
  slug: string
) {
  const [meta] = yield* reader<{ readonly state_version: number }>`
    SELECT state_version FROM saved_scripts WHERE slug = ${slug}
  `
  const rows = yield* reader<SavedScriptStateRow>`
    SELECT state_key, value_json FROM saved_script_state
    WHERE slug = ${slug}
    ORDER BY state_key ASC
  `
  const values: Record<string, Schema.Json> = {}
  for (const row of rows) {
    values[row.state_key] = parseJsonValue(row.value_json)
  }
  return { version: meta?.state_version ?? 0, values } satisfies SavedScriptStateSnapshot
})

export const commitScriptStateInTransaction = Effect.fn("SavedScriptStore.commitState")(function* (
  sql: WriterDeps["writer"]["sql"],
  entries: ReadonlyArray<ScriptStateBatchEntry>
) {
  if (entries.length === 0) return
  const now = yield* nowIso()
  for (const entry of entries) {
    const bumped = yield* sql<{ readonly state_version: number }>`
      UPDATE saved_scripts
      SET state_version = state_version + 1
      WHERE slug = ${entry.slug} AND state_version = ${entry.expectedVersion}
      RETURNING state_version
    `
    if (bumped.length === 0) {
      return yield* new SavedScriptStoreError({
        reason: "conflict",
        message: `Concurrent state update conflict on script "${entry.slug}". Retry the script.`
      })
    }
    for (const op of entry.ops) {
      if (op.kind === "delete") {
        yield* sql`
          DELETE FROM saved_script_state
          WHERE slug = ${entry.slug} AND state_key = ${op.key}
        `
      } else {
        const valueJson = JSON.stringify(op.value)
        yield* sql`
          INSERT INTO saved_script_state (slug, state_key, value_json, updated_at)
          VALUES (${entry.slug}, ${op.key}, ${valueJson}, ${now})
          ON CONFLICT(slug, state_key) DO UPDATE SET
            value_json = excluded.value_json,
            updated_at = excluded.updated_at
        `
      }
    }
    const [sizeRow] = yield* sql<{ readonly total_bytes: number | null }>`
      SELECT SUM(LENGTH(CAST(value_json AS BLOB))) AS total_bytes
      FROM saved_script_state
      WHERE slug = ${entry.slug}
    `
    const totalBytes = sizeRow?.total_bytes ?? 0
    if (totalBytes > MAX_TOTAL_STATE_BYTES) {
      return yield* new SavedScriptStoreError({
        reason: "invalid",
        message: `Total state size for script "${entry.slug}" (${totalBytes} bytes) exceeds ${MAX_TOTAL_STATE_BYTES} byte limit`
      })
    }
  }
})

export const recordScriptRunInTransaction = (
  sql: WriterDeps["writer"]["sql"],
  slug: string,
  now: string,
  error: string | null
): Effect.Effect<void, SqlError> =>
  sql`UPDATE saved_scripts
      SET run_count = run_count + 1,
          failure_count = failure_count + ${Number(error !== null)},
          last_run_at = ${now},
          last_error = ${error?.slice(0, 500) ?? null}
      WHERE slug = ${slug}`.pipe(Effect.asVoid)

export const makeSavedScriptStore = (deps: WriterDeps): SavedScriptStore["Service"] => {
  const { sql, reader, transact, snapshot } = deps.writer

  const save = (input: SaveScriptInput): Effect.Effect<SaveScriptResult, SavedScriptStoreError> => {
    if (!SAVED_SCRIPT_SLUG_PATTERN.test(input.slug)) {
      return Effect.fail(
        new SavedScriptStoreError({
          reason: "invalid",
          message: `Invalid script slug "${input.slug}". Use lowercase letters, digits, and hyphens.`
        })
      )
    }
    const codeSha = sha256Hex(input.code)

    return transact(
      Effect.gen(function* () {
        const now = yield* nowIso()
        const [existing] = yield* sql<SavedScriptRow>`
          SELECT * FROM saved_scripts WHERE slug = ${input.slug}
        `
        const resolvedSpaceId =
          input.spaceId === undefined ? (existing?.space_id ?? null) : input.spaceId
        const resolvedTagsJson =
          input.tags === undefined
            ? (existing?.tags_json ?? "[]")
            : JSON.stringify([...new Set(input.tags.map((t) => t.trim()).filter(Boolean))])
        const resolvedInputsJson =
          input.inputs === undefined
            ? (existing?.inputs_json ?? "{}")
            : JSON.stringify(input.inputs)
        const normalizedTools = normalizeAllowedToolsJson(input.allowedTools)
        const resolvedAllowedToolsJson =
          normalizedTools === undefined ? (existing?.allowed_tools_json ?? null) : normalizedTools

        if (existing !== undefined) {
          const [activeRev] = yield* sql<SavedScriptRevisionRow>`
            SELECT * FROM saved_script_revisions
            WHERE slug = ${input.slug} AND version = ${existing.active_version}
          `
          if (
            activeRev !== undefined &&
            activeRev.code_sha256 === codeSha &&
            activeRev.allowed_tools_json === resolvedAllowedToolsJson &&
            existing.description === input.description &&
            existing.tags_json === resolvedTagsJson &&
            existing.inputs_json === resolvedInputsJson &&
            existing.space_id === resolvedSpaceId &&
            existing.status === SAVED_SCRIPT_STATUS.active
          ) {
            return {
              script: toSummary(existing),
              created: false,
              unchanged: true,
              version: existing.active_version
            }
          }
        }

        let nextVersion = 1
        let created = true
        if (existing !== undefined) {
          created = false
          const [maxRow] = yield* sql<{ readonly max_v: number | null }>`
            SELECT MAX(version) AS max_v FROM saved_script_revisions WHERE slug = ${input.slug}
          `
          nextVersion = Math.max(existing.active_version, maxRow?.max_v ?? 0) + 1
          yield* sql`
            UPDATE saved_scripts
            SET space_id = ${resolvedSpaceId},
                description = ${input.description},
                tags_json = ${resolvedTagsJson},
                inputs_json = ${resolvedInputsJson},
                allowed_tools_json = ${resolvedAllowedToolsJson},
                active_version = ${nextVersion},
                status = ${SAVED_SCRIPT_STATUS.active},
                updated_at = ${now}
            WHERE slug = ${input.slug}
          `
        } else {
          yield* sql`
            INSERT INTO saved_scripts (
              slug, space_id, description, tags_json, inputs_json, allowed_tools_json,
              active_version, state_version, status, run_count, failure_count, created_at, updated_at
            ) VALUES (
              ${input.slug}, ${resolvedSpaceId}, ${input.description}, ${resolvedTagsJson},
              ${resolvedInputsJson}, ${resolvedAllowedToolsJson}, ${nextVersion}, 0,
              ${SAVED_SCRIPT_STATUS.active}, 0, 0, ${now}, ${now}
            )
          `
        }

        yield* sql`
          INSERT INTO saved_script_revisions (
            slug, version, code, code_sha256, allowed_tools_json, notes, created_at
          ) VALUES (
            ${input.slug}, ${nextVersion}, ${input.code}, ${codeSha},
            ${resolvedAllowedToolsJson}, ${input.notes ?? null}, ${now}
          )
        `

        const [saved] = yield* sql<SavedScriptRow>`
          SELECT * FROM saved_scripts WHERE slug = ${input.slug}
        `
        if (saved === undefined) {
          return yield* new SavedScriptStoreError({
            reason: "storage",
            message: `Saved script "${input.slug}" could not be reloaded`
          })
        }
        return {
          script: toSummary(saved),
          created,
          unchanged: false,
          version: nextVersion
        }
      })
    ).pipe(Effect.mapError(storageError(`Could not save script "${input.slug}"`)))
  }

  const get: SavedScriptStore["Service"]["get"] = (slug, version, options) =>
    snapshot(
      Effect.gen(function* () {
        const [row] = yield* reader<SavedScriptRow>`
          SELECT * FROM saved_scripts WHERE slug = ${slug}
        `
        if (row === undefined) return undefined
        if (options !== undefined && !visibleInSpace(row.space_id, options.spaceId)) {
          return undefined
        }
        const targetVersion = version ?? row.active_version
        const [rev] = yield* reader<SavedScriptRevisionRow>`
          SELECT * FROM saved_script_revisions
          WHERE slug = ${slug} AND version = ${targetVersion}
        `
        if (rev === undefined) return undefined
        const allRevs = yield* reader<SavedScriptRevisionMetaRow>`
          SELECT slug, version, code_sha256, allowed_tools_json, notes, created_at
          FROM saved_script_revisions
          WHERE slug = ${slug}
          ORDER BY version DESC
        `
        const keyRows = yield* reader<{ readonly state_key: string }>`
          SELECT state_key FROM saved_script_state WHERE slug = ${slug} ORDER BY state_key ASC
        `
        return {
          ...toSummary(row),
          allowedTools: parseOptionalTools(rev.allowed_tools_json),
          version: rev.version,
          code: rev.code,
          codeSha256: rev.code_sha256,
          notes: rev.notes ?? undefined,
          revisions: allRevs.map((r) => ({
            slug: r.slug,
            version: r.version,
            codeSha256: r.code_sha256,
            allowedTools: parseOptionalTools(r.allowed_tools_json),
            notes: r.notes ?? undefined,
            createdAt: r.created_at
          })),
          stateKeys: keyRows.map((k) => k.state_key)
        }
      })
    ).pipe(Effect.mapError(storageError(`Could not read script "${slug}"`)))

  const search: SavedScriptStore["Service"]["search"] = (options) =>
    snapshot(
      Effect.gen(function* () {
        const rows = yield* reader<SavedScriptRow>`
          SELECT * FROM saved_scripts ORDER BY slug ASC
        `
        const terms = (options.query ?? "")
          .toLowerCase()
          .trim()
          .split(/\s+/u)
          .filter((t) => t.length > 0)
        const callerSpaceId = options.spaceId ?? null
        const includeArchived = options.includeArchived === true
        const limit = options.limit ?? 50
        return rows
          .filter(
            (row) =>
              (includeArchived || row.status === SAVED_SCRIPT_STATUS.active) &&
              visibleInSpace(row.space_id, callerSpaceId) &&
              matchesTerms(row, terms)
          )
          .slice(0, limit)
          .map(toSummary)
      })
    ).pipe(Effect.mapError(storageError("Could not search saved scripts")))

  const rollback = (
    slug: string,
    version: number
  ): Effect.Effect<SavedScriptSummary, SavedScriptStoreError> =>
    transact(
      Effect.gen(function* () {
        const now = yield* nowIso()
        const [target] = yield* sql<{
          readonly version: number
          readonly allowed_tools_json: string | null
        }>`
          SELECT version, allowed_tools_json FROM saved_script_revisions
          WHERE slug = ${slug} AND version = ${version}
        `
        if (target === undefined) {
          return yield* new SavedScriptStoreError({
            reason: "not_found",
            message: `Script "${slug}" has no revision v${version}`
          })
        }
        yield* sql`
          UPDATE saved_scripts
          SET active_version = ${version},
              allowed_tools_json = ${target.allowed_tools_json},
              status = ${SAVED_SCRIPT_STATUS.active},
              updated_at = ${now}
          WHERE slug = ${slug}
        `
        const [updated] = yield* sql<SavedScriptRow>`
          SELECT * FROM saved_scripts WHERE slug = ${slug}
        `
        if (updated === undefined) {
          return yield* new SavedScriptStoreError({
            reason: "not_found",
            message: `Script "${slug}" not found`
          })
        }
        return toSummary(updated)
      })
    ).pipe(Effect.mapError(storageError(`Could not roll back script "${slug}"`)))

  const setStatus = (
    slug: string,
    status: SavedScriptStatus
  ): Effect.Effect<SavedScriptSummary, SavedScriptStoreError> =>
    transact(
      Effect.gen(function* () {
        const now = yield* nowIso()
        yield* sql`
          UPDATE saved_scripts SET status = ${status}, updated_at = ${now} WHERE slug = ${slug}
        `
        const [updated] = yield* sql<SavedScriptRow>`
          SELECT * FROM saved_scripts WHERE slug = ${slug}
        `
        if (updated === undefined) {
          return yield* new SavedScriptStoreError({
            reason: "not_found",
            message: `Script "${slug}" not found`
          })
        }
        return toSummary(updated)
      })
    ).pipe(Effect.mapError(storageError(`Could not update status of script "${slug}"`)))

  const remove = (slug: string): Effect.Effect<boolean, SavedScriptStoreError> =>
    transact(
      Effect.gen(function* () {
        const existing = yield* sql<{ readonly slug: string }>`
          SELECT slug FROM saved_scripts WHERE slug = ${slug}
        `
        if (existing.length === 0) return false
        yield* sql`DELETE FROM saved_scripts WHERE slug = ${slug}`
        return true
      })
    ).pipe(Effect.mapError(storageError(`Could not delete script "${slug}"`)))

  const dependents = (slug: string): Effect.Effect<SavedScriptDependents, SavedScriptStoreError> =>
    snapshot(
      Effect.gen(function* () {
        const autoRows = yield* reader<{
          readonly name: string
          readonly enabled: number
          readonly prompt: string
        }>`SELECT name, enabled, prompt FROM scheduled_tasks WHERE builtin = 0`
        const automations = autoRows
          .filter((row) => promptMentionsSlug(row.prompt, slug))
          .map((row) => ({ name: row.name, enabled: row.enabled === 1 }))

        const revRows = yield* reader<{
          readonly slug: string
          readonly version: number
          readonly code: string
        }>`
          SELECT r.slug, r.version, r.code
          FROM saved_script_revisions AS r
          JOIN saved_scripts AS s ON s.slug = r.slug AND s.active_version = r.version
          WHERE s.status = ${SAVED_SCRIPT_STATUS.active} AND s.slug <> ${slug}
        `
        const scripts = revRows
          .filter((row) => extractSubScriptRefs(row.code).some((ref) => ref.slug === slug))
          .map((row) => ({ slug: row.slug, version: row.version }))

        const wfRows = yield* reader<{
          readonly script_ref: string
          readonly saved_script_ref: string
          readonly status: string
        }>`
          SELECT script_ref, saved_script_ref, status FROM code_mode_scripts
          WHERE saved_script_ref IS NOT NULL
        `
        const workflows = wfRows
          .filter(
            (row) =>
              (row.status === WORKFLOW_STATUS.running ||
                row.status === WORKFLOW_STATUS.failed ||
                row.status === WORKFLOW_STATUS.needs_attention) &&
              parseSavedScriptRef(row.saved_script_ref)?.slug === slug
          )
          .map((row) => row.script_ref)

        return { automations, scripts, workflows }
      })
    ).pipe(Effect.mapError(storageError(`Could not inspect dependents for script "${slug}"`)))

  const recordRun: SavedScriptStore["Service"]["recordRun"] = (input) =>
    transact(
      Effect.flatMap(nowIso(), (now) =>
        recordScriptRunInTransaction(
          sql,
          input.slug,
          now,
          input.ok ? null : (input.error ?? "Failed")
        )
      )
    ).pipe(Effect.mapError(storageError(`Could not record run for script "${input.slug}"`)))

  const loadState: SavedScriptStore["Service"]["loadState"] = (slug) =>
    snapshot(readScriptState(reader, slug)).pipe(
      Effect.mapError(storageError(`Could not load state for script "${slug}"`))
    )

  const commitStateBatch: SavedScriptStore["Service"]["commitStateBatch"] = (entries) =>
    transact(
      commitScriptStateInTransaction(
        sql,
        entries.filter((entry) => entry.ops.length > 0)
      )
    ).pipe(Effect.mapError(storageError("Could not commit script state")))

  const clearState = (slug: string): Effect.Effect<number, SavedScriptStoreError> =>
    transact(
      Effect.gen(function* () {
        const [countRow] = yield* sql<{ readonly cnt: number }>`
          SELECT COUNT(*) AS cnt FROM saved_script_state WHERE slug = ${slug}
        `
        yield* sql`DELETE FROM saved_script_state WHERE slug = ${slug}`
        yield* sql`
          UPDATE saved_scripts SET state_version = state_version + 1 WHERE slug = ${slug}
        `
        return countRow?.cnt ?? 0
      })
    ).pipe(Effect.mapError(storageError(`Could not clear state for script "${slug}"`)))

  return SavedScriptStore.of({
    save,
    get,
    search,
    rollback,
    setStatus,
    remove,
    dependents,
    recordRun,
    loadState,
    commitStateBatch,
    clearState
  })
}
