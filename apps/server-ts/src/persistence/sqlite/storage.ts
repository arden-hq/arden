import {
  DEFAULT_STORAGE_RETENTION,
  DEFAULT_STORAGE_SETTINGS,
  RETENTION,
  type RetentionPeriod,
  STORAGE_LIMIT,
  type StorageRetention,
  type StorageSettings,
  type StorageSpaceLimit
} from "@arden-hq/protocol/storage"
import { Effect, Schema } from "effect"
import { Reactivity } from "effect/unstable/reactivity"
import { SESSION_TYPE } from "@arden-hq/protocol/sessions"
import { SqlClient } from "effect/unstable/sql"
import { StorageRetentionSchema } from "@arden-hq/protocol/effect/storage"
import { journalSqliteSchema } from "@arden-hq/journal/effect"
import { makeSqliteThreadClient } from "@arden-hq/sqlite-thread"
import { parseJsonText } from "@arden-hq/protocol/common"

import {
  CHECKPOINT_MODE,
  type StorageSessionCandidate,
  type StorageSessionProtection,
  StorageSessionStore,
  StorageSessionStoreError
} from "../storage/session-store.js"
import { SESSION_OWNED_TABLES } from "../sessions/ownership.js"
import {
  StoragePolicyStore,
  StoragePolicyStoreError,
  type StoragePolicyStoreOperation
} from "../storage/store.js"
import {
  deleteSessionTree,
  SESSION_TREE_DELETION,
  sessionDeletionTree
} from "./session-tree-deletion.js"
import { runIsActive } from "./run-cause.js"
import { sessionActiveWorkSql } from "./work-retention.js"
import { taskUnfinishedSql } from "./task-status-sql.js"
import { type PersistenceDeps, SQLITE_MEMORY_FILENAME, type Writer } from "./deps.js"
import { userChatSql } from "./chat-ownership.js"

const PageCount = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
const FreePagesRow = Schema.Struct({ free: PageCount, page_size: PageCount })
const FreelistRow = Schema.Struct({ freelist_count: PageCount })

const failed = (message: string) => (cause: unknown) =>
  new StorageSessionStoreError({ operation: "compact", reason: "storage", message, cause })

const freelistCount = (sql: SqlClient.SqlClient) =>
  sql`PRAGMA freelist_count`.pipe(
    Effect.flatMap((rows) => Schema.decodeUnknownEffect(FreelistRow)(rows[0])),
    Effect.map((row) => row.freelist_count)
  )

const makeFreePages = ({
  writer
}: {
  readonly writer: Writer
}): Pick<
  StorageSessionStore["Service"],
  "freePages" | "releaseFreePages" | "checkpoint" | "foregroundWork"
> => ({
  freePages: () =>
    writer.reader`SELECT freelist_count AS free, page_size FROM pragma_freelist_count, pragma_page_size`.pipe(
      Effect.flatMap((rows) => Schema.decodeUnknownEffect(FreePagesRow)(rows[0])),
      Effect.map((row) => ({ free: row.free, pageSize: row.page_size })),
      Effect.mapError(failed("Could not inspect reusable database pages"))
    ),
  releaseFreePages: ({ pages, reservePages }) =>
    writer.run(
      Effect.gen(function* () {
        const before = yield* freelistCount(writer.sql)
        const batch = Math.min(pages, before - reservePages)
        if (batch <= 0) return { released: 0, free: before }
        yield* writer.sql.unsafe(`PRAGMA incremental_vacuum(${batch})`)
        const after = yield* freelistCount(writer.sql)
        return { released: before - after, free: after }
      }).pipe(Effect.mapError(failed("Could not release reusable database pages")))
    ),
  checkpoint: (mode) =>
    writer
      .run(
        writer.sql.unsafe(
          `PRAGMA wal_checkpoint(${mode === CHECKPOINT_MODE.passive ? "PASSIVE" : "TRUNCATE"})`
        )
      )
      .pipe(Effect.asVoid, Effect.mapError(failed("Could not checkpoint the database"))),
  foregroundWork: () =>
    writer.waiting.pipe(
      Effect.flatMap((waiting) =>
        waiting > 0 ? Effect.succeed(true) : runIsActive(writer.reader)
      ),
      Effect.mapError(failed("Could not check for active runs"))
    )
})

const SESSION_SPLIT_TABLES: ReadonlyArray<string> = [
  ...new Set([...SESSION_OWNED_TABLES, "sessions", ...journalSqliteSchema.tables])
]

const sqlName = (name: string): string => `'${name.replaceAll("'", "''")}'`

export const BREAKDOWN_QUERIES = {
  others: `
    SELECT o.tbl_name AS name, SUM(d.pgsize) AS bytes
    FROM sqlite_schema AS o
    JOIN dbstat AS d ON d.name = o.name AND d.aggregate = TRUE
    WHERE o.type IN ('table', 'index')
      AND o.tbl_name NOT IN (${SESSION_SPLIT_TABLES.map(sqlName).join(", ")})
    GROUP BY o.tbl_name
  `,
  size: `
    SELECT page_count * page_size AS bytes, freelist_count * page_size AS free_bytes
    FROM pragma_page_count(), pragma_page_size(), pragma_freelist_count()
  `,
  weights: `
    SELECT session_type, message_json_bytes AS bytes FROM session_type_sizes WHERE sessions > 0
  `,
  counts: `
    SELECT session_type, sessions AS total, archived FROM session_type_sizes WHERE sessions > 0
  `
} as const

const BreakdownRowsSchema = Schema.Struct({
  others: Schema.Array(Schema.Struct({ name: Schema.String, bytes: Schema.Number })),
  size: Schema.Array(Schema.Struct({ bytes: Schema.Number, free_bytes: Schema.Number })),
  weights: Schema.Array(
    Schema.Struct({ session_type: Schema.String, bytes: Schema.NullOr(Schema.Number) })
  ),
  counts: Schema.Array(
    Schema.Struct({ session_type: Schema.String, total: Schema.Number, archived: Schema.Number })
  )
})

type BreakdownRows = typeof BreakdownRowsSchema.Type

interface CandidateRow {
  readonly session_id: string
  readonly name: string | null
  readonly archived: number
  readonly last_activity: string
  readonly tree_bytes: number
  readonly tree_agents: number
  readonly tree_side_chats: number
  readonly tree_session_ids: string
  readonly has_active_work: number
  readonly has_automation_or_task: number
  readonly has_space: number
  readonly has_linked_session: number
  readonly has_unfinished_todo: number
}

type CandidateScope =
  | { readonly kind: "all" }
  | { readonly kind: "chat"; readonly sessionId: string }

const storeError = (
  operation: StorageSessionStoreError["operation"],
  reason: StorageSessionStoreError["reason"],
  message: string,
  sessionId?: string,
  cause?: unknown
) =>
  new StorageSessionStoreError({
    operation,
    reason,
    message,
    ...(sessionId === undefined ? {} : { sessionId }),
    ...(cause === undefined ? {} : { cause })
  })

const sessionOwnBytesSql = (sql: SqlClient.SqlClient, alias: string) => {
  const session = sql.literal(alias)
  return sql`MAX(1,
    COALESCE(octet_length(${session}.messages), 0)
    + COALESCE(octet_length(${session}.metadata), 0)
    + COALESCE(octet_length(${session}.name), 0)
    + COALESCE((
        SELECT size.message_json_bytes + size.search_text_bytes + size.run_bytes
        FROM session_sizes AS size
        WHERE size.session_id = ${session}.session_id
      ), 0))`
}

const loadTotalBytes = (sql: SqlClient.SqlClient) => sql<{ readonly total: number }>`
  SELECT COALESCE(SUM(message_json_bytes + search_text_bytes + run_bytes + own_bytes), 0) AS total
  FROM session_type_sizes`

const loadRows = (sql: SqlClient.SqlClient, scope: CandidateScope) => sql<CandidateRow>`
  WITH RECURSIVE ${sessionDeletionTree(sql, {
    name: "deletion_tree",
    from: sql`SELECT session_id FROM sessions
      WHERE ${userChatSql()} AND parent_session_id IS NULL
        ${scope.kind === "chat" ? sql`AND session_id = ${scope.sessionId}` : sql``}`,
    root: true
  })},
  members(root_session_id, session_id) AS MATERIALIZED (
    SELECT DISTINCT root_session_id, session_id FROM deletion_tree
  ),
  own(session_id, session_type, last_activity, logical_bytes, has_active_work,
      has_automation_or_task) AS MATERIALIZED (
    SELECT s.session_id, s.session_type,
           COALESCE(s.last_accessed_at, s.last_activity),
           ${sessionOwnBytesSql(sql, "s")},
           CASE WHEN ${sessionActiveWorkSql(sql, "s")} THEN 1 ELSE 0 END,
           CASE WHEN
             EXISTS (
               SELECT 1 FROM scheduled_tasks AS task
               WHERE task.thread_id = s.session_id
             ) OR EXISTS (
               SELECT 1 FROM automation_runs AS run
               WHERE run.chat_session_id = s.session_id
             ) OR EXISTS (
               SELECT 1 FROM space_tasks AS home_task
               WHERE home_task.home_session_id = s.session_id
                 AND ${taskUnfinishedSql("home_task")}
             ) THEN 1 ELSE 0 END
    FROM sessions AS s
    WHERE s.session_id IN (SELECT session_id FROM members)
  ),
  tree AS MATERIALIZED (
    SELECT member.root_session_id AS session_id,
           SUM(own.logical_bytes) AS bytes,
           SUM(member.session_id <> member.root_session_id
             AND own.session_type = 'agent') AS agents,
           SUM(member.session_id <> member.root_session_id
             AND own.session_type <> 'agent') AS side_chats,
           json_group_array(member.session_id)
             FILTER (WHERE member.session_id <> member.root_session_id) AS session_ids,
           MAX(own.last_activity) AS last_activity,
           MAX(own.has_active_work) AS has_active_work,
           MAX(own.has_automation_or_task) AS has_automation_or_task,
           MAX(EXISTS (
             SELECT 1 FROM sessions AS child
             WHERE child.parent_session_id = member.session_id
               AND NOT EXISTS (
                 SELECT 1 FROM members AS kept
                 WHERE kept.root_session_id = member.root_session_id
                   AND kept.session_id = child.session_id
               )
           )) AS has_linked_session
    FROM members AS member
    JOIN own ON own.session_id = member.session_id
    GROUP BY member.root_session_id
  )
  SELECT s.session_id, s.name,
         CASE WHEN s.archived_at IS NULL THEN 0 ELSE 1 END AS archived,
         tree.last_activity,
         tree.bytes AS tree_bytes,
         tree.agents AS tree_agents,
         tree.side_chats AS tree_side_chats,
         tree.session_ids AS tree_session_ids,
         tree.has_active_work,
         tree.has_automation_or_task,
         CASE WHEN s.space_id IS NULL THEN 0
           WHEN EXISTS (SELECT 1 FROM space_conversations AS bound
             WHERE bound.session_id = s.session_id) THEN 1
           WHEN EXISTS (SELECT 1 FROM spaces AS main
             WHERE main.space_id = s.space_id AND main.kind = 'main') THEN 0
           ELSE 1 END AS has_space,
         tree.has_linked_session,
         CASE WHEN EXISTS (
           SELECT 1
           FROM session_todos AS todo, json_each(todo.items_json) AS item
           WHERE todo.session_id = s.session_id
             AND json_extract(item.value, '$.status') IN ('pending', 'in_progress')
         ) THEN 1 ELSE 0 END AS has_unfinished_todo
  FROM sessions AS s
  JOIN tree ON tree.session_id = s.session_id
  ORDER BY COALESCE(s.last_accessed_at, s.last_activity), s.session_id
`

const binaryFlag = (value: number, name: string, sessionId: string): boolean => {
  if (value === 0) return false
  if (value === 1) return true
  throw storeError(
    "candidates",
    "storage",
    `Stored Session cleanup flag ${name} is corrupt`,
    sessionId
  )
}

const treeSessionIds = (row: CandidateRow) => {
  const ids: unknown = parseJsonText(row.tree_session_ids)
  if (!Array.isArray(ids) || !ids.every((id) => typeof id === "string")) {
    throw storeError("candidates", "storage", "Stored Session tree is corrupt", row.session_id)
  }
  return ids.toSorted()
}

const candidateFromRow = (row: CandidateRow) => {
  const protections: Array<StorageSessionProtection> = []
  if (binaryFlag(row.has_active_work, "active_work", row.session_id)) {
    protections.push("active_work")
  }
  if (binaryFlag(row.has_automation_or_task, "automation_or_task", row.session_id)) {
    protections.push("automation_or_task")
  }
  if (binaryFlag(row.has_space, "space_owned", row.session_id)) {
    protections.push("space_owned")
  }
  if (binaryFlag(row.has_linked_session, "linked_session", row.session_id)) {
    protections.push("linked_session")
  }
  if (binaryFlag(row.has_unfinished_todo, "unfinished_todo", row.session_id)) {
    protections.push("unfinished_todo")
  }
  return {
    sessionId: row.session_id,
    name: row.name?.trim() || "Untitled Chat",
    archived: binaryFlag(row.archived, "archived", row.session_id),
    lastActivity: row.last_activity,
    sizeBytes: row.tree_bytes,
    deletesWith: {
      agents: row.tree_agents,
      sideChats: row.tree_side_chats,
      sessionIds: treeSessionIds(row)
    },
    protections
  }
}

const sameCandidate = (left: StorageSessionCandidate, right: StorageSessionCandidate): boolean =>
  left.sessionId === right.sessionId &&
  left.name === right.name &&
  left.archived === right.archived &&
  left.lastActivity === right.lastActivity &&
  left.sizeBytes === right.sizeBytes &&
  left.deletesWith.agents === right.deletesWith.agents &&
  left.deletesWith.sideChats === right.deletesWith.sideChats &&
  left.deletesWith.sessionIds.join("\n") === right.deletesWith.sessionIds.join("\n") &&
  left.protections.length === right.protections.length &&
  left.protections.every((protection, index) => protection === right.protections[index])

const readBreakdown = (sql: SqlClient.SqlClient) =>
  sql.withTransaction(
    Effect.all({
      others: sql.unsafe<BreakdownRows["others"][number]>(BREAKDOWN_QUERIES.others),
      size: sql.unsafe<BreakdownRows["size"][number]>(BREAKDOWN_QUERIES.size),
      weights: sql.unsafe<BreakdownRows["weights"][number]>(BREAKDOWN_QUERIES.weights),
      counts: sql.unsafe<BreakdownRows["counts"][number]>(BREAKDOWN_QUERIES.counts)
    })
  )

const measureOnOwnConnection = (filename: string) =>
  Effect.scoped(
    Effect.flatMap(makeSqliteThreadClient({ filename, readonly: true }), readBreakdown)
  ).pipe(Effect.provide(Reactivity.layer))

export const makeStorageSessionStore = (
  { writer, sessionEvents }: Pick<PersistenceDeps, "writer" | "sessionEvents">,
  filename: string
): StorageSessionStore["Service"] => {
  const sql = writer.sql
  const candidates = Effect.fn("SqliteStorageSessionStore.candidates")(function* () {
    const { rows, totals } = yield* writer
      .snapshot(
        Effect.all({
          rows: loadRows(writer.reader, { kind: "all" }),
          totals: loadTotalBytes(writer.reader)
        })
      )
      .pipe(
        Effect.mapError((cause) =>
          storeError(
            "candidates",
            "storage",
            "Could not inspect Sessions for Storage cleanup",
            undefined,
            cause
          )
        )
      )
    const totalLogicalBytes = totals[0]?.total
    if (
      totalLogicalBytes === undefined ||
      !Number.isSafeInteger(totalLogicalBytes) ||
      totalLogicalBytes < 0
    ) {
      return yield* storeError("candidates", "storage", "Stored Session size total is invalid")
    }
    return { candidates: rows.map(candidateFromRow), totalLogicalBytes }
  })

  const deleteCandidate = Effect.fn("SqliteStorageSessionStore.deleteCandidate")(function* (
    expected: StorageSessionCandidate
  ) {
    yield* writer
      .transact(
        Effect.gen(function* () {
          const rows = yield* loadRows(sql, {
            kind: "chat",
            sessionId: expected.sessionId
          }).pipe(
            Effect.mapError((cause) =>
              storeError(
                "delete",
                "storage",
                "Could not revalidate the Session cleanup action",
                expected.sessionId,
                cause
              )
            )
          )
          const actualRow = rows[0]
          const actual = actualRow === undefined ? undefined : candidateFromRow(actualRow)
          if (
            actual === undefined ||
            !sameCandidate(actual, expected) ||
            actual.protections.length > 0
          ) {
            return yield* storeError(
              "delete",
              "conflict",
              "This chat changed. Preview the cleanup again.",
              expected.sessionId
            )
          }

          const deleted = yield* deleteSessionTree(
            sql,
            sessionEvents,
            sql`session_id = ${expected.sessionId}`
          ).pipe(
            Effect.mapError((cause) =>
              storeError("delete", "storage", "Could not delete Session", expected.sessionId, cause)
            )
          )
          if (deleted.kind !== SESSION_TREE_DELETION.deleted) {
            return yield* storeError(
              "delete",
              "conflict",
              "This chat changed. Preview the cleanup again.",
              expected.sessionId
            )
          }
        })
      )
      .pipe(
        Effect.mapError((cause) =>
          cause instanceof StorageSessionStoreError
            ? cause
            : storeError(
                "delete",
                "storage",
                "Could not permanently delete the Session",
                expected.sessionId,
                cause
              )
        )
      )
  })

  const breakdown = Effect.fn("SqliteStorageSessionStore.breakdown")(function* () {
    const fail = (message: string) => (cause: unknown) =>
      storeError("breakdown", "storage", message, undefined, cause)
    const { others, size, weights, counts } = yield* (
      filename === SQLITE_MEMORY_FILENAME ? readBreakdown(sql) : measureOnOwnConnection(filename)
    ).pipe(Effect.mapError(fail("Could not measure the database")))

    const file = size[0]
    if (file === undefined) {
      return yield* storeError("breakdown", "storage", "SQLite reported no database size")
    }
    let knowledgeBytes = 0
    let tableHousekeepingBytes = 0
    for (const row of others) {
      if (row.name.startsWith("wiki_")) knowledgeBytes += row.bytes
      else tableHousekeepingBytes += row.bytes
    }
    const sessionBytes = file.bytes - file.free_bytes - knowledgeBytes - tableHousekeepingBytes
    if (sessionBytes < 0) {
      return yield* storeError(
        "breakdown",
        "storage",
        "Measured tables exceed the database's used pages"
      )
    }

    const kindOf = (type: string) => {
      if (type === SESSION_TYPE.channel) return "channels"
      if (type === SESSION_TYPE.agent) return "agents"
      return "chats"
    }
    const weight = { chats: 0, channels: 0, agents: 0 }
    for (const row of weights) weight[kindOf(row.session_type)] += row.bytes ?? 0
    const weightTotal = weight.chats + weight.channels + weight.agents
    const chatsBytes =
      weightTotal === 0 ? sessionBytes : Math.floor((sessionBytes * weight.chats) / weightTotal)
    const channelsBytes =
      weightTotal === 0 ? 0 : Math.floor((sessionBytes * weight.channels) / weightTotal)

    const count = (type: string) => counts.find((row) => row.session_type === type)
    return {
      fileBytes: file.bytes,
      chatsBytes,
      channelsBytes,
      agentsBytes: sessionBytes - chatsBytes - channelsBytes,
      knowledgeBytes,
      housekeepingBytes: tableHousekeepingBytes + file.free_bytes,
      currentChats: (count("chat")?.total ?? 0) - (count("chat")?.archived ?? 0),
      archivedChats: count("chat")?.archived ?? 0,
      channels: count("channel")?.total ?? 0,
      agentRuns: count("agent")?.total ?? 0
    }
  })

  return StorageSessionStore.of({
    candidates,
    deleteCandidate,
    breakdown,
    ...makeFreePages({ writer })
  })
}

interface RetentionPolicy {
  readonly read: StoragePolicyStore["Service"]["retention"]
  readonly update: StoragePolicyStore["Service"]["updateRetention"]
}

const periodOf = (days: number | null): RetentionPeriod =>
  days === null ? { kind: RETENTION.forever } : { kind: RETENTION.days, days }

const daysOf = (period: RetentionPeriod): number | null =>
  period.kind === RETENTION.days ? period.days : null

const makeRetentionPolicy = ({ writer }: Pick<PersistenceDeps, "writer">): RetentionPolicy => {
  const sql = writer.sql
  const read = Effect.fn("StorageRetention.read")(
    function* () {
      const rows = yield* sql<{
        agent_trace_days: number | null
        wiki_history_days: number | null
      }>`
      SELECT agent_trace_days, wiki_history_days FROM storage_retention WHERE singleton_id = 1
    `
      const row = rows[0]
      if (row === undefined) return DEFAULT_STORAGE_RETENTION
      const value = yield* Schema.decodeUnknownEffect(StorageRetentionSchema)({
        agent_trace: periodOf(row.agent_trace_days),
        wiki_history: periodOf(row.wiki_history_days)
      })
      return { agentTrace: value.agent_trace, wikiHistory: value.wiki_history }
    },
    Effect.mapError(
      (cause) =>
        new StoragePolicyStoreError({
          operation: "settings",
          reason: "storage",
          message: "Could not read retention settings",
          cause
        })
    )
  )

  const update = Effect.fn("StorageRetention.update")(
    function* (settings: StorageRetention) {
      const value = yield* Schema.decodeUnknownEffect(StorageRetentionSchema)({
        agent_trace: settings.agentTrace,
        wiki_history: settings.wikiHistory
      })
      yield* writer.run(sql`
      INSERT INTO storage_retention (singleton_id, agent_trace_days, wiki_history_days)
      VALUES (1, ${daysOf(value.agent_trace)}, ${daysOf(value.wiki_history)})
      ON CONFLICT(singleton_id) DO UPDATE SET
        agent_trace_days = excluded.agent_trace_days,
        wiki_history_days = excluded.wiki_history_days
    `)
      return settings
    },
    Effect.mapError(
      (cause) =>
        new StoragePolicyStoreError({
          operation: "update_settings",
          reason: "storage",
          message: "Could not save retention settings",
          cause
        })
    )
  )
  return { read, update }
}

interface StorageSettingsRow {
  readonly max_space_gib: number | null
  readonly allow_archived_session_deletion: number
  readonly allow_inactive_session_deletion: number
  readonly inactive_session_days: number
  readonly minimum_current_sessions: number
}

const StorageSettingsSchema = Schema.Struct({
  maxSpace: Schema.Union([
    Schema.Struct({ kind: Schema.Literal(STORAGE_LIMIT.unlimited) }),
    Schema.Struct({
      kind: Schema.Literal(STORAGE_LIMIT.limited),
      gib: Schema.Number.check(
        Schema.isGreaterThanOrEqualTo(0.1),
        Schema.isLessThanOrEqualTo(1_000_000)
      )
    })
  ]),
  allowArchivedSessionDeletion: Schema.Boolean,
  allowInactiveSessionDeletion: Schema.Boolean,
  inactiveSessionDays: Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(1),
    Schema.isLessThanOrEqualTo(3_650)
  ),
  minimumCurrentSessions: Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(1),
    Schema.isLessThanOrEqualTo(100_000)
  )
})

const error = (
  operation: StoragePolicyStoreOperation,
  reason: StoragePolicyStoreError["reason"],
  message: string,
  cause?: unknown
) =>
  new StoragePolicyStoreError({
    operation,
    reason,
    message,
    ...(cause === undefined ? {} : { cause })
  })

const storage = (operation: StoragePolicyStoreOperation, message: string) => (cause: unknown) =>
  cause instanceof StoragePolicyStoreError ? cause : error(operation, "storage", message, cause)

const maxSpaceColumn = (limit: StorageSpaceLimit): number | null =>
  limit.kind === STORAGE_LIMIT.limited ? limit.gib : null

const settingsFromRow = (row: StorageSettingsRow): StorageSettings => ({
  maxSpace:
    row.max_space_gib === null
      ? { kind: STORAGE_LIMIT.unlimited }
      : { kind: STORAGE_LIMIT.limited, gib: row.max_space_gib },
  allowArchivedSessionDeletion: row.allow_archived_session_deletion === 1,
  allowInactiveSessionDeletion: row.allow_inactive_session_deletion === 1,
  inactiveSessionDays: row.inactive_session_days,
  minimumCurrentSessions: row.minimum_current_sessions
})

export const makeStoragePolicyStore = Effect.fn("SqliteStoragePolicyStore.make")(function* ({
  writer
}: Pick<PersistenceDeps, "writer">) {
  const sql = writer.sql
  yield* writer
    .run(
      sql`
    INSERT INTO storage_settings (
      singleton_id, max_space_gib,
      allow_archived_session_deletion, allow_inactive_session_deletion,
      inactive_session_days, minimum_current_sessions
    ) VALUES (
      1, ${maxSpaceColumn(DEFAULT_STORAGE_SETTINGS.maxSpace)},
      ${DEFAULT_STORAGE_SETTINGS.allowArchivedSessionDeletion ? 1 : 0},
      ${DEFAULT_STORAGE_SETTINGS.allowInactiveSessionDeletion ? 1 : 0},
      ${DEFAULT_STORAGE_SETTINGS.inactiveSessionDays}, ${DEFAULT_STORAGE_SETTINGS.minimumCurrentSessions}
    )
    ON CONFLICT(singleton_id) DO NOTHING
  `
    )
    .pipe(Effect.mapError(storage("settings", "Could not initialize Storage settings")))

  const settings = Effect.fn("SqliteStoragePolicyStore.settings")(function* () {
    const rows = yield* sql<StorageSettingsRow>`
      SELECT max_space_gib,
             allow_archived_session_deletion, allow_inactive_session_deletion,
             inactive_session_days, minimum_current_sessions
      FROM storage_settings
      WHERE singleton_id = 1
      LIMIT 1
    `.pipe(Effect.mapError(storage("settings", "Could not read Storage settings")))
    const row = rows[0]
    if (row === undefined) {
      return yield* error("settings", "storage", "Storage settings are missing")
    }
    return settingsFromRow(row)
  })

  const updateSettings = Effect.fn("SqliteStoragePolicyStore.updateSettings")(function* (
    next: StorageSettings
  ) {
    const settings = yield* Schema.decodeUnknownEffect(StorageSettingsSchema)(next).pipe(
      Effect.mapError((cause) =>
        error("update_settings", "invalid", "Storage settings are invalid", cause)
      )
    )
    return yield* writer
      .transact(
        Effect.gen(function* () {
          const rows = yield* sql<StorageSettingsRow>`
        UPDATE storage_settings
        SET max_space_gib = ${maxSpaceColumn(settings.maxSpace)},
            allow_archived_session_deletion = ${settings.allowArchivedSessionDeletion ? 1 : 0},
            allow_inactive_session_deletion = ${settings.allowInactiveSessionDeletion ? 1 : 0},
            inactive_session_days = ${settings.inactiveSessionDays},
            minimum_current_sessions = ${settings.minimumCurrentSessions}
        WHERE singleton_id = 1
        RETURNING max_space_gib,
                  allow_archived_session_deletion, allow_inactive_session_deletion,
                  inactive_session_days, minimum_current_sessions
      `.pipe(Effect.mapError(storage("update_settings", "Could not update Storage settings")))
          const row = rows[0]
          if (row === undefined) {
            return yield* error("update_settings", "storage", "Storage settings are missing")
          }
          return settingsFromRow(row)
        })
      )
      .pipe(Effect.mapError(storage("update_settings", "Could not save Storage settings")))
  })

  const retention = makeRetentionPolicy({ writer })
  return StoragePolicyStore.of({
    settings,
    updateSettings,
    retention: retention.read,
    updateRetention: retention.update
  })
})
