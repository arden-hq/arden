import { SERVER_EVENT_TYPE } from "@arden-hq/protocol"
import { INTERACTION_KIND, INTERACTION_SOURCE } from "@arden-hq/std/message-vocabulary"
import { Cause, Effect, Exit, Layer, Option, Stream } from "effect"
import type { ChatSendInput } from "../chat/message-input.js"
import { isPermanentChatDeliveryFailure } from "../chat/message-errors.js"
import { ChatMessage } from "../chat/message.js"
import { RUN_DELIVERY_KIND, type RunDelivery } from "../persistence/deliveries/model.js"
import { LIFECYCLE_DELIVERY, SessionLifecycleEvents } from "../persistence/sessions/events.js"
import { INTERNAL_LIFECYCLE_EVENT } from "../persistence/sessions/internal-events.js"
import type { StoredInteractionSender } from "../persistence/transcript/interaction.js"
import { ToolExecutionStore } from "../persistence/tools/store.js"
import { WorkStore, type WorkStoreError } from "../persistence/work/store.js"
import { DELIVERY_OUTBOX, DeliveryScheduler } from "../runtime/delivery-scheduler.js"
import { serializeOperationalCause } from "../runtime/operational-events.js"
import type { Outbox } from "../runtime/outbox.js"

const arrivalBatches = (
  deliveries: ReadonlyArray<RunDelivery>
): ReadonlyArray<ReadonlyArray<RunDelivery>> => {
  const sessions = new Map<string, Array<RunDelivery>>()
  for (const delivery of deliveries) {
    const batch = sessions.get(delivery.payload.sessionId)
    if (batch === undefined) sessions.set(delivery.payload.sessionId, [delivery])
    else batch.push(delivery)
  }
  return [...sessions.values()]
}

const arrivalSender = (delivery: RunDelivery): StoredInteractionSender | undefined => {
  if (delivery.interaction !== undefined) {
    const { content, ...sender } = delivery.interaction
    return content === delivery.body || sender.preview !== undefined
      ? sender
      : { ...sender, preview: delivery.body }
  }
  const { payload } = delivery
  const personsAnswer =
    payload.kind === RUN_DELIVERY_KIND.answer &&
    payload.timeout !== true &&
    payload.questionId !== null
  if (personsAnswer || delivery.forwardedFrom !== undefined) return undefined
  return {
    kind: INTERACTION_KIND.event,
    from: { source: INTERACTION_SOURCE.harness, id: payload.kind }
  }
}

export const toSendInput = (delivery: RunDelivery): ChatSendInput => {
  const sender = arrivalSender(delivery)
  return {
    sessionId: delivery.payload.sessionId,
    clientId: `arrival:${delivery.deliveryId}`,
    deliveryId: delivery.deliveryId,
    message: delivery.interaction?.content ?? delivery.body,
    ...(sender === undefined ? {} : { sender }),
    ...(delivery.forwardedFrom === undefined ? {} : { forwardedFrom: delivery.forwardedFrom }),
    ...(delivery.payload.kind === RUN_DELIVERY_KIND.answer &&
    delivery.payload.timeout !== true &&
    delivery.payload.questionId !== null
      ? { questionAnswer: { questionId: delivery.payload.questionId } }
      : {}),
    ...(delivery.payload.kind === RUN_DELIVERY_KIND.connection
      ? { connection: delivery.payload.connection }
      : {}),
    ...(delivery.payload.kind === RUN_DELIVERY_KIND.update
      ? { update: delivery.payload.update }
      : {}),
    ...(delivery.payload.kind === RUN_DELIVERY_KIND.update && delivery.payload.replyTo !== undefined
      ? { replyTo: delivery.payload.replyTo }
      : {}),
    ...(delivery.images === undefined || delivery.images.length === 0
      ? {}
      : { images: delivery.images })
  }
}

const settleDeliveryFailure = (
  work: WorkStore["Service"],
  delivery: RunDelivery,
  cause: Cause.Cause<unknown>
) => {
  const error = serializeOperationalCause(cause) ?? "Unknown delivery failure"
  if (isPermanentChatDeliveryFailure(Cause.squash(cause))) {
    return work.deadLetterDelivery(delivery.deliveryId, error).pipe(
      Effect.catchCause((deadLetterCause) =>
        Effect.logWarning("Could not dead-letter permanent Run arrival failure", {
          deliveryId: delivery.deliveryId,
          error,
          cause: deadLetterCause
        })
      )
    )
  }
  return work.deferDelivery(delivery.deliveryId, error).pipe(
    Effect.catchCause((deferCause) =>
      Effect.logWarning("Could not schedule Run arrival retry", {
        deliveryId: delivery.deliveryId,
        error,
        cause: deferCause
      })
    ),
    Effect.andThen(
      Effect.logWarning("Run arrival remains pending", {
        deliveryId: delivery.deliveryId,
        error
      })
    )
  )
}

export const workArrivals = (
  work: WorkStore["Service"],
  chat: ChatMessage["Service"]
): Outbox<ReadonlyArray<RunDelivery>, WorkStoreError, never> => ({
  name: "work_arrivals",
  pending: work.pendingDeliveries().pipe(Effect.map(arrivalBatches)),
  deliver: (group) =>
    chat.sendTogether(group.map(toSendInput)).pipe(
      Effect.flatMap((exits) =>
        Effect.forEach(group, (delivery, index) => {
          const exit = exits[index]
          if (exit === undefined || Exit.isFailure(exit))
            return settleDeliveryFailure(
              work,
              delivery,
              exit?.cause ?? Cause.die("No receipt")
            ).pipe(Effect.as(false))
          return Effect.succeed(exit.value.runId !== null)
        })
      ),
      Effect.map((delivered) => delivered.some(Boolean))
    ),
  defer: (group, cause) =>
    Effect.forEach(group, (delivery) => settleDeliveryFailure(work, delivery, cause), {
      discard: true
    }),
  nextAttemptAt: work.nextDeliveryAttemptAt
})

const earliestTime = (left: number | undefined, right: number | undefined): number | undefined => {
  if (left === undefined) return right
  if (right === undefined) return left
  return Math.min(left, right)
}

const cancelRevokedRuns = Effect.fn("WorkArrivals.cancelRevoked")(function* (
  work: WorkStore["Service"],
  chat: ChatMessage["Service"],
  toolStore: ToolExecutionStore["Service"] | undefined
) {
  const nextTimerAt = yield* work
    .expireQuestions()
    .pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not expire question timers", cause).pipe(Effect.as(undefined))
      )
    )
  const expiredApprovals =
    toolStore === undefined
      ? { readyRunIds: [], nextExpiresAt: undefined }
      : yield* toolStore
          .expireApprovals()
          .pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("Could not expire approval timers", cause).pipe(
                Effect.as({ readyRunIds: [], nextExpiresAt: undefined })
              )
            )
          )
  yield* Effect.forEach(expiredApprovals.readyRunIds, (runId) => chat.resumeRun(runId), {
    discard: true
  })
  const revoked = yield* work.revokedRuns()
  yield* Effect.forEach(revoked, (run) =>
    chat
      .cancel({ runId: run.runId })
      .pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not cancel revoked Task attempt", { runId: run.runId, cause })
        )
      )
  )
  return earliestTime(nextTimerAt, expiredApprovals.nextExpiresAt)
})

const ARRIVAL_WAKE_EVENTS: ReadonlySet<string> = new Set([
  INTERNAL_LIFECYCLE_EVENT.runSettled,
  INTERNAL_LIFECYCLE_EVENT.decisionRouteChanged
])

const REVOCATION_WAKE_EVENTS: ReadonlySet<string> = new Set([
  INTERNAL_LIFECYCLE_EVENT.runFenced,
  SERVER_EVENT_TYPE.workChanged,
  SERVER_EVENT_TYPE.focusChoiceChanged,
  SERVER_EVENT_TYPE.questionChanged,
  SERVER_EVENT_TYPE.entityChanged
])

export const WorkArrivalsRuntime: Layer.Layer<never, never, WorkStore | ChatMessage> =
  Layer.effectDiscard(
    Effect.gen(function* () {
      const work = yield* WorkStore
      const chat = yield* ChatMessage
      const toolStore = Option.getOrUndefined(yield* Effect.serviceOption(ToolExecutionStore))
      const scheduler = yield* DeliveryScheduler
      yield* scheduler.register(DELIVERY_OUTBOX.workArrivals, workArrivals(work, chat))
      yield* scheduler.registerTask(
        DELIVERY_OUTBOX.revokedRuns,
        DELIVERY_OUTBOX.revokedRuns,
        cancelRevokedRuns(work, chat, toolStore)
      )
      const events = yield* Effect.serviceOption(SessionLifecycleEvents)
      if (Option.isSome(events)) {
        const opened = yield* events.value.open().pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : Effect.logWarning("Could not subscribe WorkArrivalsRuntime to lifecycle events", {
                  cause
                }).pipe(Effect.as(undefined))
          )
        )
        if (opened !== undefined) {
          yield* opened.stream.pipe(
            Stream.runForEach((delivery) => {
              if (delivery.kind === LIFECYCLE_DELIVERY.reset) {
                return Effect.all(
                  [
                    scheduler.notify(DELIVERY_OUTBOX.workArrivals),
                    scheduler.notify(DELIVERY_OUTBOX.revokedRuns)
                  ],
                  { discard: true }
                )
              }
              const type = delivery.event.type
              return Effect.all(
                [
                  ARRIVAL_WAKE_EVENTS.has(type)
                    ? scheduler.notify(DELIVERY_OUTBOX.workArrivals)
                    : Effect.void,
                  REVOCATION_WAKE_EVENTS.has(type)
                    ? scheduler.notify(DELIVERY_OUTBOX.revokedRuns)
                    : Effect.void
                ],
                { discard: true }
              )
            }),
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.void
                : Effect.logWarning("WorkArrivalsRuntime lifecycle subscription ended", { cause })
            ),
            Effect.forkScoped
          )
        }
      }
    })
  )
