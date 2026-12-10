import { DateTime, Effect, Schema } from "effect"
import { EvidenceSourceRefSchema } from "@arden-hq/protocol/effect/spaces/work"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { SPACE_UNSEEN } from "@arden-hq/protocol/spaces"
import { SpacesOverviewSchema } from "@arden-hq/protocol/effect/spaces"

import type { PersistenceDeps } from "./deps.js"
import { SnapshotRecordSchema } from "../work/task-record.js"
import { decodeJson } from "./json.js"
import { decodeRow, type SpaceRow, storeError } from "./space-row.js"
import {
  decodeWorkItem,
  makeWorkSourceSql,
  readTaskResults,
  readWorkState,
  workActivitySql,
  workItemColumns,
  type WorkItemRow
} from "./work-items.js"
import { lastLine, publicPage } from "../spaces/public.js"
import { previewLine } from "../transcript/preview-line.js"
import { publicMark } from "../spaces/mark.js"
import { taskOpenSql, taskUnfinishedSql } from "./task-status-sql.js"
import { type SpaceDetailView, type SpaceStore, SpaceStoreError } from "../spaces/store.js"
import { preserveOrMap, requireNonEmpty } from "./store-helpers.js"

interface OverviewSpaceRow extends SpaceRow {
  readonly pinned_position: number | null
  readonly last_text: string | null
}
interface SummarySpaceRow extends SpaceRow {
  readonly conversation_session_id: string | null
  readonly open_tasks: number
  readonly chats: number
}
interface UnreadSpaceMessageRow {
  readonly space_id: string
  readonly session_id: string
  readonly created_at: string
  readonly search_text: string | null
}
interface CompletedBriefRow {
  readonly event_id: number
  readonly space_id: string
  readonly stable_key: string
  readonly text: string
  readonly completed_at: string
  readonly updated_at: string
}
interface ActiveBriefRow {
  readonly space_id: string
  readonly stable_key: string
  readonly text: string
  readonly status: string
  readonly owner: string
  readonly updated_at: string
}
interface SessionDetailRow {
  readonly session_id: string
  readonly public_ref: string
  readonly name: string | null
  readonly last_text: string | null
  readonly last_activity: string
  readonly summary: string | null
}
interface WorkEventDetailRow {
  readonly event_id: number
  readonly space_id: string
  readonly item_id: string | null
  readonly run_ref: string | null
  readonly event_type: string
  readonly summary: string
  readonly content_kind: string
  readonly source_refs: string
  readonly created_at: string
}
interface WorkCommentDetailRow {
  readonly comment_id: number
  readonly space_id: string
  readonly item_id: string
  readonly author: string
  readonly body: string
  readonly created_at: string
  readonly kind: string
}
interface WorkAttachmentDetailRow {
  readonly attachment_id: number
  readonly space_id: string
  readonly item_id: string
  readonly name: string
  readonly media_type: string
  readonly size: number
  readonly created_by: string
  readonly created_at: string
}

const evidenceSourceRefsSchema = Schema.Array(EvidenceSourceRefSchema)

const preserve = (op: SpaceStoreError["operation"], message: string, spaceId?: string) =>
  preserveOrMap(
    (cause): cause is SpaceStoreError => cause instanceof SpaceStoreError,
    (cause) => storeError(op, "storage", message, spaceId, cause)
  )

const assistantTextSql = (reader: PersistenceDeps["reader"]) =>
  reader`m.role = ${ROLE.assistant} AND TRIM(COALESCE(m.search_text, '')) <> ''`

export const makeSpaceReads = (
  reader: PersistenceDeps["reader"]
): Pick<SpaceStore["Service"], "overview" | "detail" | "detailSummary"> => ({
  overview: Effect.fn("SqliteSpaceStore.overview")(function* () {
    const cutoff = DateTime.formatIso(DateTime.subtract(yield* DateTime.now, { hours: 72 }))
    return yield* Effect.gen(function* () {
      const spaces = yield* reader<OverviewSpaceRow>`
        SELECT d.space_id, d.space_ref, d.name, d.instructions, d.instructions_source, d.page_path, d.page_id,
               d.inference_policy, d.proactivity, d.mark, d.kind, d.created_at, d.updated_at, d.archived_at,
               d.pinned_position,
               (SELECT m.search_text FROM session_messages AS m
                WHERE m.session_id = latest.session_id AND ${assistantTextSql(reader)}
                ORDER BY m.seq DESC LIMIT 1) AS last_text
        FROM spaces AS d
        LEFT JOIN sessions AS latest ON latest.session_id = (
          SELECT s.session_id FROM sessions AS s
          WHERE s.space_id = d.space_id AND s.archived_at IS NULL
            AND s.session_type = 'chat' AND s.parent_session_id IS NULL AND s.parent_message_id IS NULL
            AND EXISTS (
              SELECT 1 FROM session_messages AS m
              WHERE m.session_id = s.session_id AND ${assistantTextSql(reader)}
            )
          ORDER BY s.last_activity DESC, s.session_id DESC LIMIT 1
        )
        WHERE d.archived_at IS NULL
        ORDER BY d.kind <> 'main', d.pinned_position IS NULL, d.pinned_position,
                 COALESCE(
                   (SELECT MAX(s.last_activity) FROM sessions AS s
                    WHERE s.space_id = d.space_id AND s.archived_at IS NULL
                      AND s.session_type = 'chat' AND s.parent_session_id IS NULL),
                   d.created_at
                 ) DESC,
                 d.space_id DESC`
      const unreadRows = yield* reader<UnreadSpaceMessageRow>`
        WITH ranked AS (
          SELECT s.space_id, m.session_id, m.created_at, m.search_text,
                 ROW_NUMBER() OVER (PARTITION BY s.space_id ORDER BY m.created_at DESC, m.seq DESC, m.message_id DESC) AS rank
          FROM sessions AS s
          JOIN spaces AS active_space ON active_space.space_id = s.space_id AND active_space.archived_at IS NULL
          JOIN session_messages AS m ON m.session_id = s.session_id
          WHERE s.archived_at IS NULL AND s.session_type = 'chat'
            AND s.parent_session_id IS NULL AND s.parent_message_id IS NULL
            AND s.has_unread = 1 AND m.role = ${ROLE.assistant}
        )
        SELECT space_id, session_id, created_at, search_text FROM ranked
        WHERE rank = 1 ORDER BY created_at DESC, session_id DESC`
      const completedRows = yield* reader<CompletedBriefRow>`
        SELECT events.event_id, events.space_id,
               COALESCE(items.stable_key, 'event-' || events.event_id) AS stable_key,
               events.summary AS text, events.created_at AS completed_at, events.created_at AS updated_at
        FROM space_task_events AS events
        LEFT JOIN space_tasks AS items ON items.item_id = events.item_id
        WHERE events.event_type IN ('done', 'completed') AND events.created_at >= ${cutoff}
          AND EXISTS (SELECT 1 FROM spaces AS active_space WHERE active_space.space_id = events.space_id AND active_space.archived_at IS NULL)
        ORDER BY events.created_at DESC, events.event_id DESC LIMIT 6`
      const activeRows = yield* reader<ActiveBriefRow>`
        WITH ranked AS (
          SELECT wi.space_id, wi.stable_key, wi.text, wi.status, wi.owner, wi.updated_at,
                 ROW_NUMBER() OVER (PARTITION BY wi.space_id ORDER BY CASE wi.owner WHEN 'worker' THEN 0 ELSE 1 END, wi.updated_at DESC, wi.item_id DESC) AS rank
          FROM space_tasks AS wi
          JOIN spaces AS active_space ON active_space.space_id = wi.space_id
          WHERE active_space.archived_at IS NULL AND ${taskOpenSql("wi")}
            AND ${workActivitySql(reader, reader`wi`)} = 'working'
        )
        SELECT space_id, stable_key, text, status, owner, updated_at FROM ranked
        WHERE rank = 1 ORDER BY updated_at DESC LIMIT 6`
      const titles = new Map(spaces.map((row) => [row.space_id, row.name]))
      const unreadBySpace = new Map(
        unreadRows.map((row) => [
          row.space_id,
          {
            kind: SPACE_UNSEEN.unseen,
            at: row.created_at,
            session_id: row.session_id,
            line: previewLine(row.search_text) ?? ""
          }
        ])
      )
      const spaceValues = yield* Effect.forEach(spaces, (row) =>
        decodeRow(row, "overview").pipe(
          Effect.map((space) => ({
            key: space.space_id,
            space_ref: space.space_ref,
            kind: space.kind,
            title: space.name,
            page: publicPage(space.page_path),
            pinned: row.pinned_position !== null,
            mark: publicMark(space.mark),
            updated_at: space.updated_at,
            unseen: unreadBySpace.get(space.space_id) ?? { kind: SPACE_UNSEEN.caught_up },
            last_line: lastLine(row.last_text)
          }))
        )
      )
      return yield* Schema.decodeUnknownEffect(SpacesOverviewSchema)({
        spaces: spaceValues,
        unseen: unreadRows.map((row) => ({
          space_id: row.space_id,
          space_title: titles.get(row.space_id) ?? row.space_id,
          at: row.created_at,
          session_id: row.session_id,
          line: previewLine(row.search_text) ?? ""
        })),
        brief: {
          done: completedRows.map((row) => ({
            space_id: row.space_id,
            space_title: titles.get(row.space_id) ?? row.space_id,
            stable_key: row.stable_key,
            text: row.text,
            completed_at: row.completed_at,
            updated_at: row.updated_at
          })),
          in_progress: activeRows.map((row) => ({
            space_id: row.space_id,
            space_title: titles.get(row.space_id) ?? row.space_id,
            stable_key: row.stable_key,
            text: row.text,
            status: row.status,
            owner: row.owner,
            updated_at: row.updated_at
          }))
        }
      })
    }).pipe(Effect.mapError(preserve("overview", "Could not complete Space overview")))
  }),
  detailSummary: Effect.fn("SqliteSpaceStore.detailSummary")(function* (spaceId: string) {
    const validSpaceId = yield* requireNonEmpty(spaceId, (cause) =>
      storeError("detail", "invalid", "Space id must not be empty", undefined, cause)
    )
    return yield* Effect.gen(function* () {
      const rows = yield* reader<SummarySpaceRow>`
        SELECT d.space_id, d.space_ref, d.name, d.instructions, d.instructions_source, d.page_path, d.page_id,
               d.inference_policy, d.proactivity, d.mark, d.kind, d.created_at, d.updated_at, d.archived_at,
               c.session_id AS conversation_session_id,
               (SELECT COUNT(*) FROM space_tasks AS t
                WHERE t.space_id = d.space_id AND ${taskOpenSql("t")}) AS open_tasks,
               (SELECT COUNT(*) FROM sessions AS s
                WHERE s.space_id = d.space_id AND s.archived_at IS NULL
                  AND s.session_type = 'chat' AND s.parent_session_id IS NULL AND s.parent_message_id IS NULL)
               + CASE
                   WHEN c.session_id IS NOT NULL AND EXISTS (
                     SELECT 1 FROM sessions AS cs
                     WHERE cs.session_id = c.session_id AND cs.archived_at IS NULL
                       AND NOT (
                         cs.space_id IS d.space_id
                         AND cs.session_type IS 'chat'
                         AND cs.parent_session_id IS NULL
                         AND cs.parent_message_id IS NULL
                       )
                   ) THEN 1
                   ELSE 0
                 END AS chats
        FROM spaces AS d
        LEFT JOIN space_conversations AS c ON c.space_id = d.space_id
        WHERE d.space_id = ${validSpaceId} AND d.archived_at IS NULL
        LIMIT 1`
      const row = rows[0]
      if (row === undefined) return null
      const space = yield* decodeRow(row, "detail")
      return {
        space,
        conversation_session_id: row.conversation_session_id,
        counts: {
          open_tasks: row.open_tasks,
          chats: row.chats
        }
      }
    }).pipe(Effect.mapError(preserve("detail", "Could not complete Space detail", validSpaceId)))
  }),
  detail: Effect.fn("SqliteSpaceStore.detail")(function* (
    spaceId: string,
    view: SpaceDetailView = { kind: "full" }
  ) {
    const validSpaceId = yield* requireNonEmpty(spaceId, (cause) =>
      storeError("detail", "invalid", "Space id must not be empty", undefined, cause)
    )
    return yield* Effect.gen(function* () {
      const spaces = yield* reader<SpaceRow>`
        SELECT space_id, space_ref, name, instructions, instructions_source, page_path, page_id,
               inference_policy, proactivity, mark, kind, created_at, updated_at, archived_at
        FROM spaces WHERE space_id = ${validSpaceId} AND archived_at IS NULL LIMIT 1`
      if (spaces[0] === undefined) return null
      const space = yield* decodeRow(spaces[0], "detail")
      const conversation = yield* reader<{ readonly session_id: string }>`
        SELECT session_id FROM space_conversations WHERE space_id = ${validSpaceId}`
      const conversationId = conversation[0]?.session_id
      const sessions = yield* readDetailSessions(reader, validSpaceId, conversationId, view)
      const workItems = yield* readDetailWorkItems(reader, validSpaceId, view)
      const itemIds = workItems.map((row) => row.item_id)
      const workEvents = yield* readDetailWorkEvents(reader, validSpaceId, view)
      const workComments = yield* readDetailWorkComments(reader, validSpaceId, itemIds, view)
      const workAttachments = yield* readDetailWorkAttachments(reader, validSpaceId, itemIds, view)
      const activity = yield* readWorkState(reader, itemIds)
      const sourceMap = yield* makeWorkSourceSql(reader).read(itemIds)
      const items = yield* Effect.forEach(workItems, (row) =>
        decodeWorkItem(row, sourceMap.get(row.item_id) ?? [], activity.get(row.item_id))
      )
      const events = yield* Effect.forEach(workEvents, (row) =>
        decodeJson(evidenceSourceRefsSchema, row.source_refs).pipe(
          Effect.map((source_refs) => {
            const { summary, content_kind, ...event } = row
            return { ...event, source_refs, content: { kind: content_kind, text: summary } }
          })
        )
      )
      const results = view.kind === "full" ? yield* readTaskResults(reader, itemIds) : []
      return {
        space,
        conversation_session_id: conversationId ?? null,
        sessions,
        work: yield* Schema.decodeUnknownEffect(SnapshotRecordSchema)({
          results,
          work_items: items,
          events,
          comments: workComments,
          attachments: workAttachments
        })
      }
    }).pipe(Effect.mapError(preserve("detail", "Could not complete Space detail", validSpaceId)))
  })
})

const readDetailSessions = (
  reader: PersistenceDeps["reader"],
  spaceId: string,
  conversationId: string | undefined,
  view: SpaceDetailView
) => {
  switch (view.kind) {
    case "instructions":
    case "board":
      return Effect.succeed([])
    case "full":
    case "context":
      return Effect.gen(function* () {
        const sessionColumns = reader`s.session_id, s.public_ref, s.name, s.last_activity,
          (SELECT m.search_text FROM session_messages AS m
           WHERE m.session_id = s.session_id AND ${assistantTextSql(reader)}
           ORDER BY m.seq DESC LIMIT 1) AS last_text,
          (SELECT summary FROM chat_summaries WHERE session_id = s.session_id) AS summary`
        const limitSql = view.kind === "context" ? reader`LIMIT ${view.recentChats}` : reader``
        const recentRows = yield* reader<SessionDetailRow>`
          SELECT ${sessionColumns} FROM sessions AS s
          WHERE s.space_id = ${spaceId} AND s.archived_at IS NULL
            AND s.session_type = 'chat' AND s.parent_session_id IS NULL AND s.parent_message_id IS NULL
          ORDER BY s.last_activity DESC, s.session_id DESC
          ${limitSql}`
        const conversationRows =
          conversationId === undefined ||
          recentRows.some((row) => row.session_id === conversationId)
            ? []
            : yield* reader<SessionDetailRow>`
                SELECT ${sessionColumns} FROM sessions AS s
                WHERE s.session_id = ${conversationId} AND s.archived_at IS NULL`
        return [...recentRows, ...conversationRows]
          .toSorted(
            (left, right) =>
              right.last_activity.localeCompare(left.last_activity) ||
              right.session_id.localeCompare(left.session_id)
          )
          .map((row) => ({
            session_id: row.session_id,
            session_ref: row.public_ref,
            name: row.name,
            last_line: previewLine(row.last_text),
            last_activity: row.last_activity,
            summary: row.summary
          }))
      })
  }
}

const readDetailWorkItems = (
  reader: PersistenceDeps["reader"],
  spaceId: string,
  view: SpaceDetailView
) => {
  switch (view.kind) {
    case "full":
      return reader<WorkItemRow>`
        SELECT ${workItemColumns(reader)} FROM space_tasks WHERE space_id = ${spaceId}
        ORDER BY CASE status WHEN 'open' THEN 0 WHEN 'deferred' THEN 1 ELSE 2 END, updated_at DESC, item_id DESC`
    case "instructions":
      return reader<WorkItemRow>`
        SELECT ${workItemColumns(reader)} FROM space_tasks
        WHERE space_id = ${spaceId} AND ${taskOpenSql()}
        ORDER BY updated_at DESC, item_id DESC
        LIMIT ${view.openTaskLimit}`
    case "context":
    case "board":
      return reader<WorkItemRow>`
        SELECT * FROM (
          SELECT * FROM (
            SELECT ${workItemColumns(reader)} FROM space_tasks
            WHERE space_id = ${spaceId} AND ${taskUnfinishedSql()}
          )
          UNION ALL
          SELECT * FROM (
            SELECT ${workItemColumns(reader)} FROM space_tasks
            WHERE space_id = ${spaceId} AND NOT (${taskUnfinishedSql()})
            ORDER BY updated_at DESC, item_id DESC
            LIMIT ${view.settledTaskLimit}
          )
        )
        ORDER BY CASE status WHEN 'open' THEN 0 WHEN 'deferred' THEN 1 ELSE 2 END, updated_at DESC, item_id DESC`
  }
}

const readDetailWorkEvents = (
  reader: PersistenceDeps["reader"],
  spaceId: string,
  view: SpaceDetailView
) => {
  switch (view.kind) {
    case "full":
      return reader<WorkEventDetailRow>`
        SELECT event_id, space_id, item_id, run_ref, event_type, summary, content_kind, source_refs, created_at
        FROM space_task_events WHERE space_id = ${spaceId}
        ORDER BY created_at DESC, event_id DESC LIMIT 50`
    case "context":
    case "instructions":
    case "board":
      return Effect.succeed<ReadonlyArray<WorkEventDetailRow>>([])
  }
}

const readDetailWorkComments = (
  reader: PersistenceDeps["reader"],
  spaceId: string,
  itemIds: ReadonlyArray<string>,
  view: SpaceDetailView
) => {
  switch (view.kind) {
    case "context":
    case "instructions":
      return Effect.succeed<ReadonlyArray<WorkCommentDetailRow>>([])
    case "board":
      if (itemIds.length === 0) return Effect.succeed<ReadonlyArray<WorkCommentDetailRow>>([])
      return reader<WorkCommentDetailRow>`
        SELECT comment_id, space_id, item_id, author, body, created_at, kind
        FROM (
          SELECT comment_id, space_id, item_id, author, body, created_at, kind,
                 ROW_NUMBER() OVER (PARTITION BY item_id ORDER BY created_at DESC, comment_id DESC) AS recency
          FROM space_task_comments
          WHERE space_id = ${spaceId} AND item_id IN ${reader.in(itemIds)}
        ) WHERE recency <= ${view.commentsPerTask} ORDER BY created_at DESC, comment_id DESC`
    case "full":
      return reader<WorkCommentDetailRow>`
        SELECT comment_id, space_id, item_id, author, body, created_at, kind
        FROM (
          SELECT comment_id, space_id, item_id, author, body, created_at, kind,
                 ROW_NUMBER() OVER (PARTITION BY item_id ORDER BY created_at DESC, comment_id DESC) AS recency
          FROM space_task_comments WHERE space_id = ${spaceId}
        ) WHERE recency <= 5 ORDER BY created_at DESC, comment_id DESC`
  }
}

const readDetailWorkAttachments = (
  reader: PersistenceDeps["reader"],
  spaceId: string,
  itemIds: ReadonlyArray<string>,
  view: SpaceDetailView
) => {
  switch (view.kind) {
    case "context":
    case "instructions":
      return Effect.succeed<ReadonlyArray<WorkAttachmentDetailRow>>([])
    case "board":
      if (itemIds.length === 0) return Effect.succeed<ReadonlyArray<WorkAttachmentDetailRow>>([])
      return reader<WorkAttachmentDetailRow>`
        SELECT attachment.attachment_id, attachment.space_id, attachment.item_id,
               attachment.name, attachment.media_type, attachment.size,
               attachment.created_by, attachment.created_at
        FROM space_task_attachments AS attachment
        WHERE attachment.space_id = ${spaceId} AND attachment.item_id IN ${reader.in(itemIds)}
        ORDER BY attachment.created_at DESC, attachment.attachment_id DESC`
    case "full":
      return reader<WorkAttachmentDetailRow>`
        SELECT attachment.attachment_id, attachment.space_id, attachment.item_id,
               attachment.name, attachment.media_type, attachment.size,
               attachment.created_by, attachment.created_at
        FROM space_task_attachments AS attachment
        JOIN space_tasks AS item ON item.item_id = attachment.item_id AND item.space_id = attachment.space_id
        WHERE attachment.space_id = ${spaceId}
        ORDER BY attachment.created_at DESC, attachment.attachment_id DESC`
  }
}

export const makeSpaceLists = (
  sql: PersistenceDeps["writer"]["sql"]
): Pick<SpaceStore["Service"], "list" | "listArchived"> => ({
  list: Effect.fn("SqliteSpaceStore.list")(function* () {
    const rows = yield* sql<SpaceRow>`
      SELECT space_id, space_ref, name, instructions, instructions_source, page_path, page_id,
             inference_policy, proactivity, mark, kind, created_at, updated_at, archived_at
      FROM spaces WHERE archived_at IS NULL
      ORDER BY kind <> 'main', updated_at DESC, created_at DESC, space_id DESC`.pipe(
      Effect.mapError(preserve("list", "Could not list Spaces"))
    )
    return yield* Effect.forEach(rows, (row) => decodeRow(row, "list"))
  }),
  listArchived: Effect.fn("SqliteSpaceStore.listArchived")(function* () {
    const rows = yield* sql<SpaceRow>`
      SELECT space_id, space_ref, name, instructions, instructions_source, page_path, page_id,
             inference_policy, proactivity, mark, kind, created_at, updated_at, archived_at
      FROM spaces WHERE archived_at IS NOT NULL
      ORDER BY archived_at DESC, created_at DESC, space_id DESC`.pipe(
      Effect.mapError(preserve("list", "Could not list archived Spaces"))
    )
    return yield* Effect.forEach(rows, (row) => decodeRow(row, "list"))
  })
})
