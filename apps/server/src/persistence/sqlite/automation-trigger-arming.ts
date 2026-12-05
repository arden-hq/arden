import type { Row } from "effect/unstable/sql/SqlConnection"
import type { SqlClient } from "effect/unstable/sql"
import type { SqlError } from "effect/unstable/sql/SqlError"
import type { Statement } from "effect/unstable/sql/Statement"
import {
  AUTOMATION_EVENT_TYPE,
  AUTOMATION_OCCURRENCE,
  type AutomationCountThrough,
  type AutomationTrigger,
  type AutomationTriggerContext,
  type AutomationTriggerInput,
  type EventAutomationTrigger,
  mergeTriggerInputs,
  type StoredTriggers,
  TRIGGER_MERGE,
  TRIGGER_TYPE,
  type TriggerMerge
} from "@arden-hq/protocol/automations"
import {
  AutomationCountThroughSchema,
  AutomationTriggerSchema
} from "@arden-hq/protocol/effect/automations"
import { Effect, Option, Schema } from "effect"
import { ROLE } from "@arden-hq/std/message-vocabulary"

import type { PersistenceDeps } from "./deps.js"
import type { SessionLifecycleEventError } from "../sessions/events.js"
import type { UnitOfWork } from "../unit-of-work.js"
import { AutomationStoreError } from "../automations/store.js"
import {
  eventFromSnapshot,
  matchEvent,
  QueueContextSchema,
  storeError,
  type StoreOperation
} from "./automation-rows.js"
import { chatActivitySql } from "./turns.js"
import { decodeJson, encodeJson, type JsonColumnError } from "./json.js"
import { enqueue, freshRow, type QueueWriter } from "./automation-enqueue.js"
import { eventCauseOf } from "../automations/event-cause.js"
import { hasRunOnlyIf } from "../automations/system-settings.js"
import { iso } from "../../runtime/clock.js"
import { renderEvent } from "../automations/event-text.js"
import { runOnlyIfSentences } from "../automations/event-words.js"
import {
  type AutomationRules,
  EVENT_TRIGGER_REFUSAL,
  InvalidAutomationScheduleError,
  type PersonalAutomationTriggers,
  type QuietChat
} from "../automations/model.js"

const QUIET_AFTER_MS = 10 * 60_000

export const loadQuietChat = Effect.fn("SqliteAutomationStore.loadQuietChat")(function* (
  sql: SqlClient.SqlClient,
  sessionId: string
) {
  const rows = yield* sql<{
    readonly public_ref: string
    readonly name: string | null
    readonly space_name: string | null
  }>`
    SELECT s.public_ref, s.name, d.name AS space_name
    FROM sessions AS s LEFT JOIN spaces AS d ON d.space_id = s.space_id
    WHERE s.session_id = ${sessionId}
      AND s.archived_at IS NULL
  `
  const chat = rows[0]
  if (chat === undefined) return null
  const messages = yield* sql<{
    readonly seq: number
    readonly role: typeof ROLE.user | typeof ROLE.assistant
    readonly created_at: string
    readonly text: string | null
  }>`
    SELECT seq, role, created_at, search_text AS text FROM session_messages
    WHERE session_id = ${sessionId}
      AND ${chatActivitySql(sql, sql`message_json`)}
      AND json_type(message_json, '$.post') IS NULL
    ORDER BY seq DESC
    LIMIT 200
  `
  return {
    sessionId,
    publicRef: chat.public_ref,
    name: chat.name,
    spaceName: chat.space_name,
    messages: messages.map((message) => ({
      seq: message.seq,
      role: message.role,
      createdAt: message.created_at,
      text: message.text ?? ""
    }))
  } satisfies QuietChat
})

export const armChatQuiet = Effect.fn("SqliteAutomationStore.armChatQuiet")(function* (input: {
  readonly writer: QueueWriter
  readonly rules: AutomationRules["Service"]
  readonly automationId: string
  readonly triggers: ReadonlyArray<EventAutomationTrigger>
  readonly chat: QuietChat
  readonly atMs: number
  readonly nowMs: number
}) {
  const { sql } = input.writer
  const pendingKey = `chat.quiet:${input.chat.sessionId}`
  const event = input.rules.chatQuietEvent(input.chat)
  const matched =
    event === undefined
      ? []
      : input.triggers.filter((trigger) => input.rules.eventMatches(trigger, event))
  if (event === undefined || matched.length === 0) {
    yield* sql`
      DELETE FROM automation_event_queue
      WHERE task_id = ${input.automationId} AND source = 'event' AND event_key = ${pendingKey}
        AND ${freshRow(sql)}
    `
    return
  }
  const dueAt = input.atMs + QUIET_AFTER_MS
  const [existing] = yield* sql<{
    readonly next_attempt_at: string | null
    readonly snapshot_key: string | null
  }>`
    SELECT next_attempt_at,
      json_extract(context, '$.trigger_context_snapshot.event_key') AS snapshot_key
    FROM automation_event_queue
    WHERE task_id = ${input.automationId} AND source = 'event' AND event_key = ${pendingKey}
      AND ${freshRow(sql)}
    ORDER BY id LIMIT 1`
  if (
    existing !== undefined &&
    existing.snapshot_key === event.eventKey &&
    existing.next_attempt_at !== null &&
    Date.parse(existing.next_attempt_at) >= dueAt
  ) {
    return
  }
  const snapshot = {
    queued_at: iso(input.nowMs),
    event_type: event.eventType,
    event_key: event.eventKey,
    produced_by: event.producedBy,
    context: event.context
  }
  const runOnlyIf = runOnlyIfSentences(matched)
  yield* enqueue(input.writer, {
    automationId: input.automationId,
    source: "event",
    key: pendingKey,
    once: `${pendingKey}:${event.eventKey}`,
    dueAt,
    pending: "replace",
    context: {
      scheduled_for: null,
      automation_run_id: null,
      trigger_context: renderEvent(snapshot, input.nowMs),
      trigger_context_snapshot: eventCauseOf(snapshot),
      ...(runOnlyIf === undefined ? {} : { run_only_if: runOnlyIf })
    }
  })
})

const triggerChangeText = Effect.fn("SqliteAutomationStore.triggerChangeText")(function* (
  sql: SqlClient.SqlClient,
  trigger:
    | { readonly source: typeof AUTOMATION_OCCURRENCE.idle; readonly input_at: string }
    | {
        readonly source: typeof AUTOMATION_OCCURRENCE.count
        readonly session_id: string
        readonly through: AutomationCountThrough
        readonly every_n: number
      }
) {
  if (trigger.source === AUTOMATION_OCCURRENCE.idle) {
    return `## Why this run\nThe user has written nothing since ${trigger.input_at}. Anything they said before then is already known; nothing new has arrived since.`
  }
  const rows = yield* sql<{ readonly public_ref: string; readonly name: string | null }>`
      SELECT public_ref, name FROM sessions WHERE session_id = ${trigger.session_id}
    `
  const chat = rows[0]
  if (chat === undefined) {
    return `## Why this run\nA chat reached ${trigger.every_n} finished runs.`
  }
  const sequence = AutomationCountThroughSchema.match(trigger.through, {
    unrecorded: () => null,
    message: (through) => through.sequence
  })
  const through = sequence === null ? "" : `, through message ${sequence}`
  return [
    "## Why this run",
    `Chat ${JSON.stringify(chat.name ?? "Untitled chat")} (session_ref ${chat.public_ref}) reached ${trigger.every_n} finished runs since this Automation last counted${through}.`,
    `Read what changed with session_read(session_ref="${chat.public_ref}"${sequence === null ? "" : `, around_seq=${sequence}`}).`
  ].join("\n")
})

export const AutomationTriggersSchema = Schema.Array(AutomationTriggerSchema)

export const listenerTriggers = (row: {
  readonly task_id: string
  readonly triggers: string
}): Effect.Effect<readonly AutomationTrigger[] | undefined, never, never> =>
  decodeJson(AutomationTriggersSchema, row.triggers).pipe(
    Effect.catch((cause) =>
      Effect.logWarning("Skipping Automation with corrupt stored triggers", {
        automationId: row.task_id,
        cause
      }).pipe(Effect.as(undefined))
    )
  )

export const scheduleEffect = (
  rules: AutomationRules["Service"],
  triggers: Parameters<AutomationRules["Service"]["triggers"]>[0],
  operation: AutomationStoreError["operation"],
  automationId?: string
): Effect.Effect<PersonalAutomationTriggers, AutomationStoreError> =>
  Effect.try({
    try: () => rules.triggers(triggers),
    catch: (cause) =>
      new AutomationStoreError({
        operation,
        reason: "invalid",
        message:
          cause instanceof InvalidAutomationScheduleError
            ? cause.message
            : "The Automation schedule is invalid",
        ...(automationId === undefined ? {} : { automationId }),
        cause
      })
  })

export const writtenTriggers = (
  stored: StoredTriggers,
  sent: ReadonlyArray<AutomationTriggerInput>,
  operation: AutomationStoreError["operation"],
  automationId?: string
): Effect.Effect<StoredTriggers, AutomationStoreError> => {
  const merged = mergeTriggerInputs(stored, sent)
  if (merged.kind === TRIGGER_MERGE.ok) return Effect.succeed(merged)
  return Effect.fail(
    new AutomationStoreError({
      operation,
      reason: "invalid",
      message: MERGE_REFUSAL[merged.kind](merged.id),
      ...(automationId === undefined ? {} : { automationId })
    })
  )
}

const MERGE_REFUSAL: Readonly<
  Record<Exclude<TriggerMerge["kind"], typeof TRIGGER_MERGE.ok>, (id: string) => string>
> = {
  unknown_id: (id) => `This Automation has no trigger ${id}; send a new trigger without an id`,
  deleted_id: (id) =>
    `Trigger ${id} was deleted since these triggers were read; read the Automation again and send its current triggers`,
  duplicate_id: (id) => `Trigger ${id} is sent twice`,
  missing_app_event: () => EVENT_TRIGGER_REFUSAL.missingAppEvent
}

export const sameTriggers = (
  left: ReadonlyArray<AutomationTrigger>,
  right: ReadonlyArray<AutomationTrigger>
): boolean => JSON.stringify(left.map(withoutId)) === JSON.stringify(right.map(withoutId))

const withoutId = ({ id: _id, ...trigger }: AutomationTrigger) => trigger

export const refuseSystemRunOnlyIf = (
  triggers: ReadonlyArray<AutomationTrigger>,
  automationId: string
): Effect.Effect<void, AutomationStoreError> =>
  triggers.some(hasRunOnlyIf)
    ? Effect.fail(
        new AutomationStoreError({
          operation: "update",
          reason: "invalid",
          message: "This system Automation's triggers take no run_only_if sentence",
          automationId
        })
      )
    : Effect.void

export const dropMeasuredRows = (sql: SqlClient.SqlClient, automationId: string): Statement<Row> =>
  sql`DELETE FROM automation_event_queue
    WHERE task_id = ${automationId} AND ${freshRow(sql)}
      AND (source IN ('idle', 'count') OR (source = 'event' AND event_key LIKE 'chat.quiet:%'))`

export const rematchHeldEvents = Effect.fn("AutomationTriggerArming.rematchHeld")(
  function* (options: {
    readonly sql: SqlClient.SqlClient
    readonly rules: AutomationRules["Service"]
    readonly automationId: string
    readonly purpose: string
    readonly triggers: ReadonlyArray<AutomationTrigger>
  }) {
    const { sql, rules, automationId } = options
    const rows = yield* sql<{ readonly id: number; readonly context: string }>`
    SELECT id, context FROM automation_event_queue
    WHERE task_id = ${automationId} AND source = 'event' AND ${freshRow(sql)}`
    for (const row of rows) {
      const context = yield* decodeJson(QueueContextSchema, row.context).pipe(Effect.option)
      if (Option.isNone(context)) continue
      const event = eventFromSnapshot(context.value)
      if (event === undefined) continue
      const { matched, runOnlyIf } = matchEvent(rules, options.triggers, event)
      if (matched.length === 0) {
        yield* sql`DELETE FROM automation_event_queue WHERE id = ${row.id}`
        continue
      }
      const { run_only_if: _held, ...rest } = context.value
      yield* sql`UPDATE automation_event_queue
      SET context = ${yield* encodeJson(QueueContextSchema, runOnlyIf === undefined ? rest : { ...rest, run_only_if: runOnlyIf })}
      WHERE id = ${row.id}`
    }
  }
)

export const restartMeasuredTriggers = Effect.fn("AutomationTriggerArming.restartMeasured")(
  function* (sql: SqlClient.SqlClient, automationId: string) {
    yield* dropMeasuredRows(sql, automationId)
    yield* sql`DELETE FROM automation_idle_state WHERE task_id = ${automationId}`
    yield* sql`DELETE FROM automation_count_state WHERE task_id = ${automationId}`
  }
)

interface ListeningAutomation {
  readonly automationId: string
  readonly idle: number | null
  readonly count: number | null
  readonly chatQuiet: ReadonlyArray<EventAutomationTrigger>
}

export interface TriggerArming {
  readonly listeningAutomations: (
    operation: StoreOperation
  ) => Effect.Effect<readonly ListeningAutomation[], AutomationStoreError>
  readonly armTrigger: (
    automationId: string,
    dueMs: number,
    trigger:
      | {
          readonly source: "idle"
          readonly input_sequence: number
          readonly input_at: string
          readonly queued_at: string
        }
      | {
          readonly source: "count"
          readonly session_id: string
          readonly through: AutomationCountThrough
          readonly every_n: number
          readonly queued_at: string
        }
  ) => Effect.Effect<void, SqlError | SessionLifecycleEventError | JsonColumnError, UnitOfWork>
  readonly rearmAutomation: (
    task: ListeningAutomation,
    nowMs: number
  ) => Effect.Effect<void, SqlError | SessionLifecycleEventError | JsonColumnError, UnitOfWork>
}

export const makeTriggerArming = ({
  writer,
  sessionEvents
}: Pick<PersistenceDeps, "writer" | "sessionEvents">): TriggerArming => {
  const sql = writer.sql
  const listeningAutomations = Effect.fn("SqliteAutomationStore.listeningAutomations")(function* (
    operation: StoreOperation
  ) {
    const rows = yield* sql<{
      readonly task_id: string
      readonly triggers: string
    }>`
      SELECT task_id, triggers
      FROM scheduled_tasks
      WHERE enabled = 1 AND purpose IN ('user_automation', 'system')
    `.pipe(
      Effect.mapError((cause) =>
        storeError(operation, "storage", "Could not list listening Automations", undefined, cause)
      )
    )
    const tasks: Array<ListeningAutomation> = []
    for (const row of rows) {
      const triggers = yield* listenerTriggers(row)
      if (triggers === undefined) continue
      const idle = triggers.find((trigger) => trigger.type === TRIGGER_TYPE.idle)
      const count = triggers.find((trigger) => trigger.type === TRIGGER_TYPE.count)
      const chatQuiet = triggers.filter(
        (trigger): trigger is EventAutomationTrigger =>
          trigger.type === TRIGGER_TYPE.event &&
          trigger.event_type === AUTOMATION_EVENT_TYPE.chat_quiet
      )
      if (idle === undefined && count === undefined && chatQuiet.length === 0) continue
      tasks.push({
        automationId: row.task_id,
        idle: idle?.type === TRIGGER_TYPE.idle ? idle.idle_minutes : null,
        count: count?.type === TRIGGER_TYPE.count ? count.every_n : null,
        chatQuiet
      })
    }
    return tasks
  })

  const armTrigger = Effect.fn("SqliteAutomationStore.armTrigger")(function* (
    automationId: string,
    dueMs: number,
    trigger: Extract<AutomationTriggerContext, { readonly source: "idle" | "count" }>
  ) {
    yield* enqueue(
      { sql, sessionEvents },
      {
        automationId,
        source: trigger.source,
        key: automationId,
        dueAt: dueMs,
        pending: "replace",
        context: {
          scheduled_for: null,
          automation_run_id: null,
          trigger_context: yield* triggerChangeText(sql, trigger),
          trigger_context_snapshot: trigger
        }
      }
    )
  })

  const rearmAutomation = Effect.fn("SqliteAutomationStore.rearmAutomation")(function* (
    task: ListeningAutomation,
    nowMs: number
  ) {
    if (task.idle !== null) {
      const rows = yield* sql<{
        readonly latest_input_sequence: number
        readonly latest_input_at: string
      }>`
        SELECT latest_input_sequence, latest_input_at FROM automation_idle_state
        WHERE task_id = ${task.automationId} AND latest_input_sequence > consumed_input_sequence`
      const latest = rows[0]
      if (latest !== undefined) {
        yield* armTrigger(
          task.automationId,
          Date.parse(latest.latest_input_at) + task.idle * 60_000,
          {
            source: "idle",
            queued_at: iso(nowMs),
            input_sequence: latest.latest_input_sequence,
            input_at: latest.latest_input_at
          }
        )
      }
    }
    if (task.count !== null) {
      const crossed = yield* sql<{
        readonly session_id: string
        readonly through_sequence: number | null
      }>`
        SELECT session_id, through_sequence FROM automation_count_state
        WHERE task_id = ${task.automationId} AND count >= ${task.count}
        LIMIT 1
      `
      const [first] = crossed
      if (first !== undefined) {
        yield* armTrigger(task.automationId, nowMs, {
          source: "count",
          queued_at: iso(nowMs),
          session_id: first.session_id,
          through:
            first.through_sequence === null
              ? { kind: "unrecorded" }
              : { kind: "message", sequence: first.through_sequence },
          every_n: task.count
        })
        yield* sql`
          DELETE FROM automation_count_state
          WHERE task_id = ${task.automationId} AND count >= ${task.count}
        `
      }
    }
  })

  return { listeningAutomations, armTrigger, rearmAutomation }
}
