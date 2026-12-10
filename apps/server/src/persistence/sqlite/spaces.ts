import type { Row } from "effect/unstable/sql/SqlConnection"
import type { SqlClient } from "effect/unstable/sql"
import type { Statement } from "effect/unstable/sql/Statement"
import {
  CreateSpaceInputSchema,
  SpaceArchiveResponseSchema,
  UpdateSpaceInputSchema
} from "@arden-hq/protocol/effect/spaces"
import { DateTime, Effect, Schema, type SchemaAST } from "effect"
import {
  type CreateSpaceInput,
  DEFAULT_SPACE_PROACTIVITY,
  DEFAULT_TASK_INFERENCE_POLICY,
  SPACE_CHANGE,
  SPACE_EXPECTED,
  SPACE_INSTRUCTIONS_INPUT,
  SPACE_KIND,
  SPACE_PROACTIVITY,
  type SpaceChange,
  type SpaceKind,
  type SpaceProactivity,
  type TaskInferencePolicy,
  type UpdateSpaceInput
} from "@arden-hq/protocol/spaces"

import type { MutationOperationIdentity } from "../tools/mutation-receipt.js"
import { WorkStoreError } from "../work/store.js"
import { actsAsPersonSql } from "./authority-sql.js"
import {
  archiveRefusal,
  type FreeSpacePage,
  INSTRUCTIONS_SOURCE,
  type SpaceBindingRow,
  type SpaceInstructionsSource,
  type SpaceRecord,
  SpaceStore,
  SpaceStoreError
} from "../spaces/store.js"
import { captureMutationVersions } from "./mutation-links.js"
import { chatHasActiveWork } from "./session-archive.js"
import { decodeRow, type SpaceRow, storeError } from "./space-row.js"
import { makeSpaceJobSql } from "./space-jobs.js"
import { makeSpaceLists, makeSpaceReads } from "./space-read.js"
import { taskJobId } from "../space-job-id.js"
import { nextId, type PersistenceDeps } from "./deps.js"
import { mintFreeRef, REF_OWNER } from "./ref-mint.js"
import { pauseForArchivedSpace } from "./automation-auto-pause.js"
import { recordedHistoryReader } from "./recorded-history.js"
import { runMayActSql } from "./run-liveness.js"
import { storedMark, type StoredMarkLook } from "../spaces/mark.js"
import { preserveOrMap, requireNonEmpty } from "./store-helpers.js"

const SPACE_COLS =
  "space_id, space_ref, name, instructions, instructions_source, page_path, page_id, inference_policy, proactivity, mark, kind, created_at, updated_at, archived_at"

const strict: SchemaAST.ParseOptions = { onExcessProperty: "error" }

const preserveSpace = (op: SpaceStoreError["operation"], message: string, spaceId?: string) =>
  preserveOrMap(
    (cause): cause is SpaceStoreError => cause instanceof SpaceStoreError,
    (cause) => storeError(op, "storage", message, spaceId, cause)
  )

const validId = (spaceId: string, op: SpaceStoreError["operation"]) =>
  requireNonEmpty(spaceId, (cause) =>
    storeError(op, "invalid", "Space id must not be empty", undefined, cause)
  )

const instructionsColumns = (
  input: CreateSpaceInput["instructions"]
): {
  readonly instructions: string | null
  readonly instructions_source: SpaceInstructionsSource | null
} => {
  switch (input.kind) {
    case SPACE_INSTRUCTIONS_INPUT.unwritten:
      return { instructions: null, instructions_source: null }
    case SPACE_INSTRUCTIONS_INPUT.cleared:
      return { instructions: null, instructions_source: INSTRUCTIONS_SOURCE.manual }
    case SPACE_INSTRUCTIONS_INPUT.written:
      return {
        instructions: input.text.trim() || null,
        instructions_source: INSTRUCTIONS_SOURCE.manual
      }
  }
}

interface SpaceEdit {
  readonly name: string
  readonly instructions: string | null
  readonly instructions_source: SpaceInstructionsSource | null
  readonly mark: StoredMarkLook | null
  readonly inference: TaskInferencePolicy
  readonly proactivity: SpaceProactivity
}

const proactivityForInference = (enabled: boolean, current: SpaceProactivity): SpaceProactivity => {
  if (!enabled) return SPACE_PROACTIVITY.notify
  return current === SPACE_PROACTIVITY.notify ? SPACE_PROACTIVITY.prepare : current
}

const applySpaceChanges = (current: SpaceRecord, changes: ReadonlyArray<SpaceChange>): SpaceEdit =>
  changes.reduce<SpaceEdit>(
    (edit, change) => {
      switch (change.kind) {
        case SPACE_CHANGE.name:
          return { ...edit, name: change.name }
        case SPACE_CHANGE.instructions:
          return { ...edit, ...instructionsColumns(change.instructions) }
        case SPACE_CHANGE.mark:
          return { ...edit, mark: storedMark(change.mark) }
        case SPACE_CHANGE.inference:
          return {
            ...edit,
            inference: change.inference,
            proactivity: proactivityForInference(change.inference.enabled, edit.proactivity)
          }
        case SPACE_CHANGE.proactivity:
          return {
            ...edit,
            proactivity: change.proactivity,
            inference: { enabled: change.proactivity !== SPACE_PROACTIVITY.notify }
          }
      }
    },
    {
      name: current.name,
      instructions: current.instructions,
      instructions_source: current.instructions_source,
      mark: current.mark,
      inference: current.inference,
      proactivity: current.proactivity
    }
  )

const assertPersonRun = Effect.fn("RunPolicy.assertPerson")(function* (
  sql: SqlClient.SqlClient,
  runId: string
) {
  const rows = yield* sql`SELECT 1 FROM chat_runs AS run
    WHERE run.run_id = ${runId} AND ${runMayActSql(sql, "run")}
      AND ${actsAsPersonSql(sql, sql`run.authority_json`)}`.pipe(
    Effect.mapError(
      (cause) =>
        new WorkStoreError({
          reason: "conflict",
          message: "Could not inspect Chat control authority",
          cause
        })
    )
  )
  if (rows.length === 0) {
    return yield* new WorkStoreError({
      reason: "conflict",
      message:
        "This control requires the person's own Chat, still running or with work still running; workers cannot change their own standing authority"
    })
  }
})

const archiveSpaceChats = (sql: SqlClient.SqlClient, spaceId: string, at: string): Statement<Row> =>
  sql`UPDATE sessions
    SET archived_at = ${at},
        metadata = json_set(COALESCE(metadata, '{}'), '$.archived_with_space', json('true'))
    WHERE space_id = ${spaceId} AND archived_at IS NULL`

const restoreSpaceChats = (sql: SqlClient.SqlClient, spaceId: string): Statement<Row> =>
  sql`UPDATE sessions
    SET archived_at = NULL, metadata = json_remove(metadata, '$.archived_with_space')
    WHERE space_id = ${spaceId} AND archived_at IS NOT NULL
      AND json_extract(metadata, '$.archived_with_space') = 1`

const generatedInstructionsSchema = Schema.Trim.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(20_000)
)

export const makeSpaceStore = ({
  writer,
  sessionEvents,
  reader
}: Pick<PersistenceDeps, "writer" | "sessionEvents" | "reader">): SpaceStore["Service"] => {
  const sql = writer.sql
  const cols = sql.literal(SPACE_COLS)
  const spaceJobs = makeSpaceJobSql(sql, sessionEvents)
  const { list, listArchived } = makeSpaceLists(sql)
  const { overview, detail, detailSummary } = makeSpaceReads(reader)

  const releaseFromArchived = (pageId: string, pagePath: string, now: string) => sql`
    UPDATE spaces SET page_id = NULL, page_path = NULL, updated_at = ${now}
    WHERE archived_at IS NOT NULL AND (page_id = ${pageId} OR page_path = ${pagePath})`

  const get = Effect.fn("SqliteSpaceStore.get")(function* (
    spaceId: string,
    includeArchived = false
  ) {
    const validSpaceId = yield* validId(spaceId, "get")
    const rows = yield* sql<SpaceRow>`
      SELECT ${cols} FROM spaces
      WHERE space_id = ${validSpaceId} AND (${includeArchived ? 1 : 0} = 1 OR archived_at IS NULL)
      LIMIT 1`.pipe(Effect.mapError(preserveSpace("get", "Could not load Space", validSpaceId)))
    return rows[0] === undefined ? null : yield* decodeRow(rows[0], "get")
  })

  const getByRef = Effect.fn("SqliteSpaceStore.getByRef")(function* (
    spaceRef: string,
    includeArchived = false
  ) {
    const validRef = yield* requireNonEmpty(spaceRef, (cause) =>
      storeError("get", "invalid", "Space ref must not be empty", undefined, cause)
    )
    const rows = yield* sql<SpaceRow>`
      SELECT ${cols} FROM spaces
      WHERE space_ref = ${validRef} AND (${includeArchived ? 1 : 0} = 1 OR archived_at IS NULL)
      LIMIT 1`.pipe(Effect.mapError(preserveSpace("get", "Could not load Space")))
    return rows[0] === undefined ? null : yield* decodeRow(rows[0], "get")
  })

  return SpaceStore.of({
    history: recordedHistoryReader({ writer, reader }, "space"),
    list,
    listArchived,
    detail,
    detailSummary,
    overview,
    get,
    getByRef,
    activeBindings: Effect.fn("SqliteSpaceStore.activeBindings")(function* () {
      return yield* sql<SpaceBindingRow>`
        SELECT space_id, page_id, page_path FROM spaces
        WHERE archived_at IS NULL AND (page_id IS NOT NULL OR page_path IS NOT NULL)`.pipe(
        Effect.mapError(preserveSpace("page_binding", "Could not read the Spaces' Memory pages"))
      )
    }),
    create: Effect.fn("SqliteSpaceStore.create")(function* (
      input: CreateSpaceInput,
      mutation?: MutationOperationIdentity
    ) {
      const valid = yield* Schema.decodeUnknownEffect(CreateSpaceInputSchema)(input, strict).pipe(
        Effect.mapError((cause) =>
          storeError("create", "invalid", "Invalid Space", undefined, cause)
        )
      )
      const name = valid.name
      const nameKey = name.toLowerCase()
      const { instructions, instructions_source: instructionsSource } = instructionsColumns(
        valid.instructions
      )
      return yield* writer
        .transact(
          Effect.gen(function* () {
            const existing = yield* sql<SpaceRow>`
              SELECT ${cols} FROM spaces WHERE name_key = ${nameKey} AND archived_at IS NULL LIMIT 1`
            if (existing[0] !== undefined) {
              return yield* storeError(
                "create",
                "conflict",
                "An active Space already has that name. Pick another.",
                existing[0].space_id
              )
            }
            const spaceId = yield* nextId
            const spaceRef = yield* mintFreeRef(sql, REF_OWNER.spaces, name, spaceId)
            const recordVersions = yield* captureMutationVersions(sql, {
              domain: "space",
              id: spaceId,
              identity: mutation
            })
            const timestamp = DateTime.formatIso(yield* DateTime.now)
            const created = yield* sql<SpaceRow>`
              INSERT INTO spaces (
                space_id, space_ref, name, name_key, instructions, instructions_source,
                page_path, page_id, inference_policy, proactivity, created_at, updated_at, archived_at
              ) VALUES (
                ${spaceId}, ${spaceRef}, ${name}, ${nameKey}, ${instructions}, ${instructionsSource},
                NULL, NULL, ${JSON.stringify(DEFAULT_TASK_INFERENCE_POLICY)}, ${DEFAULT_SPACE_PROACTIVITY}, ${timestamp}, ${timestamp}, NULL
              ) RETURNING ${cols}`
            yield* recordVersions
            const row = created[0]
            return row === undefined
              ? yield* storeError("create", "storage", "Created Space was not returned", spaceId)
              : yield* decodeRow(row, "create")
          })
        )
        .pipe(Effect.mapError(preserveSpace("create", "Could not complete Space creation")))
    }),
    update: Effect.fn("SqliteSpaceStore.update")(function* (
      spaceId: string,
      input: UpdateSpaceInput,
      runId?: string,
      toolCallId?: string
    ) {
      const validSpaceId = yield* validId(spaceId, "update")
      const valid = yield* Schema.decodeUnknownEffect(UpdateSpaceInputSchema)(input, strict).pipe(
        Effect.mapError((cause) =>
          storeError("update", "invalid", "Invalid Space update", validSpaceId, cause)
        )
      )
      const now = DateTime.formatIso(yield* DateTime.now)
      return yield* writer
        .transact(
          Effect.gen(function* () {
            const recordVersions = yield* captureMutationVersions(sql, {
              domain: "space",
              id: validSpaceId,
              identity:
                runId !== undefined && toolCallId !== undefined ? { runId, toolCallId } : undefined
            })
            if (runId !== undefined) {
              yield* assertPersonRun(sql, runId).pipe(
                Effect.mapError((cause) =>
                  storeError("update", "conflict", cause.message, validSpaceId, cause)
                )
              )
            }
            const rows = yield* sql<SpaceRow>`
              SELECT ${cols} FROM spaces WHERE space_id = ${validSpaceId} AND archived_at IS NULL LIMIT 1`
            const row = rows[0]
            if (row === undefined) return null
            const current = yield* decodeRow(row, "update")
            if (
              valid.expected.kind === SPACE_EXPECTED.at &&
              valid.expected.updated_at !== current.updated_at
            ) {
              return yield* storeError(
                "update",
                "conflict",
                "This Space changed. Reload it and try again.",
                validSpaceId
              )
            }
            const updatedAt =
              now > current.updated_at
                ? now
                : DateTime.formatIso(
                    DateTime.add(DateTime.makeUnsafe(current.updated_at), { milliseconds: 1 })
                  )
            const edit = applySpaceChanges(current, valid.changes)
            const nameKey = edit.name.toLowerCase()
            const duplicate = yield* sql<{ readonly space_id: string }>`
              SELECT space_id FROM spaces
              WHERE name_key = ${nameKey} AND space_id != ${validSpaceId} AND archived_at IS NULL LIMIT 1`
            if (duplicate.length > 0) {
              return yield* storeError(
                "update",
                "conflict",
                "An active Space already has that name. Pick another.",
                validSpaceId
              )
            }
            const inferencePolicy =
              edit.inference.enabled === current.inference.enabled
                ? row.inference_policy
                : JSON.stringify(edit.inference)
            const updated = yield* sql<SpaceRow>`
              UPDATE spaces
              SET name = ${edit.name}, name_key = ${nameKey},
                  instructions = ${edit.instructions}, instructions_source = ${edit.instructions_source},
                  mark = ${edit.mark === null ? null : JSON.stringify(edit.mark)},
                  inference_policy = ${inferencePolicy},
                  proactivity = ${edit.proactivity},
                  updated_at = ${updatedAt}
              WHERE space_id = ${validSpaceId} AND archived_at IS NULL
              RETURNING ${cols}`
            const next = updated[0]
            if (next === undefined) return null
            yield* recordVersions
            return yield* decodeRow(next, "update")
          })
        )
        .pipe(Effect.mapError(preserveSpace("update", "Could not update Space", validSpaceId)))
    }),
    setGeneratedInstructions: Effect.fn("SqliteSpaceStore.setGeneratedInstructions")(function* (
      spaceId: string,
      instructions: string
    ) {
      const validSpaceId = yield* validId(spaceId, "update")
      const valid = yield* Schema.decodeUnknownEffect(generatedInstructionsSchema)(
        instructions
      ).pipe(
        Effect.mapError((cause) =>
          storeError(
            "update",
            "invalid",
            "Arden’s draft of the Space instructions was not usable. Try again.",
            validSpaceId,
            cause
          )
        )
      )
      const now = DateTime.formatIso(yield* DateTime.now)
      return yield* writer
        .transact(
          Effect.gen(function* () {
            const updated = yield* sql<SpaceRow>`
              UPDATE spaces
              SET instructions = ${valid}, instructions_source = 'generated', updated_at = ${now}
              WHERE space_id = ${validSpaceId} AND archived_at IS NULL
                AND (instructions_source IS NULL OR instructions_source = 'generated')
                AND instructions IS NOT ${valid}
              RETURNING ${cols}`
            return updated[0] === undefined
              ? yield* get(validSpaceId)
              : yield* decodeRow(updated[0], "update")
          })
        )
        .pipe(
          Effect.mapError(
            preserveSpace("update", "Could not store generated Space instructions", validSpaceId)
          )
        )
    }),
    setPinned: Effect.fn("SqliteSpaceStore.setPinned")(function* (spaceIds: ReadonlyArray<string>) {
      yield* writer
        .transact(
          Effect.gen(function* () {
            yield* sql`UPDATE spaces SET pinned_position = NULL WHERE pinned_position IS NOT NULL`
            for (const [position, spaceId] of [...new Set(spaceIds)].entries()) {
              yield* sql`UPDATE spaces SET pinned_position = ${position}
                         WHERE space_id = ${spaceId} AND archived_at IS NULL`
            }
          })
        )
        .pipe(Effect.mapError(preserveSpace("update", "Could not save the Spaces' order")))
    }),
    bindPage: Effect.fn("SqliteSpaceStore.bindPage")(function* (
      spaceId: string,
      { pageId, pagePath }: FreeSpacePage
    ) {
      const now = DateTime.formatIso(yield* DateTime.now)
      return yield* writer
        .transact(
          Effect.gen(function* () {
            const current = yield* get(spaceId)
            if (current === null) return null
            if (current.page_id === pageId && current.page_path === pagePath) return current
            yield* releaseFromArchived(pageId, pagePath, now)
            const rows = yield* sql<SpaceRow>`
              UPDATE spaces SET page_id = ${pageId}, page_path = ${pagePath}, updated_at = ${now}
              WHERE space_id = ${spaceId} AND archived_at IS NULL RETURNING ${cols}`
            return rows[0] === undefined ? null : yield* decodeRow(rows[0], "page")
          })
        )
        .pipe(Effect.mapError(preserveSpace("page", "Could not bind Space page", spaceId)))
    }),
    archive: Effect.fn("SqliteSpaceStore.archive")(function* (
      spaceId: string,
      mutation?: MutationOperationIdentity
    ) {
      const validSpaceId = yield* validId(spaceId, "archive")
      const timestamp = DateTime.formatIso(yield* DateTime.now)
      return yield* writer
        .transact(
          Effect.gen(function* () {
            const recordVersions = yield* captureMutationVersions(sql, {
              domain: "space",
              id: validSpaceId,
              identity: mutation
            })
            const active = yield* sql<{ readonly kind: SpaceKind }>`
              SELECT kind FROM spaces WHERE space_id = ${validSpaceId} AND archived_at IS NULL LIMIT 1`
            if (active[0] === undefined) return null
            const refusal = archiveRefusal(active[0])
            if (refusal !== undefined)
              return yield* storeError("archive", "conflict", refusal, validSpaceId)
            const busy = yield* sql`SELECT 1 FROM sessions AS s
              WHERE s.space_id = ${validSpaceId} AND s.archived_at IS NULL
                AND ${chatHasActiveWork(sql, sql`s`)} LIMIT 1`
            if (busy.length > 0) {
              return yield* storeError(
                "archive",
                "conflict",
                "A chat on this Space has work running",
                validSpaceId
              )
            }
            yield* sql`
              UPDATE spaces SET archived_at = ${timestamp}, updated_at = ${timestamp}, pinned_position = NULL
              WHERE space_id = ${validSpaceId} AND archived_at IS NULL`
            yield* spaceJobs.stopSpaceTasks(validSpaceId)
            yield* pauseForArchivedSpace({ sql, sessionEvents, spaceId: validSpaceId, mutation })
            yield* archiveSpaceChats(sql, validSpaceId, timestamp)
            const response = yield* Schema.decodeUnknownEffect(SpaceArchiveResponseSchema)({
              status: "archived",
              space_id: validSpaceId
            })
            yield* recordVersions
            return response
          })
        )
        .pipe(
          Effect.mapError(
            preserveSpace("archive", "Could not complete Space archive", validSpaceId)
          )
        )
    }),
    restore: Effect.fn("SqliteSpaceStore.restore")(function* (
      spaceId: string,
      page: FreeSpacePage | null
    ) {
      const validSpaceId = yield* validId(spaceId, "restore")
      const now = DateTime.formatIso(yield* DateTime.now)
      return yield* writer
        .transact(
          Effect.gen(function* () {
            const archived = yield* sql<SpaceRow>`
              SELECT ${cols} FROM spaces WHERE space_id = ${validSpaceId} AND archived_at IS NOT NULL LIMIT 1`
            const row = archived[0]
            if (row === undefined) return null
            const duplicate = yield* sql<{ readonly space_id: string }>`
              SELECT space_id FROM spaces
              WHERE name_key = ${row.name.toLowerCase()} AND space_id != ${validSpaceId} AND archived_at IS NULL LIMIT 1`
            if (duplicate.length > 0) {
              return yield* storeError(
                "restore",
                "conflict",
                "An active Space already has that name. Pick another.",
                validSpaceId
              )
            }
            if (page !== null) yield* releaseFromArchived(page.pageId, page.pagePath, now)
            const restored = yield* sql<SpaceRow>`
              UPDATE spaces
              SET archived_at = NULL, page_id = ${page?.pageId ?? null},
                  page_path = ${page?.pagePath ?? null}, updated_at = ${now}
              WHERE space_id = ${validSpaceId} AND archived_at IS NOT NULL
              RETURNING ${cols}`
            if (restored[0] === undefined) return null
            yield* restoreSpaceChats(sql, validSpaceId)
            return yield* decodeRow(restored[0], "restore")
          })
        )
        .pipe(Effect.mapError(preserveSpace("restore", "Could not restore Space", validSpaceId)))
    }),
    permanentDelete: Effect.fn("SqliteSpaceStore.permanentDelete")(function* (spaceId: string) {
      const validSpaceId = yield* validId(spaceId, "delete")
      return yield* writer
        .transact(
          Effect.gen(function* () {
            const existing = yield* sql<{
              readonly kind: SpaceKind
              readonly archived_at: string | null
            }>`
              SELECT kind, archived_at FROM spaces WHERE space_id = ${validSpaceId} LIMIT 1`
            const row = existing[0]
            if (row === undefined || row.archived_at === null) return false
            if (row.kind === SPACE_KIND.main) {
              return yield* storeError(
                "delete",
                "conflict",
                "The Main Space cannot be deleted.",
                validSpaceId
              )
            }
            const now = DateTime.formatIso(yield* DateTime.now)
            yield* spaceJobs.stopSpaceTasks(validSpaceId)
            const taskRows = yield* sql<{ readonly item_id: string }>`
              SELECT item_id FROM space_tasks WHERE space_id = ${validSpaceId}`
            const scheduledRows = yield* sql<{ readonly task_id: string }>`
              SELECT task_id FROM scheduled_tasks WHERE owner_space_id = ${validSpaceId}`
            const ownedJobIds = [
              ...new Set([
                ...taskRows.map((t) => taskJobId(t.item_id)),
                ...scheduledRows.map((t) => t.task_id)
              ])
            ]
            if (ownedJobIds.length > 0) {
              yield* sql`UPDATE automation_runs
                SET status = 'superseded',
                    ended_at = COALESCE(ended_at, ${now}),
                    error = COALESCE(error, 'Space was permanently deleted')
                WHERE task_id IN ${sql.in(ownedJobIds)} AND status = 'running'`
              yield* sql`DELETE FROM automation_event_queue
                WHERE task_id IN ${sql.in(ownedJobIds)}`
            }
            yield* sql`DELETE FROM space_conversations WHERE space_id = ${validSpaceId}`
            yield* sql`UPDATE sessions
              SET space_id = NULL,
                  metadata = CASE
                    WHEN metadata IS NOT NULL AND json_valid(metadata)
                      THEN json_remove(metadata, '$.archived_with_space')
                    ELSE metadata
                  END
              WHERE space_id = ${validSpaceId}`
            yield* sql`DELETE FROM permission_rules
              WHERE list_kind = 'space' AND space_id = ${validSpaceId}`
            if (ownedJobIds.length > 0) {
              yield* sql`DELETE FROM scheduled_tasks WHERE task_id IN ${sql.in(ownedJobIds)}`
            }
            const removed = yield* sql<{ readonly space_id: string }>`
              DELETE FROM spaces
              WHERE space_id = ${validSpaceId} AND archived_at IS NOT NULL
              RETURNING space_id`
            return removed.length > 0
          })
        )
        .pipe(
          Effect.mapError(
            preserveSpace("delete", "Could not permanently delete Space", validSpaceId)
          )
        )
    })
  })
}
