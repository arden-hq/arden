import { Cause, Effect, Layer } from "effect"
import {
  CommunicationStore,
  CommunicationStoreError,
  type CommunicationDelivery
} from "../persistence/continuity/store.js"
import { STORE_REASON } from "../persistence/errors.js"
import { PostStore, type PostDelivery, type PostStoreError } from "../persistence/posts/store.js"
import { serializeOperationalCause } from "../runtime/operational-events.js"
import {
  OUTBOX_FAILURE,
  pollEverySecond,
  runOutbox,
  type Outbox,
  type OutboxFailureKind
} from "../runtime/outbox.js"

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
  deliver: posts.deliver,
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
    yield* Effect.forkScoped(runOutbox(communicationOutbox(communication), pollEverySecond))
    yield* Effect.forkScoped(runOutbox(postOutbox(posts), pollEverySecond))
  })
)
