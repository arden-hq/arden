import {
  CHAT_SENT_FROM,
  normalizeReactionEmoji,
  REACTION_ACTOR,
  REACTION_SENDER_ID,
  REACTION_WAKE,
  type MessageReaction,
  type ReactionActor,
  type ReactionWake
} from "@arden-hq/protocol/chat"
import { SERVER_EVENT_TYPE } from "@arden-hq/protocol"
import { SESSION_TYPE } from "@arden-hq/protocol/sessions"
import { INTERACTION_SOURCE, ROLE } from "@arden-hq/std/message-vocabulary"
import { DateTime, Effect } from "effect"
import type { SqlClient } from "effect/unstable/sql"
import { DELIVERY_OUTBOX, notifyDeliveryAfterCommit } from "../../runtime/delivery-scheduler.js"
import {
  MessageReactionStore,
  MessageReactionStoreError,
  NO_REPLY_TARGET,
  type MessageReactions,
  type NoReplyTarget
} from "../reactions/store.js"
import { nextId, type PersistenceDeps } from "./deps.js"
import { messageTurnIdSql } from "./turns.js"

type Operation = MessageReactionStoreError["operation"]
type Reason = MessageReactionStoreError["reason"]

const DUE_LIMIT = 100

interface ReactionRow {
  readonly message_id: string
  readonly actor: string
  readonly emoji: string
  readonly updated_at: string
  readonly wake_due_at: string | null
}

interface TargetRow {
  readonly role: string
  readonly search_text: string | null
  readonly superseded: number | null
  readonly forked: string | null
}

const reactionError =
  (operation: Operation, sessionId: string) => (reason: Reason, message: string, cause?: unknown) =>
    new MessageReactionStoreError({
      operation,
      reason,
      message,
      sessionId,
      ...(cause === undefined ? {} : { cause })
    })

const asStoreError =
  (operation: Operation, sessionId: string) =>
  (cause: unknown): MessageReactionStoreError =>
    cause instanceof MessageReactionStoreError
      ? cause
      : reactionError(operation, sessionId)("storage", "Could not save the reaction", cause)

const actorOf = (value: string): ReactionActor | undefined => {
  switch (value) {
    case REACTION_ACTOR.user:
      return REACTION_ACTOR.user
    case REACTION_ACTOR.assistant:
      return REACTION_ACTOR.assistant
    default:
      return undefined
  }
}

const actorOrder = (left: MessageReaction, right: MessageReaction): number => {
  if (left.actor === right.actor) return 0
  return left.actor === REACTION_ACTOR.user ? -1 : 1
}

const toReactions = (rows: ReadonlyArray<ReactionRow>): ReadonlyArray<MessageReaction> =>
  rows
    .flatMap((row) => {
      const actor = actorOf(row.actor)
      return actor === undefined ? [] : [{ actor, emoji: row.emoji, updated_at: row.updated_at }]
    })
    .sort(actorOrder)

const wakeOf = (rows: ReadonlyArray<ReactionRow>): ReactionWake => {
  const due = rows.find((row) => row.actor === REACTION_ACTOR.user)?.wake_due_at ?? null
  return due === null ? { kind: REACTION_WAKE.none } : { kind: REACTION_WAKE.scheduled, at: due }
}

const readRows = (sql: SqlClient.SqlClient, sessionId: string, messageId: string) =>
  sql<ReactionRow>`
    SELECT message_id, actor, emoji, updated_at, wake_due_at FROM message_reactions
    WHERE session_id = ${sessionId} AND message_id = ${messageId}`

const reactionsOf = (sql: SqlClient.SqlClient, sessionId: string, messageId: string) =>
  readRows(sql, sessionId, messageId).pipe(
    Effect.map((rows): MessageReactions => ({
      sessionId,
      messageId,
      reactions: toReactions(rows),
      wake: wakeOf(rows)
    }))
  )

const readTarget = (sql: SqlClient.SqlClient, sessionId: string, messageId: string) =>
  sql<TargetRow>`
    SELECT role, search_text,
      json_extract(message_json, '$.superseded') AS superseded,
      json_type(message_json, '$.forked_from') AS forked
    FROM session_messages
    WHERE session_id = ${sessionId} AND message_id = ${messageId} LIMIT 1`.pipe(
    Effect.map((rows) => rows[0])
  )

const isLiveTarget = (target: TargetRow | undefined): target is TargetRow =>
  target !== undefined && target.superseded !== 1 && target.forked !== "text"

export const reactionWakeIsLive = Effect.fn("SqliteMessageReactions.reactionWakeIsLive")(function* (
  sql: SqlClient.SqlClient,
  sessionId: string,
  wake: { readonly messageId: string; readonly wakeKey: string }
) {
  const pending = yield* sql<{ readonly wake_key: string }>`
      SELECT wake_key FROM message_reactions
      WHERE session_id = ${sessionId} AND message_id = ${wake.messageId}
        AND actor = ${REACTION_ACTOR.user} AND wake_key = ${wake.wakeKey}
        AND wake_due_at IS NOT NULL`
  if (pending.length === 0) return false
  const target = yield* readTarget(sql, sessionId, wake.messageId)
  return isLiveTarget(target) && target.role === ROLE.assistant && target.search_text !== null
})

const requireChat = Effect.fn("SqliteMessageReactions.requireChat")(function* (
  sql: SqlClient.SqlClient,
  sessionId: string,
  operation: Operation
) {
  const fail = reactionError(operation, sessionId)
  const session = (yield* sql<{
    readonly session_type: string
    readonly archived_at: string | null
  }>`SELECT session_type, archived_at FROM sessions WHERE session_id = ${sessionId}`)[0]
  if (session === undefined) return yield* fail("not_found", "No chat with this id")
  if (session.session_type !== SESSION_TYPE.chat)
    return yield* fail("invalid", "Reactions work only in a chat")
  if (session.archived_at !== null) return yield* fail("conflict", "Unarchive the chat to react")
})

const isoAfter = (now: DateTime.Utc, milliseconds: number): string =>
  DateTime.formatIso(DateTime.add(now, { milliseconds }))

export const makeMessageReactionStore = ({
  writer,
  reader,
  chatEvents
}: Pick<PersistenceDeps, "writer" | "reader" | "chatEvents">): MessageReactionStore["Service"] => {
  const sql = writer.sql

  const announce = (sessionId: string, messageId: string) =>
    reactionsOf(sql, sessionId, messageId).pipe(
      Effect.tap((current) =>
        chatEvents.appendInTransaction({
          sessionId,
          events: [
            {
              event: {
                type: SERVER_EVENT_TYPE.messageReactionsUpdated,
                message_id: messageId,
                reactions: current.reactions
              }
            }
          ]
        })
      )
    )

  const setUser = Effect.fn("SqliteMessageReactions.setUser")(function* (input: {
    readonly sessionId: string
    readonly messageId: string
    readonly emoji: string
    readonly wakeDelayMs: number
  }) {
    const { sessionId, messageId } = input
    const fail = reactionError("set", sessionId)
    const emoji = normalizeReactionEmoji(input.emoji)
    if (emoji === undefined) return yield* fail("invalid", "Use one emoji, like 👍")
    const now = yield* DateTime.now
    const wakeKey = yield* nextId
    return yield* writer
      .transactInteractive(
        Effect.gen(function* () {
          yield* requireChat(sql, sessionId, "set")
          const target = yield* readTarget(sql, sessionId, messageId)
          if (!isLiveTarget(target)) return yield* fail("not_found", "No message with this id")
          if (target.role !== ROLE.assistant || target.search_text === null)
            return yield* fail("invalid", "You can react to Arden's messages")
          const current = yield* readRows(sql, sessionId, messageId)
          const mine = current.find((row) => row.actor === REACTION_ACTOR.user)
          if (mine?.emoji === emoji) return yield* reactionsOf(sql, sessionId, messageId)
          const at = DateTime.formatIso(now)
          yield* sql`
            INSERT INTO message_reactions (
              session_id, message_id, actor, emoji, created_at, updated_at, wake_due_at, wake_key
            ) VALUES (
              ${sessionId}, ${messageId}, ${REACTION_ACTOR.user}, ${emoji}, ${at}, ${at},
              ${isoAfter(now, input.wakeDelayMs)}, ${wakeKey}
            )
            ON CONFLICT (session_id, message_id, actor) DO UPDATE SET
              emoji = excluded.emoji, updated_at = excluded.updated_at,
              wake_due_at = excluded.wake_due_at, wake_key = excluded.wake_key`
          yield* notifyDeliveryAfterCommit(DELIVERY_OUTBOX.reactionWakes)
          return yield* announce(sessionId, messageId)
        })
      )
      .pipe(Effect.mapError(asStoreError("set", sessionId)))
  })

  const clearUser = Effect.fn("SqliteMessageReactions.clearUser")(function* (input: {
    readonly sessionId: string
    readonly messageId: string
  }) {
    const { sessionId, messageId } = input
    return yield* writer
      .transactInteractive(
        Effect.gen(function* () {
          yield* requireChat(sql, sessionId, "clear")
          const deleted = yield* sql<{ readonly actor: string }>`
            DELETE FROM message_reactions
            WHERE session_id = ${sessionId} AND message_id = ${messageId}
              AND actor = ${REACTION_ACTOR.user}
            RETURNING actor`
          return deleted.length > 0
            ? yield* announce(sessionId, messageId)
            : yield* reactionsOf(sql, sessionId, messageId)
        })
      )
      .pipe(Effect.mapError(asStoreError("clear", sessionId)))
  })

  const setAssistant = Effect.fn("SqliteMessageReactions.setAssistant")(function* (input: {
    readonly sessionId: string
    readonly messageId: string
    readonly emoji: string
  }) {
    const { sessionId, messageId } = input
    const fail = reactionError("set", sessionId)
    const emoji = normalizeReactionEmoji(input.emoji)
    if (emoji === undefined) return yield* fail("invalid", "Use one emoji, like 👍")
    const at = DateTime.formatIso(yield* DateTime.now)
    return yield* writer
      .transactInteractive(
        Effect.gen(function* () {
          const target = yield* readTarget(sql, sessionId, messageId)
          if (!isLiveTarget(target) || target.role !== ROLE.user)
            return yield* fail("not_found", "No message from the user with this id")
          yield* sql`
            INSERT INTO message_reactions (
              session_id, message_id, actor, emoji, created_at, updated_at
            ) VALUES (${sessionId}, ${messageId}, ${REACTION_ACTOR.assistant}, ${emoji}, ${at}, ${at})
            ON CONFLICT (session_id, message_id, actor) DO UPDATE SET
              emoji = excluded.emoji, updated_at = excluded.updated_at`
          return yield* announce(sessionId, messageId)
        })
      )
      .pipe(Effect.mapError(asStoreError("set", sessionId)))
  })

  const noReplyTarget = Effect.fn("SqliteMessageReactions.noReplyTarget")(function* (input: {
    readonly sessionId: string
    readonly runId: string
  }) {
    const { sessionId, runId } = input
    const rows = yield* reader<{
      readonly message_id: string
      readonly role: string
      readonly sent_from: string | null
      readonly answers_question: string | null
    }>`
      SELECT m.message_id, m.role, json_extract(m.message_json, '$.sent_from') AS sent_from,
        json_type(m.message_json, '$.question_answer') AS answers_question
      FROM session_messages AS m
      WHERE m.session_id = ${sessionId}
        AND ${messageTurnIdSql(reader, "m")} = (
          SELECT json_extract(run.metadata_json, '$.turn_id') FROM chat_runs AS run
          WHERE run.run_id = ${runId})
        AND (m.role = ${ROLE.user} OR (m.role = ${ROLE.interaction}
          AND json_extract(m.message_json, '$.from.source') = ${INTERACTION_SOURCE.harness}
          AND json_extract(m.message_json, '$.from.id') = ${REACTION_SENDER_ID}))
      ORDER BY m.seq DESC`.pipe(
      Effect.mapError((cause) =>
        reactionError("read", sessionId)("storage", "Could not read this turn", cause)
      )
    )
    if (rows.some((row) => row.role === ROLE.user && row.sent_from === CHAT_SENT_FROM.cli))
      return { kind: NO_REPLY_TARGET.commandLine } satisfies NoReplyTarget
    const last = rows[0]
    if (last === undefined || last.answers_question !== null)
      return { kind: NO_REPLY_TARGET.none } satisfies NoReplyTarget
    if (last.role !== ROLE.user) return { kind: NO_REPLY_TARGET.reaction } satisfies NoReplyTarget
    return { kind: NO_REPLY_TARGET.message, messageId: last.message_id } satisfies NoReplyTarget
  })

  const forMessages = Effect.fn("SqliteMessageReactions.forMessages")(function* (
    sessionId: string,
    messageIds: ReadonlyArray<string>
  ) {
    const byMessage = new Map<string, ReadonlyArray<MessageReaction>>()
    if (messageIds.length === 0) return byMessage
    const rows = yield* reader<ReactionRow>`
      SELECT message_id, actor, emoji, updated_at, wake_due_at FROM message_reactions
      WHERE session_id = ${sessionId} AND message_id IN ${reader.in(messageIds)}`.pipe(
      Effect.mapError((cause) =>
        reactionError("read", sessionId)("storage", "Could not read reactions", cause)
      )
    )
    const grouped = new Map<string, Array<ReactionRow>>()
    for (const row of rows)
      grouped.set(row.message_id, [...(grouped.get(row.message_id) ?? []), row])
    for (const [messageId, group] of grouped) byMessage.set(messageId, toReactions(group))
    return byMessage
  })

  const dueWakes = Effect.fn("SqliteMessageReactions.dueWakes")(function* (nowMs: number) {
    const nowIso = DateTime.formatIso(DateTime.makeUnsafe(nowMs))
    const fail = (cause: unknown) =>
      new MessageReactionStoreError({
        operation: "wake",
        reason: "storage",
        message: "Could not read due reaction wakes",
        cause
      })
    const due = yield* reader<{
      readonly session_id: string
      readonly message_id: string
      readonly emoji: string
      readonly wake_key: string
      readonly search_text: string | null
    }>`
      SELECT reaction.session_id, reaction.message_id, reaction.emoji, reaction.wake_key,
        message.search_text
      FROM message_reactions AS reaction
      LEFT JOIN session_messages AS message
        ON message.session_id = reaction.session_id AND message.message_id = reaction.message_id
      WHERE reaction.wake_due_at IS NOT NULL AND reaction.wake_due_at <= ${nowIso}
      ORDER BY reaction.wake_due_at LIMIT ${DUE_LIMIT}`.pipe(Effect.mapError(fail))
    const next = yield* reader<{ readonly next: string | null }>`
      SELECT MIN(wake_due_at) AS next FROM message_reactions
      WHERE wake_due_at IS NOT NULL AND wake_due_at > ${nowIso}`.pipe(Effect.mapError(fail))
    const nextIso = next[0]?.next ?? null
    let nextDueAt: number | undefined
    if (due.length >= DUE_LIMIT) {
      nextDueAt = nowMs
    } else if (nextIso !== null) {
      nextDueAt = DateTime.toEpochMillis(DateTime.makeUnsafe(nextIso))
    }
    return {
      due: due.map((row) => ({
        sessionId: row.session_id,
        messageId: row.message_id,
        emoji: row.emoji,
        wakeKey: row.wake_key,
        messageText: row.search_text ?? undefined
      })),
      nextDueAt
    }
  })

  const settleWake = Effect.fn("SqliteMessageReactions.settleWake")(function* (input: {
    readonly sessionId: string
    readonly messageId: string
    readonly wakeKey: string
  }) {
    yield* writer
      .run(
        sql`UPDATE message_reactions SET wake_due_at = NULL, wake_key = NULL
          WHERE session_id = ${input.sessionId} AND message_id = ${input.messageId}
            AND actor = ${REACTION_ACTOR.user} AND wake_key = ${input.wakeKey}`
      )
      .pipe(Effect.mapError(asStoreError("wake", input.sessionId)))
  })

  const deferWake = Effect.fn("SqliteMessageReactions.deferWake")(function* (input: {
    readonly sessionId: string
    readonly messageId: string
    readonly wakeKey: string
    readonly dueAtMs: number
  }) {
    const dueAt = DateTime.formatIso(DateTime.makeUnsafe(input.dueAtMs))
    yield* writer
      .run(
        sql`UPDATE message_reactions SET wake_due_at = ${dueAt}
          WHERE session_id = ${input.sessionId} AND message_id = ${input.messageId}
            AND actor = ${REACTION_ACTOR.user} AND wake_key = ${input.wakeKey}`
      )
      .pipe(Effect.mapError(asStoreError("wake", input.sessionId)))
  })

  return MessageReactionStore.of({
    setUser,
    clearUser,
    setAssistant,
    noReplyTarget,
    forMessages,
    dueWakes,
    settleWake,
    deferWake
  })
}
