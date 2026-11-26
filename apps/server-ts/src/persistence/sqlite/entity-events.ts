import type { CommunicationDoor } from "@arden-hq/protocol/chat"
import { RECORD_TOLD_STATUS } from "@arden-hq/protocol"
import { AUTOMATION_CONTEXT_MODE, type AutomationContextMode } from "@arden-hq/protocol/automations"
import { PLACE_KIND } from "../runs/ending.js"
import { DateTime, Effect } from "effect"
import type { SqlClient } from "effect/unstable/sql"
import { serializeOperationalCause } from "../../runtime/operational-events.js"
import type { SessionLifecycleEvents } from "../sessions/events.js"
import { ENTITY_KIND, announceNotice, type EntityKind } from "./notices.js"
import { entityWeight, tellChat } from "./owner-update.js"
import { entityPlaces, type ChatPlace, type Place } from "./run-destination.js"
import { sha256Hex } from "@arden-hq/std/hash"

export type EntityEventName =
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

const placeKind = (
  first: Place | undefined,
  ownSession: string | null
): typeof PLACE_KIND.own | typeof PLACE_KIND.chat | typeof PLACE_KIND.gone => {
  if (first === undefined || first.kind === PLACE_KIND.gone) return PLACE_KIND.gone
  return first.sessionId === ownSession ? PLACE_KIND.own : PLACE_KIND.chat
}

export interface EntityFact {
  readonly entity: typeof ENTITY_KIND.automation
  readonly event: typeof RECORD_TOLD_STATUS.failed | typeof RECORD_TOLD_STATUS.paused
}

const recordEntityEvent = Effect.fn("EntityEvents.record")(function* (
  sql: SqlClient.SqlClient,
  sessionEvents: SessionLifecycleEvents["Service"],
  event: EntityEvent,
  draw: (place: ChatPlace, occurrenceKey: string) => Effect.Effect<void, unknown>
) {
  const [first] = event.places
  const kind = placeKind(first, event.ownSession)
  const stored = yield* sql`INSERT INTO entity_events (key, entity, entity_id, event, run_id, text,
      place, place_kind, occurred_at, shown, delivery_error)
    VALUES (${event.key}, ${event.entity}, ${event.entityId}, ${event.event}, NULL,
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
  const fact: EntityFact = { entity: "automation", event: options.event }
  const shown = true
  const weight = entityWeight(fact, shown)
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
      shown
    },
    (place, occurrenceKey) =>
      tellChat({
        sql,
        weight,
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
