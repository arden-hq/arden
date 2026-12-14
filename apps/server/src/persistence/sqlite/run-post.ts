import { STORE_REASON } from "../errors.js"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { sha256Hex } from "@arden-hq/std/hash"
import type { ChatProjectionEvent } from "@arden-hq/protocol"
import { SpaceProactivitySchema } from "@arden-hq/protocol/effect/spaces"
import { SPACE_PROACTIVITY } from "@arden-hq/protocol/spaces"
import { SPACE_TASK_WORK_MODE } from "@arden-hq/protocol/spaces/work"
import { Clock, Effect, Option, Schema } from "effect"
import { nextOutboxRetry, OUTBOX_RETRY_DECISION } from "../../runtime/outbox.js"
import { DELIVERY_OUTBOX, notifyDeliveryAfterCommit } from "../../runtime/delivery-scheduler.js"
import { iso } from "../../runtime/clock.js"
import { nextPendingAttemptAt } from "./delivery-due.js"
import {
  PostTaskPartsSchema,
  postTaskParts,
  PostDeliveryPayloadSchema,
  PostTextSchema,
  type PostDeliveryPayload,
  POST_WITHDRAWAL_REASONS
} from "../posts/model.js"
import { PostStore, PostStoreError, type PostInput, type PostedMessage } from "../posts/store.js"
import { SessionStoreError } from "../sessions/store.js"
import { WorkStoreError } from "../work/store.js"
import type { StoredMessageEnvelope } from "../transcript/model.js"
import type { PersistenceDeps } from "./deps.js"
import { appendMessagesInTransaction } from "./chat-transcript.js"
import { threadTaken } from "./permissions.js"
import { jobMayPublish } from "./automation-enqueue.js"
import { recordAutomationPosted } from "./notices.js"
import { mainSpaceId } from "./space-row.js"
import { messageQuote } from "./turns.js"
import { chatHasActiveWork } from "./session-archive.js"
import { eventThreadLiveSql } from "./events.js"
import { liftChat } from "./session-rows.js"
import { ensureSpaceConversationInTransaction } from "./space-jobs.js"
import { makeWorkCaptureSql } from "./work-capture.js"
import { makeWorkEvents } from "./task-next-move.js"
import { makePostPrepSql } from "./post-prep.js"

interface ThreadHit {
  readonly session_id: string
}

interface DeliveryRow {
  readonly payload: string
}

type Withdrawal = (typeof POST_WITHDRAWAL_REASONS)[number]

const encodePayload = Schema.encodeEffect(Schema.fromJsonString(PostDeliveryPayloadSchema))
const decodePayload = Schema.decodeUnknownOption(Schema.fromJsonString(PostDeliveryPayloadSchema))

export const postDeliveryId = (attemptId: number, toolCallId?: string): string =>
  sha256Hex(toolCallId === undefined ? `post:${attemptId}` : `post:${attemptId}:${toolCallId}`)

const POST_ATTEMPTS = 10

const postMessageId = (deliveryId: string): string => `post:${deliveryId}`

const storage = (message: string) => (cause: unknown) =>
  cause instanceof PostStoreError
    ? cause
    : new PostStoreError({ reason: "storage", message, cause })

export const makePostStore = ({
  writer,
  chatEvents,
  sessionEvents
}: Pick<PersistenceDeps, "writer" | "chatEvents" | "sessionEvents">): PostStore["Service"] => {
  const sql = writer.sql
  const work = makeWorkCaptureSql({ writer, sessionEvents, ...makeWorkEvents(sql, sessionEvents) })
  const prep = makePostPrepSql({ writer, sessionEvents })

  const existing = Effect.fn("PostStore.existing")(function* (deliveryId: string) {
    const rows = yield* sql<{ readonly payload: string }>`
      SELECT payload FROM automation_deliveries WHERE delivery_id = ${deliveryId}`
    const row = rows[0]
    if (row === undefined) return undefined
    const payload = decodePayload(row.payload)
    if (Option.isNone(payload))
      return yield* new PostStoreError({ reason: "storage", message: "Stored post is corrupt" })
    return {
      sessionId: payload.value.sessionId,
      messageId: payload.value.messageId
    } satisfies PostedMessage
  })

  const threadHit = (threads: string) =>
    sql<ThreadHit>`
      SELECT mapped.session_id
      FROM event_threads AS mapped
      JOIN json_each(${threads}) AS thread
        ON mapped.source = json_extract(thread.value, '$.source')
       AND mapped.account = json_extract(thread.value, '$.account')
       AND mapped.thread_key = json_extract(thread.value, '$.thread_key')
      WHERE ${eventThreadLiveSql(sql, "mapped")}
      ORDER BY mapped.updated_at DESC
      LIMIT 1`

  const threadsOf = (itemIds: ReadonlyArray<string>) =>
    sql<{ readonly source: string; readonly account: string; readonly thread_key: string }>`
      SELECT DISTINCT source, account, thread_key FROM connection_item_threads
      WHERE item_id IN (SELECT value FROM json_each(${JSON.stringify(itemIds)}))`.pipe(
      Effect.map((rows) => JSON.stringify(rows))
    )

  const threadMatch = (threads: string, mapped: string) => sql`${sql(mapped)}.source IN (
    SELECT json_extract(thread.value, '$.source') FROM json_each(${threads}) AS thread
    WHERE json_extract(thread.value, '$.account') = ${sql(mapped)}.account
      AND json_extract(thread.value, '$.thread_key') = ${sql(mapped)}.thread_key)`

  const queueOnThreads = (
    threads: string,
    post: {
      readonly sessionId: string
      readonly messageId: string
      readonly deliveryId: string
      readonly at: string
    }
  ) => sql`
    INSERT INTO event_threads (source, account, thread_key, session_id, message_id,
      delivery_id, updated_at)
    SELECT json_extract(thread.value, '$.source'), json_extract(thread.value, '$.account'),
      json_extract(thread.value, '$.thread_key'), ${post.sessionId}, ${post.messageId},
      ${post.deliveryId}, ${post.at}
    FROM json_each(${threads}) AS thread
    WHERE true
    ON CONFLICT (source, account, thread_key) DO UPDATE SET
      session_id = excluded.session_id, message_id = excluded.message_id,
      delivery_id = excluded.delivery_id, updated_at = excluded.updated_at
    WHERE NOT ${eventThreadLiveSql(sql, "event_threads")}`

  const rootOnThreads = (
    threads: string,
    post: {
      readonly sessionId: string
      readonly messageId: string
      readonly deliveryId: string
      readonly at: string
    }
  ) => sql`
    UPDATE event_threads AS mapped
    SET session_id = ${post.sessionId}, message_id = ${post.messageId},
      delivery_id = ${post.deliveryId}, updated_at = ${post.at}
    WHERE ${threadMatch(threads, "mapped")} AND NOT ${eventThreadLiveSql(sql, "mapped")}`

  const parentOf = (
    threads: string,
    post: { readonly sessionId: string; readonly messageId: string }
  ) =>
    sql<{ readonly message_id: string }>`
      SELECT mapped.message_id FROM event_threads AS mapped
      JOIN json_each(${threads}) AS thread
        ON mapped.source = json_extract(thread.value, '$.source')
       AND mapped.account = json_extract(thread.value, '$.account')
       AND mapped.thread_key = json_extract(thread.value, '$.thread_key')
      WHERE mapped.session_id = ${post.sessionId} AND mapped.message_id <> ${post.messageId}
        AND EXISTS (SELECT 1 FROM session_messages AS message
          WHERE message.session_id = mapped.session_id AND message.message_id = mapped.message_id)
      ORDER BY mapped.updated_at DESC
      LIMIT 1`.pipe(Effect.map((rows) => rows[0]?.message_id))

  const spaceIdForRef = Effect.fn("PostStore.spaceIdForRef")(function* (spaceRef: string) {
    const [row] = yield* sql<{ readonly space_id: string }>`
      SELECT space_id FROM spaces WHERE space_ref = ${spaceRef} AND archived_at IS NULL`
    return row?.space_id
  })

  const spaceChat = Effect.fn("PostStore.spaceChat")(function* (
    spaceId: string | undefined,
    spaceRef: string | undefined
  ) {
    const resolvedSpaceId =
      spaceId ?? (spaceRef === undefined ? undefined : yield* spaceIdForRef(spaceRef))
    const named =
      resolvedSpaceId === undefined
        ? undefined
        : yield* ensureSpaceConversationInTransaction({
            sql,
            sessionEvents,
            spaceId: resolvedSpaceId
          }).pipe(
            Effect.map((sessionId) => ({ sessionId })),
            Effect.catchIf(
              (error) =>
                error instanceof SessionStoreError && error.reason === STORE_REASON.not_found,
              () => Effect.succeed(undefined)
            )
          )
    if (named !== undefined) return named
    const main = yield* mainSpaceId(sql)
    return {
      sessionId: yield* ensureSpaceConversationInTransaction({ sql, sessionEvents, spaceId: main })
    }
  })

  const strictSpaceChat = Effect.fn("PostStore.strictSpaceChat")(function* (
    spaceId: string | undefined,
    spaceRef: string | undefined
  ) {
    if (spaceId !== undefined || spaceRef !== undefined) {
      const resolvedSpaceId =
        spaceId ?? (spaceRef === undefined ? undefined : yield* spaceIdForRef(spaceRef))
      if (resolvedSpaceId === undefined) {
        return yield* new PostStoreError({
          reason: "conflict",
          message: "Destination Space is no longer active, so nothing was posted"
        })
      }
      const sessionId = yield* ensureSpaceConversationInTransaction({
        sql,
        sessionEvents,
        spaceId: resolvedSpaceId
      }).pipe(
        Effect.catchIf(
          (error) => error instanceof SessionStoreError && error.reason === STORE_REASON.not_found,
          () =>
            Effect.fail(
              new PostStoreError({
                reason: "conflict",
                message: "Destination Space is no longer active, so nothing was posted"
              })
            )
        )
      )
      return { sessionId }
    }
    const main = yield* mainSpaceId(sql)
    return {
      sessionId: yield* ensureSpaceConversationInTransaction({ sql, sessionEvents, spaceId: main })
    }
  })

  const post = Effect.fn("PostStore.post")(function* (input: PostInput) {
    const deliveryId = postDeliveryId(input.attemptId, input.toolCallId)
    const messageId = postMessageId(deliveryId)
    return yield* writer
      .transact(
        Effect.gen(function* () {
          const found =
            (yield* existing(deliveryId)) ??
            (input.toolCallId === undefined
              ? undefined
              : yield* existing(postDeliveryId(input.attemptId)))
          if (found !== undefined) return found
          if (
            !(yield* jobMayPublish(sql, {
              lease: input.lease,
              automationId: input.automationId,
              attemptId: input.attemptId
            }))
          )
            return yield* new PostStoreError({
              reason: "conflict",
              message:
                "The run's job is no longer current or its Automation is paused, so nothing was posted"
            })
          const draftRefs =
            input.draftRefs !== undefined && input.draftRefs.length > 0
              ? [...new Set(input.draftRefs)]
              : undefined
          const now = iso(yield* Clock.currentTimeMillis)
          const threads = yield* threadsOf(input.itemIds)
          const hit = draftRefs === undefined ? (yield* threadHit(threads))[0] : undefined
          let place: { readonly sessionId: string }
          if (draftRefs !== undefined) {
            place = yield* strictSpaceChat(input.spaceId, input.spaceRef)
          } else if (hit === undefined) {
            place = yield* spaceChat(input.spaceId, input.spaceRef)
          } else {
            place = { sessionId: hit.session_id }
          }
          if (draftRefs !== undefined) {
            const validDrafts = yield* sql<{ readonly ref: string }>`
              SELECT ref FROM mail_compositions
              WHERE run_id = ${input.runId} AND state = 'draft' AND ref IN ${sql.in(draftRefs)}`
            if (validDrafts.length !== draftRefs.length) {
              return yield* new PostStoreError({
                reason: "invalid",
                message:
                  "draft_refs must reference open editable drafts created by email_compose in this run"
              })
            }
            const sharedElsewhere = yield* sql<{ readonly ref: string }>`
              SELECT mc.ref FROM mail_compositions AS mc
              JOIN mail_composition_viewers AS mv ON mv.composition_id = mc.id
              JOIN space_conversations AS sc ON sc.session_id = mv.viewer_session_id
              WHERE mc.run_id = ${input.runId}
                AND mc.ref IN ${sql.in(draftRefs)}
                AND sc.session_id <> ${place.sessionId}
              LIMIT 1`
            if (sharedElsewhere.length > 0) {
              return yield* new PostStoreError({
                reason: "conflict",
                message: "An editable draft can only be shared with one Space"
              })
            }
            const queuedElsewhere = yield* sql<{ readonly delivery_id: string }>`
              SELECT delivery_id FROM automation_deliveries
              WHERE status = 'pending'
                AND delivery_id <> ${deliveryId}
                AND json_extract(payload, '$.kind') = 'post'
                AND json_extract(payload, '$.sessionId') <> ${place.sessionId}
                AND EXISTS (
                  SELECT 1 FROM json_each(json_extract(payload, '$.draftRefs')) AS ref
                  WHERE ref.value IN ${sql.in(draftRefs)}
                )
              LIMIT 1`
            if (queuedElsewhere.length > 0) {
              return yield* new PostStoreError({
                reason: "conflict",
                message: "An editable draft can only be queued for one Space"
              })
            }
          }
          yield* queueOnThreads(threads, {
            sessionId: place.sessionId,
            messageId,
            deliveryId,
            at: now
          })
          yield* Schema.decodeUnknownEffect(PostTextSchema)(input.text).pipe(
            Effect.mapError(
              (cause) => new PostStoreError({ reason: "invalid", message: "Invalid post", cause })
            )
          )
          const payload: PostDeliveryPayload = {
            kind: "post",
            automationId: input.automationId,
            runId: input.runId,
            sessionId: place.sessionId,
            messageId,
            text: input.text,
            itemIds: [...input.itemIds],
            ...(draftRefs !== undefined ? { draftRefs } : {}),
            ...(input.task === undefined ? {} : { task: input.task })
          }
          if (payload.task !== undefined)
            yield* Schema.decodeUnknownEffect(PostTaskPartsSchema)(
              postTaskParts(payload, payload.task)
            ).pipe(
              Effect.mapError(
                (cause) => new PostStoreError({ reason: "invalid", message: "Invalid post", cause })
              )
            )
          yield* sql`INSERT INTO automation_deliveries (
              delivery_id, task_id, delivered_at, subject, body, payload, status, created_at,
              destinations
            ) VALUES (
              ${deliveryId}, ${input.automationId}, NULL, 'post', ${input.text},
              ${yield* encodePayload(payload).pipe(
                Effect.mapError(
                  (cause) =>
                    new PostStoreError({ reason: "invalid", message: "Invalid post", cause })
                )
              )}, 'pending', ${now}, '[]'
            )`
          yield* notifyDeliveryAfterCommit(DELIVERY_OUTBOX.posts)
          return { sessionId: place.sessionId, messageId }
        })
      )
      .pipe(Effect.mapError(storage("Could not post the message")))
  })

  const pendingDeliveries = Effect.fn("PostStore.pendingDeliveries")(function* () {
    const now = iso(yield* Clock.currentTimeMillis)
    const rows = yield* sql<{ readonly delivery_id: string; readonly attempt_count: number }>`
      SELECT delivery.delivery_id, delivery.attempt_count
      FROM automation_deliveries AS delivery
      LEFT JOIN sessions AS chat
        ON chat.session_id = json_extract(delivery.payload, '$.sessionId')
      WHERE delivery.status = 'pending' AND json_extract(delivery.payload, '$.kind') = 'post'
        AND (delivery.next_attempt_at IS NULL OR delivery.next_attempt_at <= ${now})
        AND (chat.session_id IS NULL OR NOT ${chatHasActiveWork(sql, sql`chat`)})
        AND NOT EXISTS (SELECT 1 FROM automation_deliveries AS earlier
          WHERE earlier.status = 'pending' AND earlier.rowid < delivery.rowid
            AND json_extract(earlier.payload, '$.kind') = 'post'
            AND json_extract(earlier.payload, '$.sessionId') =
              json_extract(delivery.payload, '$.sessionId'))
      ORDER BY delivery.rowid LIMIT 32`.pipe(
      Effect.mapError(storage("Could not read pending posts"))
    )
    return rows.map((row) => ({ deliveryId: row.delivery_id, attempt: row.attempt_count }))
  })

  const withdraw = Effect.fn("PostStore.withdraw")(function* (
    deliveryId: string,
    reason: Withdrawal,
    at: string
  ) {
    yield* sql`UPDATE automation_deliveries SET status = 'discarded',
        payload = json_set(COALESCE(json(payload), '{}'), '$.withdrawal',
          json_object('at', ${at}, 'reason', ${reason}))
      WHERE delivery_id = ${deliveryId} AND status = 'pending'`
    yield* sql`UPDATE post_preps SET status = 'skipped', settled_at = ${at}
      WHERE delivery_id = ${deliveryId} AND status = 'queued'`
  })

  const shareDraftsInTransaction = Effect.fn("PostStore.shareDrafts")(function* (options: {
    readonly runId: string
    readonly sessionId: string
    readonly draftRefs: ReadonlyArray<string> | undefined
    readonly at: string
  }) {
    if (options.draftRefs === undefined || options.draftRefs.length === 0) return
    const drafts = yield* sql<{ readonly id: number }>`
      SELECT mc.id FROM mail_compositions AS mc
      WHERE mc.run_id = ${options.runId}
        AND mc.state = 'draft'
        AND mc.ref IN ${sql.in(options.draftRefs)}
        AND NOT EXISTS (
          SELECT 1 FROM mail_composition_viewers AS mv
          JOIN space_conversations AS sc ON sc.session_id = mv.viewer_session_id
          WHERE mv.composition_id = mc.id AND sc.session_id <> ${options.sessionId}
        )`
    for (const draft of drafts) {
      yield* sql`INSERT OR IGNORE INTO mail_composition_viewers(viewer_session_id, composition_id)
        VALUES (${options.sessionId}, ${draft.id})`
      yield* sql`UPDATE mail_compositions SET updated_at = ${options.at} WHERE id = ${draft.id}`
    }
  })

  const spaceProactivity = Effect.fn("PostStore.spaceProactivity")(function* (spaceId: string) {
    const row = (yield* sql<{ readonly proactivity: string }>`
      SELECT proactivity FROM spaces WHERE space_id = ${spaceId}`)[0]
    if (row === undefined) return SPACE_PROACTIVITY.notify
    const decoded = Schema.decodeUnknownOption(SpaceProactivitySchema)(row.proactivity)
    return Option.isSome(decoded) ? decoded.value : SPACE_PROACTIVITY.notify
  })

  const createTask = Effect.fn("PostStore.createTask")(function* (
    payload: PostDeliveryPayload,
    spaceId: string
  ) {
    const task = payload.task
    if (task === undefined) return
    const proactivity = yield* spaceProactivity(spaceId)
    if (proactivity !== SPACE_PROACTIVITY.act) return
    if (payload.itemIds.length > 0 && (yield* threadTaken(sql, payload.itemIds))) return
    const scope = { kind: "space", spaceId } as const
    const parts = postTaskParts(payload, task)
    yield* work.createInTransaction({
      scope,
      input: {
        ...parts.input,
        key: yield* work.freeKey(scope, task.title),
        work_mode: SPACE_TASK_WORK_MODE.full
      },
      actor: "worker",
      taskSources: parts.taskSources,
      capture: parts.capture,
      causedBy: payload.runId,
      originMessageId: payload.messageId
    })
  })

  const deliverInTransaction = Effect.fn("PostStore.deliverInTransaction")(function* (
    deliveryId: string
  ) {
    const row = (yield* sql<DeliveryRow>`
      SELECT payload FROM automation_deliveries
      WHERE delivery_id = ${deliveryId} AND status = 'pending'`)[0]
    if (row === undefined) return false
    const now = iso(yield* Clock.currentTimeMillis)
    const decoded = decodePayload(row.payload)
    if (Option.isNone(decoded)) {
      yield* withdraw(deliveryId, "undecodable", now)
      return false
    }
    const payload = decoded.value
    const [automation] = yield* sql<{ readonly enabled: number }>`
      SELECT enabled FROM scheduled_tasks WHERE task_id = ${payload.automationId}`
    if (automation === undefined || automation.enabled !== 1) {
      yield* withdraw(deliveryId, "automation_paused", now)
      return false
    }
    const chat = (yield* sql<{
      readonly archived_at: string | null
      readonly space_id: string | null
      readonly busy: number
    }>`
      SELECT chat.archived_at, chat.space_id, ${chatHasActiveWork(sql, sql`chat`)} AS busy
      FROM sessions AS chat WHERE chat.session_id = ${payload.sessionId}`)[0]
    if (chat === undefined) {
      yield* withdraw(deliveryId, "destination_deleted", now)
      return false
    }
    if (chat.archived_at !== null) {
      yield* withdraw(deliveryId, "destination_archived", now)
      return false
    }
    if (chat.busy === 1) return false
    const isPrep = payload.prep !== undefined
    let spaceAllowsDrafts = false
    if (chat.space_id !== null) {
      const [space] = yield* sql<{
        readonly archived_at: string | null
        readonly proactivity: string
      }>`SELECT archived_at, proactivity FROM spaces WHERE space_id = ${chat.space_id}`
      spaceAllowsDrafts =
        space !== undefined &&
        space.archived_at === null &&
        space.proactivity !== SPACE_PROACTIVITY.notify
    }
    if (payload.prep !== undefined) {
      if (chat.space_id === null) {
        yield* withdraw(deliveryId, "destination_deleted", now)
        return false
      }
      if (!spaceAllowsDrafts) {
        yield* withdraw(deliveryId, "proactivity_changed", now)
        return false
      }
      const [prepState] = yield* sql<{
        readonly status: string
        readonly space_id: string
        readonly session_id: string
      }>`SELECT status, space_id, session_id FROM post_preps WHERE prep_id = ${payload.prep.prepId}`
      if (
        prepState === undefined ||
        prepState.status !== "queued" ||
        prepState.space_id !== chat.space_id ||
        prepState.session_id !== payload.sessionId
      ) {
        yield* withdraw(deliveryId, "parent_cleared", now)
        return false
      }
    }
    const threads = yield* threadsOf(payload.itemIds)
    const parent = yield* parentOf(threads, payload)
    const quote =
      parent === undefined
        ? undefined
        : yield* messageQuote(sql, { sessionId: payload.sessionId, messageId: parent })
    if (spaceAllowsDrafts) {
      yield* shareDraftsInTransaction({
        runId: payload.runId,
        sessionId: payload.sessionId,
        draftRefs: payload.draftRefs,
        at: now
      })
    }
    const bodyText = isPrep ? payload.text.trim() : payload.text
    if (bodyText.length > 0) {
      const message: StoredMessageEnvelope = {
        message_id: payload.messageId,
        role: ROLE.assistant,
        content: bodyText,
        created_at: now,
        post: { automation_id: payload.automationId, run_id: payload.runId },
        ...(quote === undefined ? {} : { replyTo: quote })
      }
      yield* appendMessagesInTransaction(
        sql,
        payload.sessionId,
        [message],
        now,
        "post",
        payload.messageId
      )
      yield* liftChat(sql, sessionEvents, { sessionId: payload.sessionId, at: now })
      yield* chatEvents.appendInTransaction({
        sessionId: payload.sessionId,
        events: [{ event: { type: "transcript_changed" } satisfies ChatProjectionEvent }]
      })
      if (isPrep) {
        yield* queueOnThreads(threads, {
          sessionId: payload.sessionId,
          messageId: payload.messageId,
          deliveryId,
          at: now
        })
      }
      yield* rootOnThreads(threads, {
        sessionId: payload.sessionId,
        messageId: payload.messageId,
        deliveryId,
        at: now
      })
      yield* recordAutomationPosted(sql, {
        sessionEvents,
        automationId: payload.automationId,
        key: payload.messageId,
        sessionId: payload.sessionId,
        text: bodyText,
        occurredAt: now
      })
    }
    yield* sql`UPDATE automation_deliveries SET status = 'delivered', delivered_at = ${now},
        destinations = ${JSON.stringify([`chat:${payload.sessionId}`])},
        next_attempt_at = NULL, last_error = NULL
      WHERE delivery_id = ${deliveryId} AND status = 'pending'`
    if (payload.prep !== undefined) {
      yield* sql`UPDATE post_preps SET status = 'delivered', settled_at = ${now}
        WHERE prep_id = ${payload.prep.prepId} AND status = 'queued'`
      return true
    }
    if (chat.space_id !== null && payload.task !== undefined) {
      yield* sql.withTransaction(createTask(payload, chat.space_id)).pipe(
        Effect.catchIf(
          (error): error is WorkStoreError =>
            error instanceof WorkStoreError &&
            (error.reason === STORE_REASON.invalid || error.reason === STORE_REASON.conflict),
          (cause) =>
            Effect.logWarning("Could not create Task from delivered post", {
              deliveryId,
              spaceId: chat.space_id,
              cause
            })
        )
      )
    }
    return true
  })

  const deliver = Effect.fn("PostStore.deliver")(function* (delivery: {
    readonly deliveryId: string
  }) {
    return yield* writer
      .transact(deliverInTransaction(delivery.deliveryId))
      .pipe(Effect.mapError(storage("Could not deliver the post")))
  })

  const defer = Effect.fn("PostStore.defer")(function* (
    delivery: { readonly deliveryId: string; readonly attempt: number },
    cause: string
  ) {
    const now = yield* Clock.currentTimeMillis
    const decision = nextOutboxRetry(now, delivery.attempt + 1, POST_ATTEMPTS)
    if (decision.kind === OUTBOX_RETRY_DECISION.deadLetter) {
      const at = iso(now)
      yield* writer
        .transact(
          Effect.gen(function* () {
            yield* sql`UPDATE automation_deliveries SET status = 'discarded',
                attempt_count = ${decision.attempt}, next_attempt_at = NULL, last_error = ${cause},
                payload = json_set(COALESCE(json(payload), '{}'), '$.withdrawal',
                  json_object('at', ${at}, 'reason', 'undeliverable'))
              WHERE delivery_id = ${delivery.deliveryId} AND status = 'pending'
                AND attempt_count = ${delivery.attempt}`
            yield* sql`UPDATE post_preps SET status = 'failed', settled_at = ${at}
              WHERE delivery_id = ${delivery.deliveryId} AND status = 'queued'`
          })
        )
        .pipe(Effect.mapError(storage("Could not schedule the post retry")))
      return
    }
    yield* writer
      .run(
        sql`UPDATE automation_deliveries SET
            attempt_count = ${decision.attempt}, next_attempt_at = ${decision.nextAttemptAt},
            last_error = ${cause}
          WHERE delivery_id = ${delivery.deliveryId} AND status = 'pending'
            AND attempt_count = ${delivery.attempt}`
      )
      .pipe(Effect.mapError(storage("Could not schedule the post retry")))
  })

  const nextDeliveryAttemptAt = (asOf: number) =>
    nextPendingAttemptAt(sql, sql`json_extract(payload, '$.kind') = 'post'`, asOf).pipe(
      Effect.mapError(storage("Could not read the next post retry"))
    )

  return PostStore.of({
    post,
    enqueuePrep: prep.enqueuePrep,
    pendingDeliveries,
    nextDeliveryAttemptAt,
    deliver,
    defer,
    claimPendingPrep: prep.claimPendingPrep,
    completePrep: prep.completePrep,
    skipPrep: prep.skipPrep,
    triageContext: prep.triageContext
  })
}
