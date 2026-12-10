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
import { taskOpenSql } from "./task-status-sql.js"
import { type SpaceDetailOptions, type SpaceStore, SpaceStoreError } from "../spaces/store.js"
import { preserveOrMap, requireNonEmpty } from "./store-helpers.js"

interface OverviewSpaceRow extends SpaceRow {
  readonly pinned_position: number | null
  readonly last_text: string | null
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
      const spaces = yield* reader<SpaceRow>`
        SELECT space_id, space_ref, name, instructions, instructions_source, page_path, page_id,
               inference_policy, proactivity, mark, kind, created_at, updated_at, archived_at
        FROM spaces WHERE space_id = ${validSpaceId} AND archived_at IS NULL LIMIT 1`
      if (spaces[0] === undefined) return null
      const space = yield* decodeRow(spaces[0], "detail")
      const conversation = yield* reader<{ readonly session_id: string }>`
        SELECT session_id FROM space_conversations WHERE space_id = ${validSpaceId}`
      const conversationId = conversation[0]?.session_id ?? null
      const openTaskRows = yield* reader<{ readonly count: number }>`
        SELECT COUNT(*) AS count FROM space_tasks
        WHERE space_id = ${validSpaceId} AND ${taskOpenSql()}`
      const primaryChatRows = yield* reader<{ readonly count: number }>`
        SELECT COUNT(*) AS count FROM sessions AS s
        WHERE s.space_id = ${validSpaceId} AND s.archived_at IS NULL
          AND s.session_type = 'chat' AND s.parent_session_id IS NULL AND s.parent_message_id IS NULL`
      const extraConversationRows =
        conversationId === null
          ? []
          : yield* reader<{ readonly present: number }>`
              SELECT 1 AS present FROM sessions AS s
              WHERE s.session_id = ${conversationId} AND s.archived_at IS NULL
                AND NOT (
                  s.space_id = ${validSpaceId}
                  AND s.session_type = 'chat'
                  AND s.parent_session_id IS NULL
                  AND s.parent_message_id IS NULL
                )
              LIMIT 1`
      return {
        space,
        conversation_session_id: conversationId,
        counts: {
          open_tasks: openTaskRows[0]?.count ?? 0,
          chats: (primaryChatRows[0]?.count ?? 0) + extraConversationRows.length
        }
      }
    }).pipe(Effect.mapError(preserve("detail", "Could not complete Space detail", validSpaceId)))
  }),
  detail: Effect.fn("SqliteSpaceStore.detail")(function* (
    spaceId: string,
    options?: SpaceDetailOptions
  ) {
    const validSpaceId = yield* requireNonEmpty(spaceId, (cause) =>
      storeError("detail", "invalid", "Space id must not be empty", undefined, cause)
    )
    const includeWorkDetails = options?.includeWorkDetails ?? true
    const includeWorkEvents = options?.includeWorkEvents ?? includeWorkDetails
    const includeWorkResults = options?.includeWorkResults ?? includeWorkDetails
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
      const sessions =
        options?.recentChats === 0
          ? []
          : yield* Effect.gen(function* () {
              const sessionColumns = reader`s.session_id, s.public_ref, s.name, s.last_activity,
                (SELECT m.search_text FROM session_messages AS m
                 WHERE m.session_id = s.session_id AND ${assistantTextSql(reader)}
                 ORDER BY m.seq DESC LIMIT 1) AS last_text,
                (SELECT summary FROM chat_summaries WHERE session_id = s.session_id) AS summary`
              const recentRows = yield* reader<SessionDetailRow>`
                SELECT ${sessionColumns} FROM sessions AS s
                WHERE s.space_id = ${validSpaceId} AND s.archived_at IS NULL
                  AND s.session_type = 'chat' AND s.parent_session_id IS NULL AND s.parent_message_id IS NULL
                ORDER BY s.last_activity DESC, s.session_id DESC
                LIMIT ${options?.recentChats ?? -1}`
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
      const workItems = yield* reader<WorkItemRow>`
        SELECT ${workItemColumns(reader)} FROM space_tasks WHERE space_id = ${validSpaceId}
        ORDER BY CASE status WHEN 'open' THEN 0 WHEN 'deferred' THEN 1 ELSE 2 END, updated_at DESC, item_id DESC`
      const workEvents = includeWorkEvents
        ? yield* reader<WorkEventDetailRow>`
            SELECT event_id, space_id, item_id, run_ref, event_type, summary, content_kind, source_refs, created_at
            FROM space_task_events WHERE space_id = ${validSpaceId}
            ORDER BY created_at DESC, event_id DESC LIMIT 50`
        : []
      const workComments = includeWorkDetails
        ? yield* reader<WorkCommentDetailRow>`
            SELECT comment_id, space_id, item_id, author, body, created_at, kind
            FROM (
              SELECT comment_id, space_id, item_id, author, body, created_at, kind,
                     ROW_NUMBER() OVER (PARTITION BY item_id ORDER BY created_at DESC, comment_id DESC) AS recency
              FROM space_task_comments WHERE space_id = ${validSpaceId}
            ) WHERE recency <= 5 ORDER BY created_at DESC, comment_id DESC`
        : []
      const workAttachments = includeWorkDetails
        ? yield* reader<WorkAttachmentDetailRow>`
            SELECT attachment.attachment_id, attachment.space_id, attachment.item_id,
                   attachment.name, attachment.media_type, attachment.size,
                   attachment.created_by, attachment.created_at
            FROM space_task_attachments AS attachment
            JOIN space_tasks AS item ON item.item_id = attachment.item_id AND item.space_id = attachment.space_id
            WHERE attachment.space_id = ${validSpaceId}
            ORDER BY attachment.created_at DESC, attachment.attachment_id DESC`
        : []
      const itemIds = workItems.map((row) => row.item_id)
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
      return {
        space,
        conversation_session_id: conversationId ?? null,
        sessions,
        work: yield* Schema.decodeUnknownEffect(SnapshotRecordSchema)({
          results: includeWorkResults ? yield* readTaskResults(reader, itemIds) : [],
          work_items: items,
          events,
          comments: workComments,
          attachments: workAttachments
        })
      }
    }).pipe(Effect.mapError(preserve("detail", "Could not complete Space detail", validSpaceId)))
  })
})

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
