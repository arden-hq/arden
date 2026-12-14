import type { JobLeaseRef } from "@arden-hq/jobs"
import { AUTOMATION_OCCURRENCE } from "@arden-hq/protocol/automations"
import { SpaceProactivitySchema } from "@arden-hq/protocol/effect/spaces"
import { SPACE_PROACTIVITY } from "@arden-hq/protocol/spaces"
import { sha256Hex } from "@arden-hq/std/hash"
import { cutText, foldSpace } from "@arden-hq/std/text"
import { Clock, Effect, Option, Schema } from "effect"
import type { SqlClient } from "effect/unstable/sql"
import { iso } from "../../runtime/clock.js"
import { DELIVERY_OUTBOX, notifyDeliveryAfterCommit } from "../../runtime/delivery-scheduler.js"
import type { TaskWorkerSource } from "../automations/job-prompt.js"
import { POST_PREP_AUTOMATION_ID } from "../automations/model.js"
import { connectionItemRef } from "../connections/item-ref.js"
import { connectionItemUrl } from "../connections/item-url.js"
import {
  POST_TEXT_MAX,
  PostDeliveryPayloadSchema,
  type PostDeliveryPayload
} from "../posts/model.js"
import {
  type ClaimedPostPrep,
  type EnqueuePrepInput,
  type PendingPostPrep,
  type PostStore,
  PostStoreError
} from "../posts/store.js"
import type { SessionLifecycleEvents } from "../sessions/events.js"
import type { UnitOfWork } from "../unit-of-work.js"
import { enqueue, jobMayPublish } from "./automation-enqueue.js"
import { itemDetailOf } from "./connection-items.js"
import type { PersistenceDeps } from "./deps.js"
import { encodeJson } from "./json.js"
import { ensureSpaceConversationInTransaction } from "./space-jobs.js"
import { mainSpaceId } from "./space-row.js"
import { activePostPrepStatusList, closedTaskStatusList } from "./status-sets.js"

const RECENT_POST_WINDOW_MS = 24 * 60 * 60_000
const RECENT_DONE_OR_CANCELLED_WINDOW_MS = 7 * 24 * 60 * 60_000
const RECENT_DRAFT_WINDOW_MS = 48 * 60 * 60_000
const MAX_PENDING_PREP_AGE_MS = 24 * 60 * 60_000
const POSTS_PER_SPACE = 5
const MAX_RECENT_POSTS = 30
const OPEN_TASKS_PER_SPACE = 5
const MAX_OPEN_TASKS = 25
const CLOSED_TASKS_PER_SPACE = 3
const MAX_CLOSED_TASKS = 15
const MAX_ACTIVE_PREPS = 15
const MAX_OPEN_DRAFTS = 15
const EXCERPT_LIMIT = 200

const ItemIdsSchema = Schema.fromJsonString(Schema.Array(Schema.String))

const storage = (message: string) => (cause: unknown) =>
  cause instanceof PostStoreError
    ? cause
    : new PostStoreError({ reason: "storage", message, cause })

const prepAutomationActive = (sql: SqlClient.SqlClient) =>
  sql<{ readonly enabled: number; readonly paused_at: string | null }>`
    SELECT enabled, paused_at FROM scheduled_tasks WHERE task_id = ${POST_PREP_AUTOMATION_ID}`

const wakePostPrepIfActive = Effect.fn("PostPrep.wakeIfActive")(function* (options: {
  readonly sql: SqlClient.SqlClient
  readonly sessionEvents: SessionLifecycleEvents["Service"]
  readonly key: string
}) {
  const [automation] = yield* prepAutomationActive(options.sql)
  if (automation === undefined || automation.enabled !== 1 || automation.paused_at !== null)
    return false
  return yield* enqueue(
    { sql: options.sql, sessionEvents: options.sessionEvents },
    {
      automationId: POST_PREP_AUTOMATION_ID,
      source: AUTOMATION_OCCURRENCE.wake,
      key: options.key,
      context: { scheduled_for: null, automation_run_id: null },
      pending: "replace"
    }
  )
})

const wakeNextPendingInTransaction = Effect.fn("PostPrep.wakeNextPending")(function* (options: {
  readonly sql: SqlClient.SqlClient
  readonly sessionEvents: SessionLifecycleEvents["Service"]
}) {
  const [next] = yield* options.sql<{ readonly prep_id: string }>`
    SELECT prep_id FROM post_preps
    WHERE status = 'pending' AND attempt_id IS NULL
    ORDER BY created_at ASC, prep_id ASC
    LIMIT 1`
  if (next === undefined) return
  yield* wakePostPrepIfActive({
    sql: options.sql,
    sessionEvents: options.sessionEvents,
    key: `post-prep:${next.prep_id}`
  })
})

export const settleBoundPrepInTransaction = Effect.fn("PostPrep.settleBoundInTransaction")(
  function* (options: {
    readonly sql: SqlClient.SqlClient
    readonly sessionEvents: SessionLifecycleEvents["Service"]
    readonly attemptId: number
    readonly settledAt: string
  }) {
    const settled = yield* options.sql<{ readonly prep_id: string }>`
      UPDATE post_preps
      SET status = 'failed', settled_at = ${options.settledAt}
      WHERE attempt_id = ${options.attemptId} AND status = 'pending'
      RETURNING prep_id`
    if (settled.length > 0) {
      yield* wakeNextPendingInTransaction({
        sql: options.sql,
        sessionEvents: options.sessionEvents
      })
    }
  }
)

const sweepOrphanedPreps = Effect.fn("PostPrep.sweepOrphaned")(function* (
  sql: SqlClient.SqlClient,
  now: string,
  staleBefore: string
) {
  yield* sql`UPDATE post_preps
    SET status = CASE
      WHEN status = 'pending' AND attempt_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM automation_runs AS attempt
        WHERE attempt.id = post_preps.attempt_id AND attempt.status = 'running'
      ) THEN 'failed'
      WHEN status = 'queued' THEN 'failed'
      ELSE 'skipped'
    END,
    settled_at = ${now}
    WHERE (
      status = 'pending' AND (
        created_at < ${staleBefore}
        OR (attempt_id IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM automation_runs AS attempt
          WHERE attempt.id = post_preps.attempt_id AND attempt.status = 'running'
        ))
      )
    ) OR (
      status = 'queued' AND (
        delivery_id IS NULL OR NOT EXISTS (
          SELECT 1 FROM automation_deliveries AS delivery
          WHERE delivery.delivery_id = post_preps.delivery_id AND delivery.status = 'pending'
        )
      )
    )`
})

const assertPrepLease = Effect.fn("PostPrep.assertLease")(function* (
  sql: SqlClient.SqlClient,
  input: { readonly lease: JobLeaseRef; readonly attemptId: number }
) {
  const ok = yield* jobMayPublish(sql, {
    lease: input.lease,
    automationId: POST_PREP_AUTOMATION_ID,
    attemptId: input.attemptId
  })
  if (!ok) {
    return yield* new PostStoreError({
      reason: "conflict",
      message: "The post prep job lease is no longer current"
    })
  }
})

const resolvePrepSpace = Effect.fn("PostPrep.resolveSpace")(function* (
  sql: SqlClient.SqlClient,
  spaceId: string | undefined,
  spaceRef: string | undefined
) {
  if (spaceId !== undefined) {
    const [found] = yield* sql<{ readonly space_id: string; readonly proactivity: string }>`
      SELECT space_id, proactivity FROM spaces WHERE space_id = ${spaceId} AND archived_at IS NULL`
    return found
  }
  if (spaceRef !== undefined) {
    const [found] = yield* sql<{ readonly space_id: string; readonly proactivity: string }>`
      SELECT space_id, proactivity FROM spaces WHERE space_ref = ${spaceRef} AND archived_at IS NULL`
    return found
  }
  const main = yield* mainSpaceId(sql)
  const [found] = yield* sql<{ readonly space_id: string; readonly proactivity: string }>`
    SELECT space_id, proactivity FROM spaces WHERE space_id = ${main} AND archived_at IS NULL`
  return found
})

const primaryThreadKey = Effect.fn("PostPrep.primaryThreadKey")(function* (
  sql: SqlClient.SqlClient,
  itemIds: ReadonlyArray<string>
) {
  if (itemIds.length === 0) return null
  const rows = yield* sql<{
    readonly source: string
    readonly account: string
    readonly thread_key: string
  }>`SELECT DISTINCT source, account, thread_key FROM connection_item_threads
    WHERE item_id IN ${sql.in(itemIds)}
    ORDER BY source, account, thread_key
    LIMIT 2`
  if (rows.length !== 1) return null
  const [row] = rows
  return row === undefined ? null : `${row.source}:${row.account}:${row.thread_key}`
})

interface PendingPrepRow {
  readonly prep_id: string
  readonly space_id: string
  readonly space_ref: string
  readonly space_name: string
  readonly space_instructions: string | null
  readonly page_path: string | null
  readonly space_proactivity: string
  readonly space_archived_at: string | null
  readonly session_id: string
  readonly session_archived_at: string | null
  readonly title: string
  readonly brief: string
  readonly context_note: string
  readonly item_ids_json: string
  readonly status: "pending" | "queued" | "delivered" | "skipped" | "failed"
  readonly run_id: string | null
  readonly created_at: string
}

const loadSources = Effect.fn("PostPrep.loadSources")(function* (
  sql: SqlClient.SqlClient,
  itemIds: ReadonlyArray<string>
) {
  if (itemIds.length === 0) return [] as ReadonlyArray<TaskWorkerSource>
  const items = yield* sql<{
    readonly item_id: string
    readonly source: string
    readonly external_id: string
    readonly thread_key: string | null
    readonly title: string
    readonly sender: string | null
    readonly received_at: string
    readonly snippet: string
    readonly detail: string
  }>`SELECT item_id, source, external_id, thread_key, title, sender, received_at, snippet, detail
    FROM connection_items
    WHERE item_id IN ${sql.in(itemIds)}`
  const byId = new Map(items.map((item) => [item.item_id, item]))
  return itemIds.map((itemId): TaskWorkerSource => {
    const item = byId.get(itemId)
    if (item === undefined) {
      return {
        kind: "connection_item",
        available: false,
        itemRef: connectionItemRef("item", itemId)
      }
    }
    const detail = itemDetailOf(item.detail)
    const url = connectionItemUrl({
      source: item.source,
      threadKey: item.thread_key,
      detail
    })
    return {
      kind: "connection_item",
      available: true,
      itemRef: connectionItemRef(item.title, item.item_id),
      source: item.source,
      title: item.title,
      sender: item.sender ?? undefined,
      receivedAt: item.received_at,
      snippet: item.snippet,
      url
    }
  })
})

const prepColumnsSql = (sql: SqlClient.SqlClient) => sql`
  SELECT prep.prep_id, prep.space_id, space.space_ref,
    space.name AS space_name, space.instructions AS space_instructions,
    space.page_path, space.proactivity AS space_proactivity,
    space.archived_at AS space_archived_at,
    prep.session_id, chat.archived_at AS session_archived_at,
    prep.title, prep.brief, prep.context_note, prep.item_ids_json,
    prep.status, prep.run_id, prep.created_at
  FROM post_preps AS prep
  JOIN spaces AS space ON space.space_id = prep.space_id
  JOIN sessions AS chat ON chat.session_id = prep.session_id`

const prepEligible = (row: PendingPrepRow, staleBeforeIso: string): boolean => {
  const proactivity = Schema.decodeUnknownOption(SpaceProactivitySchema)(row.space_proactivity)
  return !(
    row.space_archived_at !== null ||
    row.session_archived_at !== null ||
    row.created_at < staleBeforeIso ||
    Option.isNone(proactivity) ||
    proactivity.value === SPACE_PROACTIVITY.notify
  )
}

const toPendingPrep = Effect.fn("PostPrep.toPending")(function* (
  sql: SqlClient.SqlClient,
  row: PendingPrepRow
) {
  const itemIds = Option.getOrElse(
    Schema.decodeUnknownOption(ItemIdsSchema)(row.item_ids_json),
    () => []
  )
  const sources = yield* loadSources(sql, itemIds)
  return {
    prepId: row.prep_id,
    spaceId: row.space_id,
    spaceRef: row.space_ref,
    spaceName: row.space_name,
    spaceInstructions: row.space_instructions ?? undefined,
    pagePath: row.page_path ?? undefined,
    sessionId: row.session_id,
    title: row.title,
    brief: row.brief,
    contextNote: row.context_note,
    itemIds,
    sources
  } satisfies PendingPostPrep
})

export const makePostPrepSql = ({
  writer,
  sessionEvents
}: Pick<PersistenceDeps, "writer" | "sessionEvents">): Pick<
  PostStore["Service"],
  "enqueuePrep" | "claimPendingPrep" | "completePrep" | "skipPrep" | "triageContext"
> => {
  const sql = writer.sql

  const enqueuePrep = Effect.fn("PostPrep.enqueuePrep")(function* (input: EnqueuePrepInput) {
    const prepId = sha256Hex(
      input.toolCallId === undefined
        ? `post-prep:${input.attemptId}`
        : `post-prep:${input.attemptId}:${input.toolCallId}`
    )
    return yield* writer
      .transact(
        Effect.gen(function* () {
          const [existing] = yield* sql<{ readonly prep_id: string }>`
            SELECT prep_id FROM post_preps WHERE prep_id = ${prepId} LIMIT 1`
          if (existing !== undefined) return { prepId: existing.prep_id }
          if (
            !(yield* jobMayPublish(sql, {
              lease: input.lease,
              automationId: input.automationId,
              attemptId: input.attemptId
            }))
          ) {
            return yield* new PostStoreError({
              reason: "conflict",
              message:
                "The run's job is no longer current or its Automation is paused, so nothing was prepared"
            })
          }
          const [automation] = yield* prepAutomationActive(sql)
          if (
            automation === undefined ||
            automation.enabled !== 1 ||
            automation.paused_at !== null
          ) {
            return { prepId: null }
          }
          const nowMs = yield* Clock.currentTimeMillis
          const now = iso(nowMs)
          const staleBefore = iso(nowMs - MAX_PENDING_PREP_AGE_MS)
          yield* sweepOrphanedPreps(sql, now, staleBefore)
          const space = yield* resolvePrepSpace(sql, input.spaceId, input.spaceRef)
          if (space === undefined || space.proactivity === SPACE_PROACTIVITY.notify) {
            return { prepId: null }
          }
          const threadKey = yield* primaryThreadKey(sql, input.itemIds)
          if (threadKey !== null) {
            const existingPreps = yield* sql<{
              readonly prep_id: string
              readonly status: string
              readonly attempt_id: number | null
              readonly item_ids_json: string
              readonly context_note: string
            }>`SELECT prep_id, status, attempt_id, item_ids_json, context_note
              FROM post_preps
              WHERE space_id = ${space.space_id}
                AND thread_key = ${threadKey}
                AND status IN ${activePostPrepStatusList}
              ORDER BY created_at ASC, prep_id ASC`
            for (const dup of existingPreps) {
              const dupItems = Option.getOrElse(
                Schema.decodeUnknownOption(ItemIdsSchema)(dup.item_ids_json),
                (): ReadonlyArray<string> => []
              )
              const covered =
                input.itemIds.length === 0 ||
                input.itemIds.every((itemId) => dupItems.includes(itemId))
              if (covered) return { prepId: dup.prep_id }
            }
            const unclaimed = existingPreps.find(
              (dup) => dup.status === "pending" && dup.attempt_id === null
            )
            if (unclaimed !== undefined) {
              const dupItems = Option.getOrElse(
                Schema.decodeUnknownOption(ItemIdsSchema)(unclaimed.item_ids_json),
                (): ReadonlyArray<string> => []
              )
              const mergedItems = [...new Set([...dupItems, ...input.itemIds])]
              const mergedNote = unclaimed.context_note.includes(input.contextNote)
                ? unclaimed.context_note
                : cutText(`${unclaimed.context_note}\n${input.contextNote}`, POST_TEXT_MAX)
              yield* sql`UPDATE post_preps
                SET item_ids_json = ${JSON.stringify(mergedItems)},
                  context_note = ${mergedNote}
                WHERE prep_id = ${unclaimed.prep_id} AND status = 'pending' AND attempt_id IS NULL`
              return { prepId: unclaimed.prep_id }
            }
          }
          const sessionId = yield* ensureSpaceConversationInTransaction({
            sql,
            sessionEvents,
            spaceId: space.space_id
          })
          const inserted = yield* sql<{ readonly prep_id: string }>`
            INSERT INTO post_preps (
              prep_id, source_automation_id, source_run_id, space_id, session_id,
              title, brief, context_note, item_ids_json, thread_key, status, created_at
            ) VALUES (
              ${prepId}, ${input.automationId}, ${input.runId}, ${space.space_id}, ${sessionId},
              ${input.title}, ${input.brief}, ${input.contextNote},
              ${JSON.stringify(input.itemIds)}, ${threadKey}, 'pending', ${now}
            )
            ON CONFLICT(prep_id) DO NOTHING
            RETURNING prep_id`
          if (inserted.length > 0) {
            yield* wakePostPrepIfActive({
              sql,
              sessionEvents,
              key: `post-prep:${prepId}`
            })
          }
          return { prepId }
        })
      )
      .pipe(Effect.mapError(storage("Could not queue private background preparation")))
  })

  const claimPendingPrep = Effect.fn("PostPrep.claimPendingPrep")(function* (input: {
    readonly attemptId: number
    readonly lease: JobLeaseRef
  }) {
    const nowMs = yield* Clock.currentTimeMillis
    const now = iso(nowMs)
    const staleBefore = iso(nowMs - MAX_PENDING_PREP_AGE_MS)
    return yield* writer
      .transact(
        Effect.gen(function* (): Effect.fn.Return<ClaimedPostPrep, unknown, UnitOfWork> {
          yield* assertPrepLease(sql, input)
          yield* sweepOrphanedPreps(sql, now, staleBefore)
          const [bound] = yield* sql<PendingPrepRow>`${prepColumnsSql(sql)}
            WHERE prep.attempt_id = ${input.attemptId}
            LIMIT 1`
          if (bound !== undefined) {
            if (bound.status !== "pending") {
              return { kind: "already_settled", status: bound.status, runId: bound.run_id }
            }
            if (!prepEligible(bound, staleBefore)) {
              yield* sql`UPDATE post_preps SET status = 'skipped', settled_at = ${now}
                WHERE prep_id = ${bound.prep_id} AND attempt_id = ${input.attemptId} AND status = 'pending'`
              yield* wakeNextPendingInTransaction({ sql, sessionEvents })
              return { kind: "none" }
            }
            return { kind: "claimed", prep: yield* toPendingPrep(sql, bound) }
          }
          const [attempt] = yield* sql<{ readonly chat_run_id: string | null }>`
            SELECT chat_run_id FROM automation_runs WHERE id = ${input.attemptId} LIMIT 1`
          if (attempt !== undefined && attempt.chat_run_id !== null) {
            return { kind: "none" }
          }
          const rows = yield* sql<PendingPrepRow>`${prepColumnsSql(sql)}
            WHERE prep.status = 'pending' AND prep.attempt_id IS NULL
            ORDER BY prep.created_at ASC, prep.prep_id ASC
            LIMIT 20`
          for (const row of rows) {
            if (!prepEligible(row, staleBefore)) {
              yield* sql`UPDATE post_preps SET status = 'skipped', settled_at = ${now}
                WHERE prep_id = ${row.prep_id} AND status = 'pending' AND attempt_id IS NULL`
              continue
            }
            const claimed = yield* sql<{ readonly prep_id: string }>`
              UPDATE post_preps SET attempt_id = ${input.attemptId}
              WHERE prep_id = ${row.prep_id} AND status = 'pending' AND attempt_id IS NULL
              RETURNING prep_id`
            if (claimed.length > 0) {
              return { kind: "claimed", prep: yield* toPendingPrep(sql, row) }
            }
          }
          return { kind: "none" }
        })
      )
      .pipe(Effect.mapError(storage("Could not claim pending post prep")))
  })

  const completePrep = Effect.fn("PostPrep.completePrep")(function* (input: {
    readonly prepId: string
    readonly attemptId: number
    readonly lease: JobLeaseRef
    readonly runId: string
    readonly replyText?: string | undefined
  }) {
    const nowMs = yield* Clock.currentTimeMillis
    const now = iso(nowMs)
    const staleBefore = iso(nowMs - MAX_PENDING_PREP_AGE_MS)
    return yield* writer
      .transact(
        Effect.gen(function* () {
          yield* assertPrepLease(sql, input)
          const [prep] = yield* sql<PendingPrepRow>`${prepColumnsSql(sql)}
            WHERE prep.prep_id = ${input.prepId}
              AND prep.attempt_id = ${input.attemptId}
              AND prep.status = 'pending'
            LIMIT 1`
          if (prep === undefined) {
            return { queued: false, messageId: null, sharedDrafts: 0 }
          }
          const [matchingRun] = yield* sql<{ readonly ok: number }>`
            SELECT 1 AS ok FROM chat_runs AS run
            JOIN sessions AS chat ON chat.session_id = run.session_id
            WHERE run.run_id = ${input.runId} AND chat.space_id = ${prep.space_id}
            LIMIT 1`
          const stillValid = prepEligible(prep, staleBefore) && matchingRun !== undefined
          const drafts = yield* sql<{ readonly id: number; readonly ref: string }>`
            SELECT id, ref FROM mail_compositions
            WHERE run_id = ${input.runId} AND state = 'draft'
            ORDER BY id ASC`
          const rawTrimmed = input.replyText?.trim() ?? ""
          const trimmed =
            rawTrimmed.length > POST_TEXT_MAX ? cutText(rawTrimmed, POST_TEXT_MAX) : rawTrimmed
          if (!stillValid || (trimmed.length === 0 && drafts.length === 0)) {
            yield* sql`UPDATE post_preps
              SET status = 'skipped', run_id = ${input.runId}, settled_at = ${now}
              WHERE prep_id = ${prep.prep_id}
                AND attempt_id = ${input.attemptId}
                AND status = 'pending'`
            yield* wakeNextPendingInTransaction({ sql, sessionEvents })
            return { queued: false, messageId: null, sharedDrafts: 0 }
          }
          const itemIds = Option.getOrElse(
            Schema.decodeUnknownOption(ItemIdsSchema)(prep.item_ids_json),
            () => []
          )
          const messageId = `prep:${prep.prep_id}`
          const deliveryId = sha256Hex(`post-prep-delivery:${prep.prep_id}`)
          const draftRefs = drafts.map((draft) => draft.ref)
          const payload: PostDeliveryPayload = {
            kind: "post",
            automationId: POST_PREP_AUTOMATION_ID,
            runId: input.runId,
            sessionId: prep.session_id,
            messageId,
            text: trimmed,
            itemIds: [...itemIds],
            ...(draftRefs.length > 0 ? { draftRefs } : {}),
            prep: {
              prepId: prep.prep_id
            }
          }
          const encoded = yield* encodeJson(PostDeliveryPayloadSchema, payload)
          yield* sql`INSERT OR IGNORE INTO automation_deliveries (
            delivery_id, task_id, delivered_at, subject, body, payload, status, created_at,
            destinations
          ) VALUES (
            ${deliveryId}, ${POST_PREP_AUTOMATION_ID}, NULL, ${prep.title}, ${trimmed},
            ${encoded}, 'pending', ${now}, '[]'
          )`
          yield* sql`UPDATE post_preps
            SET status = 'queued', run_id = ${input.runId}, delivery_id = ${deliveryId}
            WHERE prep_id = ${prep.prep_id}
              AND attempt_id = ${input.attemptId}
              AND status = 'pending'`
          yield* notifyDeliveryAfterCommit(DELIVERY_OUTBOX.posts)
          yield* wakeNextPendingInTransaction({ sql, sessionEvents })
          return {
            queued: true,
            messageId: trimmed.length > 0 ? messageId : null,
            sharedDrafts: drafts.length
          }
        })
      )
      .pipe(Effect.mapError(storage("Could not finish post prep")))
  })

  const skipPrep = Effect.fn("PostPrep.skipPrep")(function* (input: {
    readonly prepId: string
    readonly attemptId: number
    readonly lease: JobLeaseRef
    readonly runId?: string | undefined
    readonly status: "skipped" | "failed"
  }) {
    const now = iso(yield* Clock.currentTimeMillis)
    yield* writer
      .transact(
        Effect.gen(function* () {
          yield* assertPrepLease(sql, input)
          yield* sql`UPDATE post_preps
            SET status = ${input.status}, run_id = COALESCE(${input.runId ?? null}, run_id),
              settled_at = ${now}
            WHERE prep_id = ${input.prepId}
              AND attempt_id = ${input.attemptId}
              AND status = 'pending'`
          yield* wakeNextPendingInTransaction({ sql, sessionEvents })
        })
      )
      .pipe(Effect.mapError(storage("Could not settle skipped post prep")))
  })

  const triageContext = Effect.fn("PostPrep.triageContext")(function* () {
    const nowMs = yield* Clock.currentTimeMillis
    const postsSince = iso(nowMs - RECENT_POST_WINDOW_MS)
    const closedSince = iso(nowMs - RECENT_DONE_OR_CANCELLED_WINDOW_MS)
    const draftsSince = iso(nowMs - RECENT_DRAFT_WINDOW_MS)
    return yield* writer
      .snapshot(
        Effect.gen(function* () {
          const posts = yield* sql<{
            readonly delivered_at: string
            readonly space_name: string
            readonly space_ref: string
            readonly body: string
          }>`SELECT delivered_at, space_name, space_ref, body FROM (
              SELECT delivery.delivered_at, space.name AS space_name, space.space_ref,
                delivery.body,
                ROW_NUMBER() OVER (
                  PARTITION BY space.space_id ORDER BY delivery.delivered_at DESC
                ) AS rn
              FROM automation_deliveries AS delivery
              JOIN sessions AS chat
                ON chat.session_id = json_extract(delivery.payload, '$.sessionId')
              JOIN spaces AS space ON space.space_id = chat.space_id
              WHERE delivery.status = 'delivered'
                AND json_extract(delivery.payload, '$.kind') = 'post'
                AND length(trim(delivery.body)) > 0
                AND delivery.delivered_at >= ${postsSince}
                AND space.archived_at IS NULL
            ) WHERE rn <= ${POSTS_PER_SPACE}
            ORDER BY delivered_at DESC
            LIMIT ${MAX_RECENT_POSTS}`
          const openTasks = yield* sql<TriageTaskRow>`
            SELECT space_name, space_ref, text, status, blocked, updated_at, cancelled_by_user
            FROM (
              SELECT space.name AS space_name, space.space_ref, task.text, task.status,
                task.blocked, task.updated_at, 0 AS cancelled_by_user,
                ROW_NUMBER() OVER (
                  PARTITION BY space.space_id ORDER BY task.updated_at DESC
                ) AS rn
              FROM space_tasks AS task
              JOIN spaces AS space ON space.space_id = task.space_id
              WHERE space.archived_at IS NULL AND task.status = 'open'
            ) WHERE rn <= ${OPEN_TASKS_PER_SPACE}
            ORDER BY updated_at DESC
            LIMIT ${MAX_OPEN_TASKS}`
          const closedTasks = yield* sql<TriageTaskRow>`
            SELECT space_name, space_ref, text, status, blocked, updated_at, cancelled_by_user
            FROM (
              SELECT space.name AS space_name, space.space_ref, task.text, task.status,
                task.blocked, COALESCE(task.completed_at, task.updated_at) AS updated_at,
                CASE
                  WHEN task.status = 'cancelled' THEN COALESCE((
                    SELECT CASE WHEN ev.run_ref IS NULL THEN 1 ELSE 0 END
                    FROM space_task_events AS ev
                    WHERE ev.item_id = task.item_id AND ev.event_type = 'cancelled'
                    ORDER BY ev.event_id DESC LIMIT 1
                  ), 0)
                  ELSE 0
                END AS cancelled_by_user,
                ROW_NUMBER() OVER (
                  PARTITION BY space.space_id
                  ORDER BY COALESCE(task.completed_at, task.updated_at) DESC
                ) AS rn
              FROM space_tasks AS task
              JOIN spaces AS space ON space.space_id = task.space_id
              WHERE space.archived_at IS NULL
                AND task.status IN ${closedTaskStatusList}
                AND COALESCE(task.completed_at, task.updated_at) >= ${closedSince}
            ) WHERE rn <= ${CLOSED_TASKS_PER_SPACE}
            ORDER BY updated_at DESC
            LIMIT ${MAX_CLOSED_TASKS}`
          const staleBefore = iso(nowMs - MAX_PENDING_PREP_AGE_MS)
          const activePreps = yield* sql<{
            readonly space_name: string
            readonly space_ref: string
            readonly title: string
            readonly status: string
            readonly created_at: string
          }>`SELECT space.name AS space_name, space.space_ref, prep.title, prep.status, prep.created_at
            FROM post_preps AS prep
            JOIN spaces AS space ON space.space_id = prep.space_id
            WHERE space.archived_at IS NULL
              AND (
                (prep.status = 'pending'
                  AND prep.created_at >= ${staleBefore}
                  AND (prep.attempt_id IS NULL OR EXISTS (
                    SELECT 1 FROM automation_runs AS attempt
                    WHERE attempt.id = prep.attempt_id AND attempt.status = 'running'
                  )))
                OR (prep.status = 'queued'
                  AND prep.delivery_id IS NOT NULL
                  AND EXISTS (
                    SELECT 1 FROM automation_deliveries AS delivery
                    WHERE delivery.delivery_id = prep.delivery_id AND delivery.status = 'pending'
                  ))
              )
            ORDER BY prep.created_at DESC
            LIMIT ${MAX_ACTIVE_PREPS}`
          const openDrafts = yield* sql<{
            readonly space_name: string
            readonly space_ref: string
            readonly recipient: string | null
            readonly subject: string | null
            readonly updated_at: string
          }>`SELECT space.name AS space_name, space.space_ref,
              json_extract(mc.content_json, '$.to') AS recipient,
              json_extract(mc.content_json, '$.subject') AS subject,
              mc.updated_at
            FROM mail_compositions AS mc
            JOIN mail_composition_viewers AS mv ON mv.composition_id = mc.id
            JOIN space_conversations AS sc ON sc.session_id = mv.viewer_session_id
            JOIN spaces AS space ON space.space_id = sc.space_id
            WHERE mc.state = 'draft'
              AND mc.updated_at >= ${draftsSince}
              AND space.archived_at IS NULL
            ORDER BY mc.updated_at DESC
            LIMIT ${MAX_OPEN_DRAFTS}`
          const tasks = [...openTasks, ...closedTasks]
          if (
            posts.length === 0 &&
            tasks.length === 0 &&
            activePreps.length === 0 &&
            openDrafts.length === 0
          ) {
            return ""
          }
          const lines: Array<string> = ["## Recent Space posts, Tasks, and prepared drafts"]
          if (posts.length > 0) {
            lines.push("Recent posts (last 24h, newest first per Space):")
            for (const post of posts) {
              const excerpt = cutText(foldSpace(post.body), EXCERPT_LIMIT)
              lines.push(
                `- [${post.space_name} (${post.space_ref})] ${post.delivered_at}: ${excerpt}`
              )
            }
          }
          if (tasks.length > 0) {
            lines.push("Open and recently settled Tasks:")
            for (const task of tasks) {
              const state = taskTriageState(task)
              const title = cutText(foldSpace(task.text), EXCERPT_LIMIT)
              lines.push(
                `- [${task.space_name} (${task.space_ref})] (${state}, ${task.updated_at}): ${title}`
              )
            }
          }
          if (activePreps.length > 0) {
            lines.push("In-flight private preparations (do not duplicate):")
            for (const prep of activePreps) {
              const title = cutText(foldSpace(prep.title), EXCERPT_LIMIT)
              lines.push(
                `- [${prep.space_name} (${prep.space_ref})] (${prep.status}, ${prep.created_at}): ${title}`
              )
            }
          }
          if (openDrafts.length > 0) {
            lines.push("Open editable email drafts already in Space chat:")
            for (const draft of openDrafts) {
              const to = draft.recipient?.trim() || "no recipient"
              const subj = cutText(foldSpace(draft.subject ?? ""), EXCERPT_LIMIT) || "(no subject)"
              lines.push(
                `- [${draft.space_name} (${draft.space_ref})] (${draft.updated_at}) to ${to}: ${subj}`
              )
            }
          }
          return lines.join("\n")
        })
      )
      .pipe(Effect.mapError(storage("Could not read recent Space triage context")))
  })

  return { enqueuePrep, claimPendingPrep, completePrep, skipPrep, triageContext }
}

interface TriageTaskRow {
  readonly space_name: string
  readonly space_ref: string
  readonly text: string
  readonly status: string
  readonly blocked: number
  readonly updated_at: string
  readonly cancelled_by_user: number
}

const taskTriageState = (task: {
  readonly status: string
  readonly blocked: number
  readonly cancelled_by_user: number
}): string => {
  if (task.status === "done") return "done"
  if (task.status === "cancelled") {
    return task.cancelled_by_user === 1 ? "cancelled by user" : "cancelled"
  }
  return task.blocked === 1 ? "open, on hold" : "open"
}
