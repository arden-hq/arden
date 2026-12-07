import { SERVER_EVENT_TYPE, type AutomationEvent } from "@arden-hq/protocol"
import { SESSION_ACTIVITY } from "@arden-hq/protocol/sessions"
import type { Event as SseEvent } from "effect/unstable/encoding/Sse"
import type { SessionActivityUpdate } from "../../persistence/events/store.js"
import {
  LIFECYCLE_DELIVERY,
  SESSION_LIFECYCLE_STREAM_ID,
  type SessionLifecycleDelivery
} from "../../persistence/sessions/events.js"
import { isInternalLifecycleEvent } from "../../persistence/sessions/internal-events.js"
import { sessionActivity } from "../../sessions/session-states.js"

type AppDelivery =
  | Extract<SessionLifecycleDelivery, { kind: "reset" }>
  | (Extract<SessionLifecycleDelivery, { kind: "record" }> & { readonly event: AutomationEvent })

export const forApp = (delivery: SessionLifecycleDelivery): delivery is AppDelivery =>
  delivery.kind === LIFECYCLE_DELIVERY.reset || !isInternalLifecycleEvent(delivery.event)

export const lifecycleSse = (delivery: AppDelivery): SseEvent => {
  if (delivery.kind === LIFECYCLE_DELIVERY.reset) {
    return {
      _tag: "Event",
      id: String(delivery.cursor),
      event: "stream_reset",
      data: JSON.stringify({
        type: "stream_reset",
        session_id: SESSION_LIFECYCLE_STREAM_ID,
        seq: delivery.cursor,
        reason: delivery.reason
      })
    }
  }
  return {
    _tag: "Event",
    id: String(delivery.sequence),
    event: delivery.event.type,
    data: JSON.stringify({
      ...delivery.event,
      seq: delivery.sequence,
      timestamp: delivery.createdAtMs,
      replay: delivery.replayed
    })
  }
}

export const sessionRunActivitySse = (update: SessionActivityUpdate): SseEvent => ({
  _tag: "Event",
  id: undefined,
  event: SERVER_EVENT_TYPE.sessionRunActivity,
  data: JSON.stringify({
    type: SERVER_EVENT_TYPE.sessionRunActivity,
    session_id: update.sessionId,
    activity:
      update.kind === "running"
        ? sessionActivity(update.activity)
        : { kind: SESSION_ACTIVITY.idle, run_id: update.runId, sequence: update.sequence }
  })
})
