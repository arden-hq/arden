import { Cause, Effect, Layer, Option, Stream } from "effect"
import {
  CommunicationStore,
  CommunicationStoreError,
  type CommunicationDelivery
} from "../persistence/continuity/store.js"
import { STORE_REASON } from "../persistence/errors.js"
import { PostStore, type PostDelivery, type PostStoreError } from "../persistence/posts/store.js"
import { LIFECYCLE_DELIVERY, SessionLifecycleEvents } from "../persistence/sessions/events.js"
import { INTERNAL_LIFECYCLE_EVENT } from "../persistence/sessions/internal-events.js"
import { DELIVERY_OUTBOX, DeliveryScheduler } from "../runtime/delivery-scheduler.js"
import { serializeOperationalCause } from "../runtime/operational-events.js"
import { OUTBOX_FAILURE, type Outbox, type OutboxFailureKind } from "../runtime/outbox.js"

const classifyCommunicationFailure = (cause: Cause.Cause<unknown>): OutboxFailureKind => {
  const error = Cause.squash(cause)
  if (
    error instanceof CommunicationStoreError &&
    (error.reason === STORE_REASON.invalid ||
      error.reason === STORE_REASON.not_found ||
      error.reason === STORE_REASON.conflict)
  ) {
    return OUTBOX_FAILURE.permanent
  }
  return OUTBOX_FAILURE.transient
}

const communicationOutbox = (
  communication: CommunicationStore["Service"]
): Outbox<CommunicationDelivery, CommunicationStoreError, never> => ({
  name: "communication",
  pending: communication.pendingDeliveries(),
  nextAttemptAt: communication.nextDeliveryAttemptAt(),
  deliver: communication.deliverEnvelope,
  attemptOf: (delivery) => delivery.attempt,
  classifyFailure: classifyCommunicationFailure,
  defer: (delivery, cause) =>
    communication
      .deferDelivery(delivery, serializeOperationalCause(cause) ?? "Unknown delivery failure")
      .pipe(
        Effect.catchCause((deferCause) =>
          Effect.logWarning("Could not schedule Communication delivery retry", {
            deliveryId: delivery.deliveryId,
            cause: deferCause
          })
        )
      ),
  deadLetter: (delivery, cause) =>
    communication
      .deadLetterDelivery(delivery, serializeOperationalCause(cause) ?? "Unknown delivery failure")
      .pipe(
        Effect.catchCause((deadLetterCause) =>
          Effect.logWarning("Could not dead-letter Communication delivery", {
            deliveryId: delivery.deliveryId,
            cause: deadLetterCause
          })
        )
      )
})

const postOutbox = (posts: PostStore["Service"]): Outbox<PostDelivery, PostStoreError, never> => ({
  name: "posts",
  pending: posts.pendingDeliveries(),
  nextAttemptAt: posts.nextDeliveryAttemptAt(),
  deliver: posts.deliver,
  attemptOf: (delivery) => delivery.attempt,
  defer: (delivery, cause) =>
    posts.defer(delivery, serializeOperationalCause(cause) ?? "Unknown delivery failure").pipe(
      Effect.catchCause((deferCause) =>
        Effect.logWarning("Could not schedule post delivery retry", {
          deliveryId: delivery.deliveryId,
          cause: deferCause
        })
      )
    )
})

export const CommunicationDeliveryRuntime: Layer.Layer<
  never,
  never,
  CommunicationStore | PostStore
> = Layer.effectDiscard(
  Effect.gen(function* () {
    const communication = yield* CommunicationStore
    const posts = yield* PostStore
    const scheduler = yield* DeliveryScheduler
    yield* scheduler.register(DELIVERY_OUTBOX.communication, communicationOutbox(communication))
    yield* scheduler.register(DELIVERY_OUTBOX.posts, postOutbox(posts))
    const events = yield* Effect.serviceOption(SessionLifecycleEvents)
    if (Option.isSome(events)) {
      const opened = yield* events.value
        .open()
        .pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : Effect.logWarning(
                  "Could not subscribe CommunicationDeliveryRuntime to lifecycle events",
                  { cause }
                ).pipe(Effect.as(undefined))
          )
        )
      if (opened !== undefined) {
        yield* opened.stream.pipe(
          Stream.filter(
            (delivery) =>
              delivery.kind === LIFECYCLE_DELIVERY.reset ||
              delivery.event.type === INTERNAL_LIFECYCLE_EVENT.runSettled
          ),
          Stream.runForEach(() => scheduler.notify(DELIVERY_OUTBOX.posts)),
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.void
              : Effect.logWarning("CommunicationDeliveryRuntime lifecycle subscription ended", {
                  cause
                })
          ),
          Effect.forkScoped
        )
      }
    }
  })
)
