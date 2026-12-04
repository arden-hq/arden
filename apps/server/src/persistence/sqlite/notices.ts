import type { SqlClient, Statement } from "effect/unstable/sql"
import { AUTOMATION_CONTEXT_MODE, type AutomationContextMode } from "@arden-hq/protocol/automations"
import { DateTime, Effect } from "effect"
import { RECORD_TOLD_STATUS, type RecordToldStatus, type SessionType } from "@arden-hq/protocol"
import { SESSION_TYPE } from "@arden-hq/protocol/effect/common"
import { sha256Hex } from "@arden-hq/std/hash"
import { type CommunicationDoor, UPDATE_WEIGHT } from "@arden-hq/protocol/chat"

import type { SessionLifecycleEvents } from "../sessions/events.js"
import {
  ATTENTION_VERDICT,
  EXECUTION_OUTCOME,
  type ExecutionOutcomeKind
} from "../runs/outcome-verdict.js"
import { ENDING_PURPOSE, type EndingPurpose, PLACE_KIND, type PlaceKind } from "../runs/ending.js"
import { deliverAttention } from "./owner-update.js"
import { failureNeedsOwner } from "./run-authority.js"
import { isUserAutomationPurpose } from "../job-classification.js"
import { linkedAutomation, linkedChat, linkedTask } from "./events.js"
import { serializeOperationalCause } from "../../runtime/operational-events.js"
import { type ChatPlace, entityPlaces, type Place } from "./run-context.js"

type EntityKind = "task" | "automation"

export interface Notice {
  readonly key: string
  readonly record: "ending" | "entity"
  readonly status: RecordToldStatus
  readonly shown: boolean
  readonly title: string
  readonly text: string
  readonly chatSessionId: string | null
  readonly spaceId: string | null
  readonly automationId: string | null
  readonly itemId: string | null
  readonly unread: boolean
  readonly occurredAt: string
  readonly purpose: EndingPurpose | null
}

interface EndingFacts {
  readonly purpose: EndingPurpose
  readonly status: ExecutionOutcomeKind
  readonly placeKind: PlaceKind
  readonly drawn: boolean
  readonly primaryChat: boolean
  readonly listed: boolean
}

const endingShown = (facts: EndingFacts): boolean => {
  if (facts.placeKind === PLACE_KIND.parent) return false
  switch (facts.status) {
    case EXECUTION_OUTCOME.cancelled:
    case EXECUTION_OUTCOME.silent:
    case EXECUTION_OUTCOME.waiting:
      return false
    case EXECUTION_OUTCOME.failed:
      return facts.drawn || facts.listed
    case EXECUTION_OUTCOME.blocked:
      return facts.drawn
    case EXECUTION_OUTCOME.finished:
      return (
        facts.drawn ||
        (facts.placeKind === PLACE_KIND.own &&
          ((facts.purpose === ENDING_PURPOSE.chat && facts.primaryChat) ||
            isUserAutomationPurpose(facts.purpose)))
      )
  }
}

interface EndingRow {
  readonly run_id: string
  readonly purpose: EndingPurpose
  readonly status: ExecutionOutcomeKind
  readonly text: string
  readonly place: string | null
  readonly place_kind: PlaceKind
  readonly occurred_at: string
  readonly shown: number
  readonly own_session: string
  readonly own_name: string | null
  readonly own_type: SessionType | null
  readonly own_parent: string | null
  readonly own_space_id: string | null
  readonly own_unread: number
  readonly place_space_id: string | null
  readonly place_unread: number | null
  readonly automation_id: string | null
  readonly automation_name: string | null
  readonly item_id: string | null
  readonly task_name: string | null
  readonly listed: number
}

const endingRows = (sql: SqlClient.SqlClient, filter: Statement.Fragment) =>
  sql<EndingRow>`SELECT ending.run_id, ending.purpose, ending.status, ending.text, ending.place,
      ending.place_kind, ending.occurred_at, ending.shown,
      chat.session_id AS own_session, own.name AS own_name, own.session_type AS own_type,
      own.parent_session_id AS own_parent, own.space_id AS own_space_id, own.has_unread AS own_unread,
      placed.space_id AS place_space_id, placed.has_unread AS place_unread,
      json_extract(chat.metadata_json, '$.run_context.origin.automation_id') AS automation_id,
      (SELECT name FROM scheduled_tasks WHERE task_id =
        json_extract(chat.metadata_json, '$.run_context.origin.automation_id')) AS automation_name,
      COALESCE(json_extract(chat.metadata_json, '$.run_context.task.item_id'),
        json_extract(chat.metadata_json, '$.run_context.origin.item_id')) AS item_id,
      (SELECT text FROM space_tasks WHERE item_id =
        COALESCE(json_extract(chat.metadata_json, '$.run_context.task.item_id'),
          json_extract(chat.metadata_json, '$.run_context.origin.item_id'))) AS task_name,
      ${failureNeedsOwner(sql)} AS listed
    FROM run_endings AS ending
    JOIN chat_runs AS chat ON chat.run_id = ending.run_id
    JOIN sessions AS own ON own.session_id = chat.session_id
    LEFT JOIN sessions AS placed ON placed.session_id = ending.place
    WHERE ending.decided = 1 AND ${filter}`

const noticeOfEnding = (row: EndingRow): Notice => {
  const shown = endingShown({
    purpose: row.purpose,
    status: row.status,
    placeKind: row.place_kind,
    drawn: row.shown === 1,
    primaryChat: row.own_type === SESSION_TYPE.chat && row.own_parent === null,
    listed: row.listed === 1
  })
  const placed = row.place_kind === PLACE_KIND.chat && row.place !== null
  return {
    key: `ending:${row.run_id}`,
    record: "ending",
    status: row.status,
    shown,
    title: row.automation_name ?? row.task_name ?? row.own_name ?? "",
    text: row.text,
    chatSessionId: placed && !isUserAutomationPurpose(row.purpose) ? row.place : row.own_session,
    spaceId:
      placed && !isUserAutomationPurpose(row.purpose) ? row.place_space_id : row.own_space_id,
    automationId: row.automation_id,
    itemId: row.item_id,
    unread: (placed ? row.place_unread : row.own_unread) === 1,
    occurredAt: row.occurred_at,
    purpose: row.purpose
  }
}

interface EntityRow {
  readonly key: string
  readonly entity: EntityKind
  readonly entity_id: string
  readonly event: EntityEventName
  readonly text: string
  readonly place: string | null
  readonly occurred_at: string
  readonly shown: number
  readonly place_unread: number | null
  readonly place_space_id: string | null
  readonly automation_name: string | null
  readonly task_name: string | null
  readonly place_space_name: string | null
}

const entityRows = (sql: SqlClient.SqlClient, filter: Statement.Fragment) =>
  sql<EntityRow>`SELECT event.key, event.entity, event.entity_id, event.event, event.text,
      event.place, event.occurred_at, event.shown, placed.has_unread AS place_unread,
      placed.space_id AS place_space_id,
      (SELECT name FROM scheduled_tasks WHERE task_id = event.entity_id) AS automation_name,
      (SELECT text FROM space_tasks WHERE item_id = event.entity_id) AS task_name,
      (SELECT name FROM spaces WHERE space_id = placed.space_id) AS place_space_name
    FROM entity_events AS event
    LEFT JOIN sessions AS placed ON placed.session_id = event.place
    WHERE ${filter}`

const entityTitle = (row: EntityRow): string => {
  if (row.event === RECORD_TOLD_STATUS.posted) return row.place_space_name ?? ""
  return (row.entity === "task" ? row.task_name : row.automation_name) ?? ""
}

const noticeOfEntity = (row: EntityRow): Notice => ({
  key: row.key,
  record: "entity",
  status: row.event,
  shown: row.shown === 1,
  title: entityTitle(row),
  text: row.text,
  chatSessionId: row.place,
  spaceId: row.place_space_id,
  automationId: row.entity === "automation" ? row.entity_id : null,
  itemId: row.entity === "task" ? row.entity_id : null,
  unread: row.place_unread === null || row.place_unread === 1,
  occurredAt: row.occurred_at,
  purpose: null
})

const readNotice = Effect.fn("Notices.read")(function* (sql: SqlClient.SqlClient, key: string) {
  if (key.startsWith("ending:")) {
    const rows = yield* endingRows(sql, sql`ending.run_id = ${key.slice("ending:".length)}`)
    return rows[0] === undefined ? undefined : noticeOfEnding(rows[0])
  }
  const rows = yield* entityRows(sql, sql`event.key = ${key}`)
  return rows[0] === undefined ? undefined : noticeOfEntity(rows[0])
})

export const recentNotices = Effect.fn("Notices.recent")(function* (
  sql: SqlClient.SqlClient,
  query: { readonly since: string; readonly limit: number }
) {
  const endings = yield* endingRows(sql, sql`ending.occurred_at >= ${query.since}`)
  const entities = yield* entityRows(sql, sql`event.occurred_at >= ${query.since}`)
  return [...endings.map(noticeOfEnding), ...entities.map(noticeOfEntity)]
    .filter((notice) => notice.shown)
    .sort((left, right) => right.occurredAt.localeCompare(left.occurredAt))
    .slice(0, query.limit)
})

export const announceNotice = Effect.fn("Notices.announce")(function* (
  sql: SqlClient.SqlClient,
  sessionEvents: SessionLifecycleEvents["Service"],
  key: string
) {
  const notice = yield* readNotice(sql, key)
  if (notice === undefined || !notice.shown) return
  yield* sessionEvents.appendEventInTransaction({
    type: "record_told",
    key: notice.key,
    record: notice.record,
    status: notice.status,
    shown: notice.shown,
    unread: true,
    title: notice.title,
    text: notice.text,
    chat: linkedChat(notice.chatSessionId),
    automation: linkedAutomation(notice.automationId),
    task: linkedTask(notice.itemId)
  })
})

type EntityEventName =
  | typeof RECORD_TOLD_STATUS.done
  | typeof RECORD_TOLD_STATUS.paused
  | typeof RECORD_TOLD_STATUS.failed
  | typeof RECORD_TOLD_STATUS.posted

interface EntityEvent {
  readonly key: string
  readonly entity: EntityKind
  readonly entityId: string
  readonly event: EntityEventName
  readonly text: string
  readonly places: ReadonlyArray<Place>
  readonly occurredAt: string
  readonly ownSession: string | null
  readonly shown: boolean
}

const placeKind = (first: Place | undefined, ownSession: string | null) => {
  if (first === undefined || first.kind === PLACE_KIND.gone) return PLACE_KIND.gone
  return first.sessionId === ownSession ? PLACE_KIND.own : PLACE_KIND.chat
}

const recordEntityEvent = Effect.fn("EntityEvents.record")(function* (
  sql: SqlClient.SqlClient,
  sessionEvents: SessionLifecycleEvents["Service"],
  event: EntityEvent,
  draw: (place: ChatPlace, occurrenceKey: string) => Effect.Effect<void, unknown>
) {
  const [first] = event.places
  const kind = placeKind(first, event.ownSession)
  const stored = yield* sql`INSERT INTO entity_events (key, entity, entity_id, event, text,
      place, place_kind, occurred_at, shown, delivery_error)
    VALUES (${event.key}, ${event.entity}, ${event.entityId}, ${event.event},
      ${event.text}, ${first?.sessionId ?? null}, ${kind},
      ${event.occurredAt}, ${event.shown ? 1 : 0}, NULL)
    ON CONFLICT(key) DO NOTHING RETURNING key`
  if (stored.length === 0) return
  yield* announceNotice(sql, sessionEvents, event.key)
  if (kind === PLACE_KIND.own || kind === PLACE_KIND.gone) return
  yield* Effect.forEach(event.places, (place) =>
    place.kind === PLACE_KIND.chat
      ? draw(place, `entity:${event.key}:${place.sessionId}`)
      : Effect.void
  ).pipe(
    Effect.catch(
      (cause) =>
        sql`UPDATE entity_events SET delivery_error = ${serializeOperationalCause(cause)} WHERE key = ${event.key}`
    ),
    Effect.asVoid
  )
})

interface PausePayload {
  readonly kind: "automation_paused"
  readonly attemptId: number
  readonly resumedAt: string | null
}

export const recordAutomationEvent = Effect.fn("EntityEvents.automation")(function* (
  sql: SqlClient.SqlClient,
  options: {
    readonly sessionEvents: SessionLifecycleEvents["Service"]
    readonly automationId: string
    readonly attemptId: number
    readonly event: typeof RECORD_TOLD_STATUS.failed | typeof RECORD_TOLD_STATUS.paused
    readonly text: string
  }
) {
  const automation = (yield* sql<{
    readonly name: string
    readonly automation_ref: string
    readonly context_mode: AutomationContextMode
  }>`SELECT name, automation_ref, context_mode FROM scheduled_tasks
    WHERE task_id = ${options.automationId}`)[0]
  if (automation === undefined) return
  const ended = (yield* sql<{ readonly ended_at: string | null }>`
    SELECT ended_at FROM automation_runs WHERE id = ${options.attemptId}`)[0]
  const at = ended?.ended_at ?? DateTime.formatIso(yield* DateTime.now)
  if (options.event === RECORD_TOLD_STATUS.paused) {
    const payload: PausePayload = {
      kind: "automation_paused",
      attemptId: options.attemptId,
      resumedAt: null
    }
    yield* sql`INSERT INTO automation_deliveries (
        delivery_id, task_id, delivered_at, subject, body, payload, status, created_at, destinations
      ) VALUES (
        ${sha256Hex(`automation-paused:${options.attemptId}`)}, ${options.automationId}, ${at},
        'paused', ${options.text}, ${JSON.stringify(payload)}, 'delivered', ${at}, '[]'
      ) ON CONFLICT(delivery_id) DO NOTHING`
  }
  const places = yield* entityPlaces(sql, {
    kind: "automation",
    automationId: options.automationId,
    ownChats:
      options.event === RECORD_TOLD_STATUS.paused &&
      automation.context_mode === AUTOMATION_CONTEXT_MODE.fresh
  })
  const door = {
    kind: "automation",
    label: automation.name.trim().slice(0, 160),
    automation_ref: automation.automation_ref,
    href: `arden:automation/${encodeURIComponent(automation.automation_ref)}`
  } satisfies CommunicationDoor
  yield* recordEntityEvent(
    sql,
    options.sessionEvents,
    {
      key: `automation-${options.event}:${options.attemptId}`,
      entity: "automation",
      entityId: options.automationId,
      event: options.event,
      text: options.text,
      places,
      occurredAt: at,
      ownSession: null,
      shown: true
    },
    (place, occurrenceKey) =>
      deliverAttention({
        sql,
        verdict: { kind: ATTENTION_VERDICT.interrupt, urgency: UPDATE_WEIGHT.owed },
        occurrenceKey,
        source: { kind: "entity", key: `automation-${options.event}:${options.attemptId}` },
        sourceRunId: `automation-run:${options.attemptId}`,
        sourceSessionRef: place.row.public_ref,
        destination: place.row,
        line: options.text,
        door,
        event: options.event,
        occurredAt: at
      })
  )
})

export const recordAutomationPosted = Effect.fn("EntityEvents.automationPosted")(function* (
  sql: SqlClient.SqlClient,
  options: {
    readonly sessionEvents: SessionLifecycleEvents["Service"]
    readonly automationId: string
    readonly key: string
    readonly sessionId: string
    readonly text: string
    readonly occurredAt: string
  }
) {
  yield* recordEntityEvent(
    sql,
    options.sessionEvents,
    {
      key: options.key,
      entity: "automation",
      entityId: options.automationId,
      event: "posted",
      text: options.text,
      places: [{ sessionId: options.sessionId, kind: "own", row: undefined }],
      occurredAt: options.occurredAt,
      ownSession: options.sessionId,
      shown: true
    },
    () => Effect.void
  )
})
