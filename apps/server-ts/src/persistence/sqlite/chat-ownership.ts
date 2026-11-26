import { writtenByPersonSql } from "./person-written-sql.js"
import { Effect } from "effect"
import { Statement, type SqlClient } from "effect/unstable/sql"
import { keyMessageJson } from "./chat-key-message.js"
import { activeRunStatusList } from "./status-sets.js"
import { delegatedLinkSql, sessionDescendants } from "./tree-walk.js"
import type { SqlError } from "effect/unstable/sql/SqlError"

export const userChatSql = (alias?: string): Statement.Fragment => {
  const prefix = alias === undefined ? "" : `${alias}.`
  return Statement.fragment([
    Statement.literal(`${prefix}session_type = 'chat' AND ${prefix}origin_automation_id IS NULL`)
  ])
}

const ownedSessions = (sql: SqlClient.SqlClient, spaceId: string) => sql`
    ${sessionDescendants(sql, {
      name: "owned_tree",
      from: sql`SELECT session_id FROM sessions
        WHERE space_id = ${spaceId} AND ${userChatSql()} AND archived_at IS NULL`,
      where: delegatedLinkSql(sql),
      root: true
    })},
    owned(chat_session_id, session_id, session_ref) AS (
      SELECT owned_tree.root_session_id, owned_tree.session_id, session.public_ref
      FROM owned_tree JOIN sessions AS session ON session.session_id = owned_tree.session_id
    )`

export interface ChatSettledState {
  readonly session_id: string
  readonly session_ref: string
  readonly title: string | null
  readonly run_id: string | null
  readonly turn_id: string | null
  readonly status: string | null
  readonly owner_turn_id: string | null
  readonly pending: number
  readonly settled: boolean
}

export const readChatSettled = (
  sql: SqlClient.SqlClient,
  spaceId: string
): Effect.Effect<
  {
    settled: boolean
    session_id: string
    run_id: string | null
    turn_id: string | null
    pending: number
    status: string | null
    session_ref: string
    title: string | null
    owner_turn_id: string | null
  }[],
  SqlError,
  never
> => chatSettled(sql, spaceId)

const chatSettled = Effect.fn("Chat.settled")(function* (
  sql: SqlClient.SqlClient,
  spaceId: string
) {
  const rows = yield* sql<Omit<ChatSettledState, "settled"> & { readonly active: number }>`
    WITH RECURSIVE ${ownedSessions(sql, spaceId)}
    SELECT chat.session_id, chat.public_ref AS session_ref, chat.name AS title,
      latest.run_id, json_extract(latest.metadata_json, '$.turn_id') AS turn_id, latest.status,
      (SELECT json_extract(run.metadata_json, '$.turn_id') FROM chat_runs AS run
        JOIN chat_idempotency_keys AS request
          ON request.session_id = run.session_id AND request.client_id = run.client_id
            AND request.run_id = run.run_id
        WHERE run.session_id = chat.session_id
          AND ${writtenByPersonSql(sql, keyMessageJson(sql, "request"))}
          AND json_extract(run.metadata_json, '$.automation') IS NULL
        ORDER BY run.started_at DESC, run.run_id DESC LIMIT 1) AS owner_turn_id,
      (SELECT COUNT(*) FROM owned JOIN session_queued_messages AS queued
        ON queued.session_id = owned.session_id
        WHERE owned.chat_session_id = chat.session_id) AS pending,
      (SELECT COUNT(*) FROM owned JOIN chat_runs AS run ON run.session_id = owned.session_id
        WHERE owned.chat_session_id = chat.session_id AND run.status IN ${activeRunStatusList}) AS active
    FROM sessions AS chat
    LEFT JOIN chat_runs AS latest ON latest.run_id = (
      SELECT run_id FROM chat_runs WHERE session_id = chat.session_id
      ORDER BY started_at DESC, run_id DESC LIMIT 1)
    WHERE chat.session_id IN (SELECT chat_session_id FROM owned)
    ORDER BY chat.session_id`
  return rows.map(({ active, ...row }) => ({ ...row, settled: active === 0 && row.pending === 0 }))
})

export const ownerTurnFingerprint = (
  chats: ReadonlyArray<ChatSettledState>
): { session_id: string; owner_turn_id: string | null; pending: number }[] =>
  chats.map((chat) => ({
    session_id: chat.session_id,
    owner_turn_id: chat.owner_turn_id,
    pending: chat.pending
  }))
