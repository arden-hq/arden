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
  DEFAULT_TASK_INFERENCE_POLICY,
  SPACE_CHANGE,
  SPACE_EXPECTED,
  SPACE_INSTRUCTIONS_INPUT,
  type SpaceChange,
  type SpaceKind,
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
import { decodeRow, type SpaceJobSql, type SpaceRow, storeError } from "./space-row.js"
import { makeSpaceJobSql } from "./space-jobs.js"
import { makeSpaceLists, makeSpaceReads } from "./space-read.js"
import { nextId, type PersistenceDeps } from "./deps.js"
import { pauseForArchivedSpace } from "./automation-auto-pause.js"
import { recordedHistoryReader } from "./recorded-history.js"
import { runMayActSql } from "./run-liveness.js"
import { storedMark, type StoredMarkLook } from "../spaces/mark.js"

interface InstructionsColumns {
  readonly instructions: string | null
  readonly instructions_source: SpaceInstructionsSource | null
}

const instructionsColumns = (input: CreateSpaceInput["instructions"]) => {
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

interface SpaceEdit extends InstructionsColumns {
  readonly name: string
  readonly mark: StoredMarkLook | null
  readonly instructionsChanged: boolean
}

const applyChange = (edit: SpaceEdit, change: SpaceChange): SpaceEdit => {
  switch (change.kind) {
    case SPACE_CHANGE.name:
      return { ...edit, name: change.name }
    case SPACE_CHANGE.instructions:
      return { ...edit, ...instructionsColumns(change.instructions), instructionsChanged: true }
    case SPACE_CHANGE.mark:
      return { ...edit, mark: storedMark(change.mark) }
  }
}

const applySpaceChanges = (current: SpaceRecord, changes: ReadonlyArray<SpaceChange>): SpaceEdit =>
  changes.reduce(applyChange, {
    name: current.name,
    instructions: current.instructions,
    instructions_source: current.instructions_source,
    mark: current.mark,
    instructionsChanged: false
  })

const failure = (message: string, cause?: unknown) =>
  new WorkStoreError({ reason: "conflict", message, ...(cause === undefined ? {} : { cause }) })

const assertPersonRun = Effect.fn("RunPolicy.assertPerson")(function* (
  sql: SqlClient.SqlClient,
  runId: string
) {
  const rows = yield* sql`SELECT 1 FROM chat_runs AS run
    WHERE run.run_id = ${runId} AND ${runMayActSql(sql, "run")}
      AND ${actsAsPersonSql(sql, sql`run.authority_json`)}`.pipe(
    Effect.mapError((cause) => failure("Could not inspect Chat control authority", cause))
  )
  if (rows.length === 0)
    return yield* failure(
      "This control requires the person's own Chat, still running or with work still running; workers cannot change their own standing authority"
    )
})

const strict: SchemaAST.ParseOptions = { onExcessProperty: "error" }

const makeSpaceUpdate = ({ writer }: Pick<PersistenceDeps, "writer">) => {
  const sql = writer.sql
  const update = Effect.fn("SqliteSpaceStore.update")(function* (
    spaceId: string,
    input: UpdateSpaceInput,
    runId?: string,
    toolCallId?: string
  ) {
    const validSpaceId = yield* Schema.decodeUnknownEffect(Schema.NonEmptyString)(spaceId).pipe(
      Effect.mapError((cause) =>
        storeError("update", "invalid", "Space id must not be empty", undefined, cause)
      )
    )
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
          if (runId !== undefined)
            yield* assertPersonRun(sql, runId).pipe(
              Effect.mapError((cause) =>
                storeError("update", "conflict", cause.message, validSpaceId, cause)
              )
            )
          const rows = yield* sql<SpaceRow & { readonly policy_generation: number }>`
        SELECT space_id, name, instructions, instructions_source, page_path, page_id,
               inference_policy, mark, kind, created_at, updated_at, archived_at,
               policy_generation
        FROM spaces
        WHERE space_id = ${validSpaceId} AND archived_at IS NULL
        LIMIT 1
      `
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
          const name = edit.name
          const nameKey = name.toLowerCase()
          const duplicate = yield* sql<{ readonly space_id: string }>`
        SELECT space_id FROM spaces
        WHERE name_key = ${nameKey}
          AND space_id != ${validSpaceId}
          AND archived_at IS NULL
        LIMIT 1
      `
          if (duplicate.length > 0) {
            return yield* storeError(
              "update",
              "conflict",
              "An active Space already has that name. Pick another.",
              validSpaceId
            )
          }
          const instructions = edit.instructions
          const instructionsSource = edit.instructions_source
          const mark = edit.mark
          const updated = yield* sql<SpaceRow>`
        UPDATE spaces
        SET name = ${name}, name_key = ${nameKey},
            instructions = ${instructions}, instructions_source = ${instructionsSource},
            mark = ${mark === null ? null : JSON.stringify(mark)},
            updated_at = ${updatedAt}
        WHERE space_id = ${validSpaceId} AND archived_at IS NULL
        RETURNING space_id, name, instructions, instructions_source, page_path, page_id,
                  inference_policy, mark, kind, created_at, updated_at, archived_at
      `
          const next = updated[0]
          if (next === undefined) return null
          yield* recordVersions
          return yield* decodeRow(next, "update")
        })
      )
      .pipe(
        Effect.mapError((cause) =>
          cause instanceof SpaceStoreError
            ? cause
            : storeError("update", "storage", "Could not update Space", validSpaceId, cause)
        )
      )
  })
  return update
}

const archiveSpaceChats = (
  sql: SqlClient.SqlClient,
  spaceId: string,
  at: string
): Statement<Row> => sql`
  UPDATE sessions
  SET archived_at = ${at},
    metadata = json_set(COALESCE(metadata, '{}'), '$.archived_with_space', json('true'))
  WHERE space_id = ${spaceId} AND archived_at IS NULL`

const restoreSpaceChats = (sql: SqlClient.SqlClient, spaceId: string): Statement<Row> => sql`
  UPDATE sessions
  SET archived_at = NULL, metadata = json_remove(metadata, '$.archived_with_space')
  WHERE space_id = ${spaceId} AND archived_at IS NOT NULL
    AND json_extract(metadata, '$.archived_with_space') = 1`

const makeSpaceArchive = ({
  writer,
  sessionEvents,
  spaceJobs
}: Pick<PersistenceDeps, "writer" | "sessionEvents"> & {
  readonly spaceJobs: SpaceJobSql
}) => {
  const sql = writer.sql
  const archive = Effect.fn("SqliteSpaceStore.archive")(function* (
    spaceId: string,
    mutation?: MutationOperationIdentity
  ) {
    const validSpaceId = yield* Schema.decodeUnknownEffect(Schema.NonEmptyString)(spaceId).pipe(
      Effect.mapError((cause) =>
        storeError("archive", "invalid", "Space id must not be empty", undefined, cause)
      )
    )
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
        SELECT kind FROM spaces
        WHERE space_id = ${validSpaceId} AND archived_at IS NULL
        LIMIT 1
      `.pipe(
            Effect.mapError((cause) =>
              storeError("archive", "storage", "Could not read Space", validSpaceId, cause)
            )
          )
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
        UPDATE spaces
        SET archived_at = ${timestamp}, updated_at = ${timestamp}, pinned_position = NULL
        WHERE space_id = ${validSpaceId} AND archived_at IS NULL
      `.pipe(
            Effect.mapError((cause) =>
              storeError("archive", "storage", "Could not archive Space", validSpaceId, cause)
            )
          )
          yield* spaceJobs.stopSpaceTasks(validSpaceId)
          yield* pauseForArchivedSpace({ sql, sessionEvents, spaceId: validSpaceId, mutation })
          yield* archiveSpaceChats(sql, validSpaceId, timestamp)
          const response = yield* Schema.decodeUnknownEffect(SpaceArchiveResponseSchema)({
            status: "archived",
            space_id: validSpaceId
          }).pipe(
            Effect.mapError((cause) =>
              storeError(
                "archive",
                "storage",
                "Space archive response is corrupt",
                validSpaceId,
                cause
              )
            )
          )
          yield* recordVersions
          return response
        })
      )
      .pipe(
        Effect.mapError((cause) =>
          cause instanceof SpaceStoreError
            ? cause
            : storeError(
                "archive",
                "storage",
                "Could not complete Space archive",
                validSpaceId,
                cause
              )
        )
      )
  })
  return archive
}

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
  const spaceJobs = makeSpaceJobSql(sql, sessionEvents)
  const activeBindings = Effect.fn("SqliteSpaceStore.activeBindings")(function* () {
    return yield* sql<SpaceBindingRow>`
      SELECT space_id, page_id, page_path
      FROM spaces
      WHERE archived_at IS NULL AND (page_id IS NOT NULL OR page_path IS NOT NULL)
    `.pipe(
      Effect.mapError((cause) =>
        storeError(
          "page_binding",
          "storage",
          "Could not read the Spaces' Memory pages",
          undefined,
          cause
        )
      )
    )
  })

  const { list, listArchived } = makeSpaceLists(sql)

  const create = Effect.fn("SqliteSpaceStore.create")(function* (
    input: CreateSpaceInput,
    mutation?: MutationOperationIdentity
  ) {
    const valid = yield* Schema.decodeUnknownEffect(CreateSpaceInputSchema)(input, strict).pipe(
      Effect.mapError((cause) => storeError("create", "invalid", "Invalid Space", undefined, cause))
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
        SELECT space_id, name, instructions, instructions_source, page_path, page_id,
               inference_policy, mark, kind, created_at, updated_at, archived_at
        FROM spaces
        WHERE name_key = ${nameKey} AND archived_at IS NULL
        LIMIT 1
      `.pipe(
            Effect.mapError((cause) =>
              storeError("create", "storage", "Could not find an existing Space", undefined, cause)
            )
          )
          if (existing[0] !== undefined)
            return yield* storeError(
              "create",
              "conflict",
              "An active Space already has that name. Pick another.",
              existing[0].space_id
            )

          const spaceId = yield* nextId
          const recordVersions = yield* captureMutationVersions(sql, {
            domain: "space",
            id: spaceId,
            identity: mutation
          })
          const timestamp = DateTime.formatIso(yield* DateTime.now)
          const created = yield* sql<SpaceRow>`
        INSERT INTO spaces (
          space_id, name, name_key, instructions, instructions_source,
          page_path, page_id, inference_policy, created_at, updated_at, archived_at
        ) VALUES (
          ${spaceId}, ${name}, ${nameKey}, ${instructions}, ${instructionsSource},
          NULL, NULL, ${JSON.stringify(DEFAULT_TASK_INFERENCE_POLICY)}, ${timestamp}, ${timestamp}, NULL
        )
        RETURNING space_id, name, instructions, instructions_source, page_path, page_id,
                  inference_policy, mark, kind, created_at, updated_at, archived_at
      `.pipe(
            Effect.mapError((cause) =>
              storeError("create", "storage", "Could not create Space", spaceId, cause)
            )
          )
          yield* recordVersions
          const row = created[0]
          return row === undefined
            ? yield* storeError("create", "storage", "Created Space was not returned", spaceId)
            : yield* decodeRow(row, "create")
        })
      )
      .pipe(
        Effect.mapError((cause) =>
          cause instanceof SpaceStoreError
            ? cause
            : storeError("create", "storage", "Could not complete Space creation", undefined, cause)
        )
      )
  })

  const get = Effect.fn("SqliteSpaceStore.get")(function* (
    spaceId: string,
    includeArchived = false
  ) {
    const validSpaceId = yield* Schema.decodeUnknownEffect(Schema.NonEmptyString)(spaceId).pipe(
      Effect.mapError((cause) =>
        storeError("get", "invalid", "Space id must not be empty", undefined, cause)
      )
    )
    const rows = yield* sql<SpaceRow>`
      SELECT space_id, name, instructions, instructions_source, page_path, page_id,
             inference_policy, mark, kind, created_at, updated_at, archived_at
      FROM spaces
      WHERE space_id = ${validSpaceId}
        AND (${includeArchived ? 1 : 0} = 1 OR archived_at IS NULL)
      LIMIT 1
    `.pipe(
      Effect.mapError((cause) =>
        storeError("get", "storage", "Could not load Space", validSpaceId, cause)
      )
    )
    return rows[0] === undefined ? null : yield* decodeRow(rows[0], "get")
  })

  const { overview, detail } = makeSpaceReads(reader)

  const update = makeSpaceUpdate({ writer })
  const setGeneratedInstructions = Effect.fn("SqliteSpaceStore.setGeneratedInstructions")(
    function* (spaceId: string, instructions: string) {
      const validSpaceId = yield* Schema.decodeUnknownEffect(Schema.NonEmptyString)(spaceId).pipe(
        Effect.mapError((cause) =>
          storeError("update", "invalid", "Space id must not be empty", undefined, cause)
        )
      )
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
        WHERE space_id = ${validSpaceId}
          AND archived_at IS NULL
          AND (instructions_source IS NULL OR instructions_source = 'generated')
          AND instructions IS NOT ${valid}
        RETURNING space_id, name, instructions, instructions_source, page_path, page_id,
                  inference_policy, mark, kind, created_at, updated_at, archived_at
      `
            const next = updated[0]
            if (next === undefined) return yield* get(validSpaceId)
            return yield* decodeRow(next, "update")
          })
        )
        .pipe(
          Effect.mapError((cause) =>
            cause instanceof SpaceStoreError
              ? cause
              : storeError(
                  "update",
                  "storage",
                  "Could not store generated Space instructions",
                  validSpaceId,
                  cause
                )
          )
        )
    }
  )

  const setPinned = Effect.fn("SqliteSpaceStore.setPinned")(function* (
    spaceIds: ReadonlyArray<string>
  ) {
    yield* writer
      .transact(
        Effect.gen(function* () {
          yield* sql`UPDATE spaces SET pinned_position = NULL WHERE pinned_position IS NOT NULL`
          for (const [position, spaceId] of [...new Set(spaceIds)].entries())
            yield* sql`UPDATE spaces SET pinned_position = ${position}
                       WHERE space_id = ${spaceId} AND archived_at IS NULL`
        })
      )
      .pipe(
        Effect.mapError((cause) =>
          storeError("update", "storage", "Could not save the Spaces' order", undefined, cause)
        )
      )
  })

  const releaseFromArchived = (pageId: string, pagePath: string, now: string) => sql`
    UPDATE spaces
    SET page_id = NULL, page_path = NULL, updated_at = ${now}
    WHERE archived_at IS NOT NULL AND (page_id = ${pageId} OR page_path = ${pagePath})
  `

  const bindPage = Effect.fn("SqliteSpaceStore.bindPage")(function* (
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
        UPDATE spaces
        SET page_id = ${pageId}, page_path = ${pagePath}, updated_at = ${now}
        WHERE space_id = ${spaceId} AND archived_at IS NULL
        RETURNING space_id, name, instructions, instructions_source, page_path, page_id,
                  inference_policy, mark, kind, created_at, updated_at, archived_at
      `
          return rows[0] === undefined ? null : yield* decodeRow(rows[0], "page")
        })
      )
      .pipe(
        Effect.mapError((cause) =>
          cause instanceof SpaceStoreError
            ? cause
            : storeError("page", "storage", "Could not bind Space page", spaceId, cause)
        )
      )
  })

  const archive = makeSpaceArchive({ writer, sessionEvents, spaceJobs })
  const restore = Effect.fn("SqliteSpaceStore.restore")(function* (
    spaceId: string,
    page: FreeSpacePage | null
  ) {
    const validSpaceId = yield* Schema.decodeUnknownEffect(Schema.NonEmptyString)(spaceId).pipe(
      Effect.mapError((cause) =>
        storeError("restore", "invalid", "Space id must not be empty", undefined, cause)
      )
    )
    const now = DateTime.formatIso(yield* DateTime.now)
    return yield* writer
      .transact(
        Effect.gen(function* () {
          const archived = yield* sql<SpaceRow>`
        SELECT space_id, name, instructions, instructions_source, page_path, page_id,
               inference_policy, mark, kind, created_at, updated_at, archived_at
        FROM spaces
        WHERE space_id = ${validSpaceId} AND archived_at IS NOT NULL
        LIMIT 1
      `
          const row = archived[0]
          if (row === undefined) return null
          const duplicate = yield* sql<{ readonly space_id: string }>`
        SELECT space_id FROM spaces
        WHERE name_key = ${row.name.toLowerCase()}
          AND space_id != ${validSpaceId}
          AND archived_at IS NULL
        LIMIT 1
      `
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
        RETURNING space_id, name, instructions, instructions_source, page_path, page_id,
                  inference_policy, mark, kind, created_at, updated_at, archived_at
      `
          const next = restored[0]
          if (next === undefined) return null
          yield* restoreSpaceChats(sql, validSpaceId)
          return yield* decodeRow(next, "restore")
        })
      )
      .pipe(
        Effect.mapError((cause) =>
          cause instanceof SpaceStoreError
            ? cause
            : storeError("restore", "storage", "Could not restore Space", validSpaceId, cause)
        )
      )
  })

  return SpaceStore.of({
    history: recordedHistoryReader({ writer, reader }, "space"),
    list,
    listArchived,
    create,
    get,
    update,
    setGeneratedInstructions,
    bindPage,
    archive,
    restore,
    detail,
    overview,
    setPinned,
    activeBindings
  })
}
