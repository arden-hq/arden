import { isAutomationEventType } from "@arden-hq/protocol/automations"
import { Effect } from "effect"
import { iso } from "../../runtime/clock.js"
import { renderEvent } from "../automations/event-text.js"
import { skippedEventOf } from "../automations/event-words.js"
import {
  AutomationEventHandlers,
  type AutomationEventHandler,
  type HandlerScreenEvent
} from "../automations/event-handlers.js"
import { AutomationStoreError } from "../automations/store.js"
import { eventKeyOf } from "./automation-event-batch.js"
import { decodeQueueContext, eventBatchOf, storeError } from "./automation-rows.js"
import type { PersistenceDeps } from "./deps.js"

const handlerFailure = (message: string) => (cause: unknown) =>
  cause instanceof AutomationStoreError
    ? cause
    : storeError("event_handler", "storage", message, undefined, cause)

export const makeAutomationEventHandlers = ({
  writer
}: Pick<PersistenceDeps, "writer">): AutomationEventHandlers["Service"] => {
  const sql = writer.sql
  const get: AutomationEventHandlers["Service"]["get"] = (automationId) =>
    writer.reader<AutomationEventHandler>`SELECT code, revision FROM automation_event_handlers
      WHERE task_id = ${automationId}`.pipe(
      Effect.map((rows) => rows[0]),
      Effect.mapError(handlerFailure("Could not read the Automation's event handler"))
    )
  return AutomationEventHandlers.of({
    get,
    set: (input) =>
      writer
        .transact(
          Effect.gen(function* () {
            if (input.code === null) {
              yield* sql`DELETE FROM automation_event_handlers WHERE task_id = ${input.automationId}`
              return undefined
            }
            const [row] = yield* sql<AutomationEventHandler>`
              INSERT INTO automation_event_handlers (task_id, code, revision, updated_at)
              VALUES (${input.automationId}, ${input.code}, 1, ${iso(input.now)})
              ON CONFLICT(task_id) DO UPDATE SET code = excluded.code,
                revision = automation_event_handlers.revision + 1, updated_at = excluded.updated_at
              RETURNING code, revision`
            return row
          })
        )
        .pipe(Effect.mapError(handlerFailure("Could not save the Automation's event handler"))),
    screenInput: (lease) =>
      Effect.gen(function* () {
        const [row] = yield* writer.reader<{
          readonly task_id: string
          readonly context: string
          readonly code: string
          readonly revision: number
        }>`SELECT queue.task_id, queue.context, handler.code, handler.revision
          FROM automation_event_queue AS queue
          JOIN automation_event_handlers AS handler ON handler.task_id = queue.task_id
          WHERE queue.id = ${Number(lease.id)}`
        if (row === undefined) return undefined
        const batch = eventBatchOf(yield* decodeQueueContext(row, "event_handler"))
        if (batch === undefined) return undefined
        const events = batch.events.flatMap((event): ReadonlyArray<HandlerScreenEvent> =>
          isAutomationEventType(event.event_type)
            ? [
                {
                  key: eventKeyOf(event),
                  eventType: event.event_type,
                  payload: { ...event.context, event_key: event.event_key },
                  prompt: renderEvent(event, lease.now),
                  event: skippedEventOf(event.event_type, event.context)
                }
              ]
            : []
        )
        return {
          handler: { code: row.code, revision: row.revision },
          sessionId: lease.sessionId,
          events,
          passThrough: batch.events.flatMap((event) =>
            isAutomationEventType(event.event_type) ? [] : [eventKeyOf(event)]
          )
        }
      }).pipe(Effect.mapError(handlerFailure("Could not read the event wake for its handler")))
  })
}
