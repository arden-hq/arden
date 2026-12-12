import { REACTION_SENDER_ID } from "@arden-hq/protocol/chat"
import { INTERACTION_KIND, INTERACTION_SOURCE } from "@arden-hq/std/message-vocabulary"
import { cutText } from "@arden-hq/std/text"
import { Cause, Clock, Effect, Exit, Layer } from "effect"
import {
  MessageReactionStore,
  type DueReactionWake,
  type MessageReactionStoreError
} from "../persistence/reactions/store.js"
import { PROMPTS } from "../prompts/catalog.js"
import { DELIVERY_OUTBOX, DeliveryScheduler } from "../runtime/delivery-scheduler.js"
import { serializeOperationalCause } from "../runtime/operational-events.js"
import { outboxRetryDelayMs } from "../runtime/outbox.js"
import { ChatMessage } from "./message.js"
import { isPermanentChatDeliveryFailure } from "./message-errors.js"
import type { ChatSendInput } from "./message-input.js"

const EXCERPT_MAX_CHARS = 280

const excerptOf = (text: string): string =>
  cutText(text.replaceAll(/\s+/gu, " ").trim(), EXCERPT_MAX_CHARS)

const earliestTime = (left: number | undefined, right: number | undefined): number | undefined => {
  if (left === undefined) return right
  if (right === undefined) return left
  return Math.min(left, right)
}

const reactionSendInput = (wake: DueReactionWake, messageText: string): ChatSendInput => ({
  sessionId: wake.sessionId,
  clientId: `reaction:${wake.wakeKey}`,
  message: PROMPTS.reactionWake({
    emoji: wake.emoji,
    message_excerpt: excerptOf(messageText)
  }),
  sender: {
    kind: INTERACTION_KIND.event,
    from: { source: INTERACTION_SOURCE.harness, id: REACTION_SENDER_ID },
    caused_by: { type: "message", id: wake.messageId },
    preview: wake.emoji
  },
  reactionWake: { messageId: wake.messageId, wakeKey: wake.wakeKey }
})

const groupBySession = (
  wakes: ReadonlyArray<{ readonly wake: DueReactionWake; readonly messageText: string }>
): ReadonlyArray<
  ReadonlyArray<{ readonly wake: DueReactionWake; readonly messageText: string }>
> => {
  const bySession = new Map<
    string,
    Array<{ readonly wake: DueReactionWake; readonly messageText: string }>
  >()
  for (const item of wakes) {
    const existing = bySession.get(item.wake.sessionId)
    if (existing === undefined) bySession.set(item.wake.sessionId, [item])
    else existing.push(item)
  }
  return [...bySession.values()]
}

export const reactionWakePass = Effect.fn("ReactionWakes.pass")(function* (
  store: MessageReactionStore["Service"],
  chat: Pick<ChatMessage["Service"], "sendTogether">,
  nowMs?: number
): Effect.fn.Return<number | undefined, MessageReactionStoreError> {
  const now = nowMs ?? (yield* Clock.currentTimeMillis)
  const { due, nextDueAt } = yield* store.dueWakes(now)
  if (due.length === 0) return nextDueAt

  const deliverable: Array<{ readonly wake: DueReactionWake; readonly messageText: string }> = []
  for (const wake of due) {
    const text = wake.messageText?.trim() ?? ""
    if (text.length === 0) {
      yield* store.settleWake({
        sessionId: wake.sessionId,
        messageId: wake.messageId,
        wakeKey: wake.wakeKey
      })
      continue
    }
    deliverable.push({ wake, messageText: text })
  }

  let retryAt: number | undefined
  for (const group of groupBySession(deliverable)) {
    const exits = yield* chat.sendTogether(
      group.map(({ wake, messageText }) => reactionSendInput(wake, messageText))
    )
    for (const [index, { wake }] of group.entries()) {
      const exit = exits[index]
      if (exit !== undefined && Exit.isSuccess(exit)) {
        yield* store.settleWake({
          sessionId: wake.sessionId,
          messageId: wake.messageId,
          wakeKey: wake.wakeKey
        })
        continue
      }
      const cause = exit?.cause ?? Cause.die("No receipt")
      if (isPermanentChatDeliveryFailure(Cause.squash(cause))) {
        yield* store.settleWake({
          sessionId: wake.sessionId,
          messageId: wake.messageId,
          wakeKey: wake.wakeKey
        })
        continue
      }
      yield* Effect.logWarning("Reaction wake remains pending", {
        sessionId: wake.sessionId,
        messageId: wake.messageId,
        error: serializeOperationalCause(cause) ?? "Unknown delivery failure"
      })
      retryAt = now + outboxRetryDelayMs(1)
      yield* store.deferWake({
        sessionId: wake.sessionId,
        messageId: wake.messageId,
        wakeKey: wake.wakeKey,
        dueAtMs: retryAt
      })
    }
  }

  return earliestTime(nextDueAt, retryAt)
})

export const ReactionWakesRuntime: Layer.Layer<never, never, MessageReactionStore | ChatMessage> =
  Layer.effectDiscard(
    Effect.gen(function* () {
      const store = yield* MessageReactionStore
      const chat = yield* ChatMessage
      const scheduler = yield* DeliveryScheduler
      yield* scheduler.registerTask(
        DELIVERY_OUTBOX.reactionWakes,
        DELIVERY_OUTBOX.reactionWakes,
        reactionWakePass(store, chat)
      )
    })
  )
