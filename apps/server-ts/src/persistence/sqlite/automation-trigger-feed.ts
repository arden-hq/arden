import type { SqlClient } from "effect/unstable/sql"
import { Clock, Effect, Schema } from "effect"
import { readHeadSequence } from "@arden-hq/journal/effect"
import { type EventAutomationTrigger, TRIGGER_TYPE } from "@arden-hq/protocol/automations"

import type { PersistenceDeps } from "./deps.js"
import type { WikiEventOutbox } from "../automations/wiki-event-outbox.js"
import {
  ASK_REF_KIND,
  type AskFeedRow,
  type AskRef,
  type AutomationRules,
  type AutomationTriggerEvent,
  type EventChat,
  type JournalReads,
  type QuietChat
} from "../automations/model.js"
import { AutomationStoreError } from "../automations/store.js"
import {
  AutomationTriggers,
  type SourceCursorRef,
  TRIGGER_FEED_KIND,
  type TriggerFeedRecord
} from "../automations/triggers.js"
import { SESSION_LIFECYCLE_STREAM_ID } from "../sessions/events.js"
import { causedChainDepth } from "../automations/chain-depth.js"
import { causingAutomation, causingWakeDepth } from "./run-cause.js"
import { cooldownEnd, freshRow } from "./automation-enqueue.js"
import { decodeJson } from "./json.js"
import { iso } from "../../runtime/clock.js"
import { itemDetailOf } from "./permissions.js"
import {
  armChatQuiet,
  listenerTriggers,
  loadQuietChat,
  makeTriggerArming
} from "./automation-trigger-arming.js"
import { pendingDecisionCards } from "./run-question-read.js"
import { runColumns, runDestinationSessionId } from "./run-context.js"
import {
  type AutomationStoreDeps,
  listensFor,
  listensForEvents,
  queuedEventType,
  storeError,
  type StoreOperation
} from "./automation-rows.js"
import {
  type DispatchInTransaction,
  makeAutomationEventDispatch
} from "./automation-event-dispatch.js"

interface AskSqlRow {
  readonly ask_key: string
  readonly kind: "question" | "approval" | "connection"
  readonly text: string | null
  readonly detail: string | null
  readonly tool_name: string | null
  readonly asked_at: string
  readonly session_id: string | null
  readonly public_ref: string | null
  readonly chat_name: string | null
  readonly space_name: string | null
  readonly produced_by: string | null
  readonly automation_name: string | null
  readonly chain_depth: number
}

const readOpenAsk = Effect.fnUntraced(function* (sql: SqlClient.SqlClient, ask: AskRef) {
  const runJoins = sql`LEFT JOIN scheduled_tasks AS automation
    ON automation.task_id = ${causingAutomation(sql, "run")}`
  const cards = (runId: string, toolCallId: string) => sql`
    SELECT 'approval:' || card.run_id || ':' || card.tool_call_id AS ask_key,
      CASE json_extract(card.payload_json, '$.approval_data._tag')
        WHEN 'ConnectionRequired' THEN 'connection' ELSE 'approval' END AS kind,
      COALESCE(card.preview, card.action) AS text, NULL AS detail,
      card.tool_name, card.requested_at AS asked_at,
      chat.session_id, chat.public_ref, chat.name AS chat_name, space.name AS space_name,
      ${causingAutomation(sql, "run")} AS produced_by, automation.name AS automation_name,
      ${causingWakeDepth(sql, "run")} AS chain_depth
    FROM (${pendingDecisionCards(sql)}) AS card
    JOIN chat_runs AS run ON run.run_id = card.run_id
    ${runJoins}
    LEFT JOIN sessions AS chat ON chat.session_id = card.destination_session_id
    LEFT JOIN spaces AS space ON space.space_id = chat.space_id
    WHERE card.run_id = ${runId} AND card.tool_call_id = ${toolCallId}
      AND card.kind = 'tool_approval'`
  const rows =
    ask.kind === ASK_REF_KIND.question
      ? yield* sql<AskSqlRow>`
          SELECT 'question:' || question.question_id AS ask_key, 'question' AS kind,
            json_extract(question.content, '$.prompt') AS text,
            json_extract(question.content, '$.detail') AS detail,
            NULL AS tool_name, question.created_at AS asked_at,
            chat.session_id, chat.public_ref, chat.name AS chat_name, space.name AS space_name,
            ${causingAutomation(sql, "run")} AS produced_by, automation.name AS automation_name,
            ${causingWakeDepth(sql, "run")} AS chain_depth
          FROM run_questions AS question
          JOIN chat_runs AS run ON run.run_id = question.run_id
          ${runJoins}
          LEFT JOIN sessions AS chat ON chat.session_id = ${runDestinationSessionId(sql, runColumns(sql, "run"))}
          LEFT JOIN spaces AS space ON space.space_id = chat.space_id
          WHERE question.question_id = ${ask.questionId}
            AND question.resolution IS NULL AND question.closed_at IS NULL`
      : yield* sql<AskSqlRow>`${cards(ask.runId, ask.toolCallId)} LIMIT 1`
  const row = rows[0]
  return row === undefined ? undefined : askRow(row)
})

const askOfKey = (key: string) => {
  if (key.startsWith("question:")) return { kind: ASK_REF_KIND.question, questionId: key.slice(9) }
  const card = /^approval:(.+):([^:]+)$/u.exec(key)
  return card?.[1] === undefined || card[2] === undefined
    ? undefined
    : { kind: ASK_REF_KIND.card, runId: card[1], toolCallId: card[2] }
}

export const dropClosedAsks = Effect.fnUntraced(function* (sql: SqlClient.SqlClient, now: string) {
  const due = yield* sql<{ readonly id: number; readonly ask_key: string }>`
    SELECT id, json_extract(context, '$.trigger_context_snapshot.event_key') AS ask_key
    FROM automation_event_queue
    WHERE source = 'event' AND ${freshRow(sql)}
      AND ${queuedEventType(sql)} = 'ask.waiting'
      AND (next_attempt_at IS NULL OR next_attempt_at <= ${now})`
  for (const row of due) {
    const ask = askOfKey(row.ask_key)
    const open = ask === undefined ? undefined : yield* readOpenAsk(sql, ask)
    if (open === undefined) yield* sql`DELETE FROM automation_event_queue WHERE id = ${row.id}`
  }
})

const askRow = (row: AskSqlRow): AskFeedRow => ({
  kind: row.kind,
  key: row.ask_key,
  text: row.text ?? "",
  detail: row.detail ?? undefined,
  toolName: row.tool_name ?? undefined,
  askedAt: row.asked_at,
  chat:
    row.session_id === null || row.public_ref === null
      ? undefined
      : {
          sessionId: row.session_id,
          publicRef: row.public_ref,
          name: row.chat_name ?? undefined,
          spaceName: row.space_name ?? undefined
        },
  producedBy: row.produced_by ?? undefined,
  automationName: row.automation_name ?? undefined,
  chainDepth: causedChainDepth(row.produced_by, row.chain_depth)
})

const ITEMS_BATCH = 200

const ItemCursorSchema = Schema.Struct({
  fetched_at: Schema.String,
  item_id: Schema.String
})

const CONNECTION_ITEMS: SourceCursorRef = {
  eventType: "email.received",
  source: "connection_items"
}

const makeAutomationEventFeeds = ({
  writer,
  rules,
  dispatchInTransaction
}: Pick<PersistenceDeps, "writer"> & {
  readonly rules: AutomationRules["Service"]
  readonly dispatchInTransaction: DispatchInTransaction
}) => {
  const sql = writer.sql
  const eventSources = (eventType: string) => `event_source:${eventType}:`
  const sourceNamespace = (ref: SourceCursorRef) => `${eventSources(ref.eventType)}${ref.source}`
  const readCursor = (ref: SourceCursorRef) =>
    sql<{ readonly state: string }>`
      SELECT state FROM monitor_state WHERE namespace = ${sourceNamespace(ref)}`.pipe(
      Effect.map(([row]) => row?.state)
    )
  const publish = Effect.fnUntraced(function* (
    ref: SourceCursorRef,
    events: ReadonlyArray<AutomationTriggerEvent | undefined>,
    cursor: string | undefined
  ) {
    let queued = 0
    for (const event of events) {
      if (event !== undefined) queued += (yield* dispatchInTransaction(event)).queued
    }
    if (cursor === undefined) {
      yield* sql`DELETE FROM monitor_state WHERE namespace = ${sourceNamespace(ref)}`
      return { queued }
    }
    yield* sql`
      INSERT INTO monitor_state (namespace, state, updated_at)
      VALUES (${sourceNamespace(ref)}, ${cursor}, ${iso(yield* Clock.currentTimeMillis)})
      ON CONFLICT(namespace) DO UPDATE SET state = excluded.state, updated_at = excluded.updated_at`
    return { queued }
  })
  const publishConnectionItems = Effect.fnUntraced(function* () {
    const state = yield* readCursor(CONNECTION_ITEMS)
    if (state === undefined)
      return yield* publish(CONNECTION_ITEMS, [], JSON.stringify(yield* newestItem(sql)))
    const rows = yield* itemRows(sql, yield* decodeJson(ItemCursorSchema, state))
    const last = rows.at(-1)
    if (last === undefined) return { queued: 0 }
    return yield* publish(
      CONNECTION_ITEMS,
      rows.map(({ row, watched }) => (watched ? rules.connectionItemEvent(row) : undefined)),
      JSON.stringify({ fetched_at: last.fetchedAt, item_id: last.row.itemId })
    )
  })
  const failed = (message: string) => (cause: unknown) =>
    cause instanceof AutomationStoreError
      ? cause
      : storeError("dispatch_event", "storage", message, undefined, cause)
  return {
    publishConnectionItems: () =>
      writer
        .transact(publishConnectionItems())
        .pipe(Effect.mapError(failed("Could not publish connection item events"))),
    readSourceCursor: (ref: SourceCursorRef) =>
      writer
        .transact(readCursor(ref))
        .pipe(Effect.mapError(failed(`Could not read the ${ref.source} cursor`))),
    publishSourceEvents: ({
      events,
      cursor,
      ...ref
    }: SourceCursorRef & {
      readonly events: ReadonlyArray<AutomationTriggerEvent | undefined>
      readonly cursor: string | undefined
    }) =>
      writer
        .transact(publish(ref, events, cursor))
        .pipe(Effect.mapError(failed(`Could not publish ${ref.source} events`))),
    releaseSourceCursors: (
      eventType: SourceCursorRef["eventType"],
      options?: { readonly keep?: ReadonlyArray<string> }
    ) => {
      const prefix = eventSources(eventType)
      const kept = (options?.keep ?? []).map((source) => sourceNamespace({ eventType, source }))
      return writer
        .transact(
          kept.length === 0
            ? sql`DELETE FROM monitor_state
                WHERE substr(namespace, 1, ${prefix.length}) = ${prefix}`
            : sql`DELETE FROM monitor_state
                WHERE substr(namespace, 1, ${prefix.length}) = ${prefix}
                  AND namespace NOT IN ${sql.in(kept)}`
        )
        .pipe(
          Effect.asVoid,
          Effect.mapError(failed(`Could not release the ${eventType} source cursors`))
        )
    }
  }
}

const readTaskHistory = (sql: SqlClient.SqlClient, eventId: number) =>
  sql<{
    readonly event_id: number
    readonly event_type: string
    readonly summary: string
    readonly created_at: string
    readonly item_id: string
    readonly stable_key: string
    readonly text: string
    readonly status: string
    readonly blocked: number
    readonly space_id: string | null
    readonly space_name: string | null
  }>`
    SELECT event.event_id, event.event_type, event.summary, event.created_at,
      task.item_id, task.stable_key, task.text, task.status, task.blocked,
      task.space_id, space.name AS space_name
    FROM space_task_events AS event
    JOIN space_tasks AS task ON task.item_id = event.item_id
    LEFT JOIN spaces AS space ON space.space_id = task.space_id
    WHERE event.event_id = ${eventId}
  `.pipe(
    Effect.map(([row]) =>
      row === undefined
        ? undefined
        : {
            eventId: row.event_id,
            kind: row.event_type,
            summary: row.summary,
            at: row.created_at,
            itemId: row.item_id,
            key: row.stable_key,
            text: row.text,
            status: row.status,
            blocked: row.blocked === 1,
            spaceId: row.space_id ?? undefined,
            spaceName: row.space_name ?? undefined
          }
    )
  )

const newestItem = (sql: SqlClient.SqlClient) =>
  sql<{ readonly fetched_at: string; readonly item_id: string }>`
    SELECT fetched_at, item_id FROM connection_items
    ORDER BY fetched_at DESC, item_id DESC LIMIT 1`.pipe(
    Effect.map((rows) => rows[0] ?? { fetched_at: "", item_id: "" })
  )

const itemRows = (
  sql: SqlClient.SqlClient,
  cursor: { readonly fetched_at: string; readonly item_id: string }
) =>
  sql<{
    readonly item_id: string
    readonly source: string
    readonly thread_key: string
    readonly title: string
    readonly sender: string | null
    readonly received_at: string
    readonly snippet: string
    readonly detail: string | null
    readonly fetched_at: string
    readonly watched: number
  }>`
    SELECT item.item_id, item.source, item.thread_key, item.title, item.sender,
      item.received_at, item.snippet, item.detail, item.fetched_at,
      (watch.watched_from IS NULL
        OR julianday(item.received_at) >= julianday(watch.watched_from)) AS watched
    FROM connection_items AS item
    LEFT JOIN connection_cursors AS watch
      ON watch.source = item.source AND watch.account = item.account
    WHERE (item.fetched_at, item.item_id) > (${cursor.fetched_at}, ${cursor.item_id})
    ORDER BY item.fetched_at, item.item_id
    LIMIT ${ITEMS_BATCH}
  `.pipe(
    Effect.map((rows) =>
      rows.map((row) => ({
        fetchedAt: row.fetched_at,
        watched: row.watched === 1,
        row: {
          itemId: row.item_id,
          source: row.source,
          threadKey: row.thread_key,
          title: row.title,
          sender: row.sender ?? undefined,
          receivedAt: row.received_at,
          snippet: row.snippet,
          detail: itemDetailOf(row.detail)
        }
      }))
    )
  )

export const makeAutomationTriggerFeed = ({
  writer,
  sessionEvents,
  rules
}: Pick<AutomationStoreDeps, "writer" | "sessionEvents" | "rules">): {
  readonly triggers: AutomationTriggers["Service"]
  readonly outbox: WikiEventOutbox["Service"]
} => {
  const sql = writer.sql
  const { listeningAutomations, armTrigger, rearmAutomation } = makeTriggerArming({
    writer,
    sessionEvents
  })
  const eventDispatch = makeAutomationEventDispatch({ writer, sessionEvents, rules })
  const unread = Effect.mapError((cause: unknown) =>
    storeError(
      "trigger_feed",
      "storage",
      "Could not read what a journal record names",
      undefined,
      cause
    )
  )
  const journalReads: JournalReads = {
    chat: (sessionId) => loadEventChat(sql, sessionId).pipe(unread),
    taskHistory: (eventId) => readTaskHistory(sql, eventId).pipe(unread),
    openAsk: (ask) => readOpenAsk(sql, ask).pipe(unread)
  }
  const readTriggerCursor = Effect.fn("SqliteAutomationStore.readTriggerCursor")(function* (
    operation: StoreOperation
  ) {
    const rows = yield* sql<{ readonly after_sequence: number }>`
      SELECT after_sequence FROM automation_trigger_cursor
      WHERE stream_id = ${SESSION_LIFECYCLE_STREAM_ID}
      LIMIT 1
    `.pipe(
      Effect.mapError((cause) =>
        storeError(
          operation,
          "storage",
          "Could not read the trigger-listener cursor",
          undefined,
          cause
        )
      )
    )
    return rows[0]?.after_sequence ?? 0
  })

  const triggerCursor = Effect.fn("SqliteAutomationStore.triggerCursor")(function* () {
    return yield* writer
      .transact(
        Effect.gen(function* () {
          const head = (yield* readHeadSequence(sql, SESSION_LIFECYCLE_STREAM_ID)) ?? 0
          const rows = yield* sql<{ readonly after_sequence: number }>`
          SELECT after_sequence FROM automation_trigger_cursor
          WHERE stream_id = ${SESSION_LIFECYCLE_STREAM_ID}
          LIMIT 1
        `
          const stored = rows[0]?.after_sequence
          if (stored !== undefined) return { afterSequence: stored, head }
          yield* sql`
          INSERT INTO automation_trigger_cursor (stream_id, after_sequence)
          VALUES (${SESSION_LIFECYCLE_STREAM_ID}, ${head})
        `
          return { afterSequence: head, head }
        })
      )
      .pipe(
        Effect.mapError((cause) =>
          cause instanceof AutomationStoreError
            ? cause
            : storeError(
                "trigger_feed",
                "storage",
                "Could not initialize the trigger-listener cursor",
                undefined,
                cause
              )
        )
      )
  })

  const applyTriggerFeedRecord = Effect.fn("SqliteAutomationStore.applyTriggerFeedRecord")(
    function* (record: TriggerFeedRecord) {
      return yield* writer
        .transact(
          Effect.gen(function* () {
            const cursor = yield* readTriggerCursor("trigger_feed")
            if (record.sequence <= cursor) return
            const nowMs = yield* Clock.currentTimeMillis
            if (record.journal !== undefined)
              for (const raised of yield* rules.fromJournal(record.journal, journalReads))
                yield* eventDispatch.dispatchInTransaction(
                  raised.event,
                  raised.dueAt === undefined ? {} : { dueAt: raised.dueAt }
                )
            if (record.kind !== TRIGGER_FEED_KIND.other && record.sessionId !== null) {
              const sessionId = record.sessionId
              let quietChat: QuietChat | null | undefined
              for (const task of yield* listeningAutomations("trigger_feed")) {
                if (task.chatQuiet !== null && record.kind !== TRIGGER_FEED_KIND.runCompleted) {
                  quietChat ??= yield* loadQuietChat(sql, sessionId)
                  if (quietChat !== null) {
                    yield* armChatQuiet({
                      writer: { sql, sessionEvents },
                      rules,
                      automationId: task.automationId,
                      trigger: task.chatQuiet,
                      chat: quietChat,
                      atMs: record.atMs,
                      nowMs
                    })
                  }
                }
                if (task.idle !== null && record.kind === TRIGGER_FEED_KIND.inputCommitted) {
                  yield* sql`INSERT INTO automation_idle_state (task_id, latest_input_sequence, latest_input_at)
                      VALUES (${task.automationId}, ${record.sequence}, ${iso(record.atMs)})
                      ON CONFLICT(task_id) DO UPDATE SET
                        latest_input_sequence = excluded.latest_input_sequence,
                        latest_input_at = excluded.latest_input_at
                      WHERE excluded.latest_input_sequence > automation_idle_state.latest_input_sequence`
                  yield* armTrigger(task.automationId, record.atMs + task.idle * 60_000, {
                    source: "idle",
                    queued_at: iso(nowMs),
                    input_sequence: record.sequence,
                    input_at: iso(record.atMs)
                  })
                }
                if (
                  task.count !== null &&
                  record.kind === TRIGGER_FEED_KIND.runCompleted &&
                  record.atMs >=
                    ((yield* cooldownEnd(sql, task.automationId)) ?? Number.NEGATIVE_INFINITY)
                ) {
                  const counted = yield* sql<{ readonly count: number }>`
                INSERT INTO automation_count_state (task_id, session_id, count, updated_at, through_sequence)
                VALUES (${task.automationId}, ${record.sessionId}, 1, ${iso(nowMs)}, ${record.sequence})
                ON CONFLICT (task_id, session_id)
                DO UPDATE SET count = count + 1, updated_at = ${iso(nowMs)}, through_sequence = ${record.sequence}
                RETURNING count
              `
                  if ((counted[0]?.count ?? 0) >= task.count) {
                    yield* armTrigger(task.automationId, record.atMs, {
                      source: "count",
                      queued_at: iso(nowMs),
                      session_id: record.sessionId,
                      through: { kind: "message", sequence: record.sequence },
                      every_n: task.count
                    })
                    yield* sql`
                    DELETE FROM automation_count_state
                    WHERE task_id = ${task.automationId} AND session_id = ${record.sessionId}
                  `
                  }
                }
              }
            }
            yield* sql`
          INSERT INTO automation_trigger_cursor (stream_id, after_sequence)
          VALUES (${SESSION_LIFECYCLE_STREAM_ID}, ${record.sequence})
          ON CONFLICT (stream_id) DO UPDATE SET after_sequence = ${record.sequence}
        `
          })
        )
        .pipe(
          Effect.mapError((cause) =>
            cause instanceof AutomationStoreError
              ? cause
              : storeError(
                  "trigger_feed",
                  "storage",
                  "Could not apply the trigger feed record",
                  undefined,
                  cause
                )
          )
        )
    }
  )

  const listeningEventTriggers = Effect.fn("SqliteAutomationStore.listeningEventTriggers")(
    function* () {
      const rows = yield* sql<{
        readonly task_id: string
        readonly triggers: string
        readonly paused_at: string | null
      }>`
      SELECT task_id, triggers, paused_at
      FROM scheduled_tasks
      WHERE ${listensForEvents(sql, sql`scheduled_tasks`)}
        AND purpose IN ('user_automation', 'system')
      ORDER BY task_id
    `.pipe(
        Effect.mapError((cause) =>
          storeError(
            "event_triggers",
            "storage",
            "Could not inspect live Automation event triggers",
            undefined,
            cause
          )
        )
      )
      const events: Array<EventAutomationTrigger> = []
      for (const row of rows) {
        for (const trigger of (yield* listenerTriggers(row)) ?? []) {
          if (
            trigger.type === TRIGGER_TYPE.event &&
            listensFor({ pausedAt: row.paused_at, eventType: trigger.event_type })
          )
            events.push(trigger)
        }
      }
      return events
    }
  )

  const rearmIdleTriggers = Effect.fn("SqliteAutomationStore.rearmIdleTriggers")(function* () {
    yield* writer
      .transact(
        Effect.gen(function* () {
          const tasks = (yield* listeningAutomations("rearm_idle")).filter(
            (task) => task.idle !== null
          )
          if (tasks.length === 0) return
          const nowMs = yield* Clock.currentTimeMillis
          for (const task of tasks) {
            yield* rearmAutomation({ ...task, count: null }, nowMs)
          }
        })
      )
      .pipe(
        Effect.mapError((cause) =>
          cause instanceof AutomationStoreError
            ? cause
            : storeError(
                "rearm_idle",
                "storage",
                "Could not re-arm idle triggers",
                undefined,
                cause
              )
        )
      )
  })

  return {
    triggers: AutomationTriggers.of({
      triggerCursor,
      applyTriggerFeedRecord,
      dispatchEvent: eventDispatch.dispatchEvent,
      ...makeAutomationEventFeeds({
        writer,
        rules,
        dispatchInTransaction: eventDispatch.dispatchInTransaction
      }),
      listeningEventTriggers,
      rearmIdleTriggers
    }),
    outbox: eventDispatch.outbox
  }
}

const loadEventChat = (sql: SqlClient.SqlClient, sessionId: string) =>
  sql<{
    readonly public_ref: string
    readonly name: string | null
    readonly space_name: string | null
  }>`
    SELECT chat.public_ref, chat.name, space.name AS space_name
    FROM sessions AS chat LEFT JOIN spaces AS space ON space.space_id = chat.space_id
    WHERE chat.session_id = ${sessionId}`.pipe(
    Effect.map(([chat]): EventChat | undefined =>
      chat === undefined
        ? undefined
        : {
            sessionId,
            publicRef: chat.public_ref,
            name: chat.name ?? undefined,
            spaceName: chat.space_name ?? undefined
          }
    )
  )
