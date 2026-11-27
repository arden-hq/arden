import type { SqlClient } from "effect/unstable/sql"
import {
  AutomationDescriptionInputSchema,
  InternalCreateAutomationRequestSchema
} from "@arden-hq/protocol/effect/automations"
import { Clock, DateTime, Effect, Option, Schema } from "effect"
import {
  AUTOMATION_CHAT_CHOICE,
  AUTOMATION_EVENT_TYPE,
  AUTOMATION_HISTORY,
  AUTOMATION_OCCURRENCE,
  type AutomationChange,
  freshTriggerIds,
  SYSTEM_AUTOMATION_SETTING,
  type SystemAutomationSetting
} from "@arden-hq/protocol/automations"

import type { AutomationDiagnostics, QueueRow, ScheduleRow } from "../automations/diagnostics.js"
import type { AutomationHandlerItems } from "../automations/handler-items.js"
import type { AutomationTriggers } from "../automations/triggers.js"
import type { WikiEventOutbox } from "../automations/wiki-event-outbox.js"
import {
  AUTOMATION_EVENT_SCREEN_KIND,
  type AutomationEventScreen,
  type AutomationEventScreenOutcome,
  type AutomationJobLeaseRef,
  AutomationStoreError,
  type StoredAutomationRunSkip
} from "../automations/store.js"
import { AUTOMATION_WRITE_TOOL } from "../automations/tool-names.js"
import { AutomationCatalog, type PromptWriter } from "../automations/catalog.js"
import { AutomationQueue, type HandlerToolName } from "../automations/queue.js"
import { AutomationTriggersSchema, scheduleEffect } from "./automation-trigger-arming.js"
import { DayActivity } from "../automations/day-activity.js"
import { JOB_SUBJECT_KIND } from "../space-job-id.js"
import { activeRunStatusList } from "./status-sets.js"
import { appendMessagesInTransaction, loadActiveMessages } from "./chat-transcript.js"
import {
  automationIdEffect,
  type AutomationStoreDeps,
  decodeOwner,
  encodeQueueContext,
  eventBatchOf,
  hasOwner,
  jobHeldSince,
  ownerJoin,
  ownerJson,
  skipEnd,
  storeError,
  strict,
  systemSpecOf,
  type WorkOwner
} from "./automation-rows.js"
import { captureMutationVersions } from "./mutation-links.js"
import { claimedWork } from "./automation-auto-pause.js"
import { cooldownMinutesOf, modelIdOf } from "../automations/automation-patch.js"
import { defaultTriggerInputs, systemSettable } from "../automations/system-settings.js"
import { encodeJson } from "./json.js"
import { endAutomationRun } from "./automation-run-outcome.js"
import { eventCauseOf } from "../automations/event-cause.js"
import { eventKeyOf, makeRunEvents, textOptions } from "./automation-event-batch.js"
import { friendlySessionRef, namedPublicRef } from "../public-ref.js"
import { hasPendingTaskQuestion } from "./task-next-move.js"
import { insertSession, makeSessionForkOrigin, prepareForkContext } from "./session-rows.js"
import { internalRef } from "./space-row.js"
import { isUserAutomationPurpose, JOB_PURPOSE } from "../job-classification.js"
import { iso } from "../../runtime/clock.js"
import {
  loadFullResult,
  STORED_TOOL_RESULT_ERROR_TAG,
  STORED_TOOL_RESULT_REASON
} from "./tool-rows.js"
import { makeAutomationCatalog } from "./automation-catalog.js"
import { makeAutomationFollowup } from "./automation-followup.js"
import { makeAutomationJobs } from "./automation-jobs.js"
import { makeAutomationRowReads, makeHandlerItems } from "./automation-row-reads.js"
import { makeAutomationRunRequests } from "./automation-run-requests.js"
import { makeAutomationTriggerFeed } from "./automation-trigger-feed.js"
import {
  type AutomationWriteSource,
  historyContextMode,
  insertOwnChat,
  makeAutomationUpdate,
  makeChosenThread,
  makeOwnChats,
  prepareInstructionRevision,
  requireUserChat,
  setupModel
} from "./automation-update.js"
import { makeFencedOccurrences } from "./automation-fenced-occurrence.js"
import { nextId, type PersistenceDeps } from "./deps.js"
import { parseLease } from "./automation-enqueue.js"
import { recordedHistoryReader } from "./recorded-history.js"
import { renderEvents } from "../automations/event-text.js"
import { seedSystemAutomations } from "./system-automations.js"
import {
  type BatchedEvent,
  type EventBatch,
  eventItemIds,
  screenedBatch
} from "../automations/event-batch.js"

const makeAutomationCreate = ({
  writer,
  sessionEvents,
  rules
}: Pick<AutomationStoreDeps, "writer" | "sessionEvents" | "rules">) => {
  const sql = writer.sql
  const { get } = makeAutomationRowReads({ writer, rules })
  const create = Effect.fn("SqliteAutomationStore.create")(function* (
    input,
    promptWriter: PromptWriter,
    source?: AutomationWriteSource
  ) {
    const valid = yield* Schema.decodeUnknownEffect(InternalCreateAutomationRequestSchema)(
      input,
      strict
    ).pipe(
      Effect.mapError((cause) =>
        storeError("create", "invalid", "Invalid Automation request", undefined, cause)
      )
    )
    const chat = valid.chat
    const model = yield* setupModel({
      chat: chat.kind,
      history: valid.history,
      requested: modelIdOf(valid.model),
      stored: null,
      operation: "create"
    })
    const written = freshTriggerIds(valid.triggers)
    const schedule = yield* scheduleEffect(rules, written.triggers, "create")
    const automationId = `automation:${yield* nextId}`
    const ownChatId = yield* nextId
    const nowMs = yield* Clock.currentTimeMillis
    const timestamp = iso(nowMs)
    const enabled = valid.enabled
    const nextRun = enabled ? rules.nextRunAt(schedule, nowMs) : null
    const description = AutomationDescriptionInputSchema.match(valid.description, {
      none: () => ({ text: null, source: null }),
      manual: ({ text }) => ({ text, source: "manual" })
    })
    const triggersJson = yield* encodeJson(AutomationTriggersSchema, schedule.triggers).pipe(
      Effect.mapError((cause) =>
        storeError("create", "storage", "Could not encode Automation triggers", undefined, cause)
      )
    )
    const createdAutomationId = yield* writer
      .transact(
        Effect.gen(function* () {
          const existing = yield* sql<{ readonly task_id: string }>`
          SELECT task_id FROM scheduled_tasks
          WHERE idempotency_scope = 'global' AND idempotency_key = ${valid.idempotency_key}
          ORDER BY created_at, task_id
          LIMIT 1
        `
          if (existing[0] !== undefined) {
            return existing[0].task_id
          }
          const recordVersions = yield* captureMutationVersions(sql, {
            domain: "automation",
            id: automationId,
            identity: source
          })
          const recordChat = yield* captureMutationVersions(sql, {
            domain: "session",
            id: ownChatId,
            identity: source
          })
          const threadId = chat.kind === AUTOMATION_CHAT_CHOICE.yours ? chat.session_id : ownChatId
          if (chat.kind === AUTOMATION_CHAT_CHOICE.yours)
            yield* requireUserChat(sql, chat.session_id, "create")
          const instructionRevisionId = yield* prepareInstructionRevision(sql, {
            automationId,
            instruction: {
              prompt: valid.prompt,
              model,
              context_mode: historyContextMode(valid.history),
              triggers: triggersJson,
              thread_id: threadId,
              cooldown_minutes: cooldownMinutesOf(valid.cooldown)
            },
            previousRevisionId: null,
            promptAuthor: promptWriter,
            source,
            toolName: AUTOMATION_WRITE_TOOL.create,
            writtenAt: timestamp
          })
          const insertAutomation = sql`
          INSERT INTO scheduled_tasks (
            task_id, automation_ref, name, description, description_source,
            prompt, model, context_mode, triggers, trigger_last_id, enabled, created_at, last_run_at,
            next_run_at, last_result, auto_approve, handler,
            builtin, cooldown_minutes, thread_id, idempotency_key, idempotency_scope,
            tool_scope, triggers_source, purpose, prompt_author, instruction_revision_id
          ) VALUES (
            ${automationId}, ${namedPublicRef(valid.name, automationId)}, ${valid.name},
            ${description.text}, ${description.source},
            ${valid.prompt}, ${model}, ${historyContextMode(valid.history)}, ${triggersJson},
            ${written.lastId}, ${enabled ? 1 : 0}, ${timestamp}, NULL, ${nextRun === null ? null : iso(nextRun)},
            NULL, 0, NULL, 0, ${cooldownMinutesOf(valid.cooldown)},
            ${threadId},
            ${valid.idempotency_key}, 'global', 'all', 'manual', 'user_automation', ${promptWriter},
            ${instructionRevisionId}
          )
        `
          if (
            chat.kind === AUTOMATION_CHAT_CHOICE.yours &&
            valid.history === AUTOMATION_HISTORY.chat
          ) {
            yield* insertAutomation
          } else {
            yield* insertOwnChat({
              sql,
              sessionEvents,
              automationId,
              sessionId: ownChatId,
              name: valid.name,
              model,
              approvalMode: valid.approval_mode,
              startedAt: timestamp,
              complete: insertAutomation
            })
          }
          yield* recordVersions
          yield* recordChat
          return automationId
        })
      )
      .pipe(
        Effect.mapError((cause) =>
          cause instanceof AutomationStoreError
            ? cause
            : storeError("create", "storage", "Could not create Automation", undefined, cause)
        )
      )
    const created = yield* get(createdAutomationId)
    return (
      created ??
      (yield* storeError(
        "create",
        "corrupt",
        "Created Automation could not be loaded",
        createdAutomationId
      ))
    )
  })
  return create
}

const ForkSourceSchema = Schema.Union([
  Schema.Struct({
    source: Schema.Literal(AUTOMATION_OCCURRENCE.event),
    event_type: Schema.Literal(AUTOMATION_EVENT_TYPE.chat_quiet),
    context: Schema.Struct({
      chat: Schema.Struct({ session_id: Schema.NonEmptyString })
    })
  }),
  Schema.Struct({
    source: Schema.Literal(AUTOMATION_OCCURRENCE.count),
    session_id: Schema.NonEmptyString
  })
])

const forkSource = (run: {
  readonly trigger_json: string | null
  readonly purpose: string
  readonly thread_id: string | null
}) => {
  if (isUserAutomationPurpose(run.purpose)) return run.thread_id ?? undefined
  const trigger = Schema.decodeUnknownOption(Schema.fromJsonString(ForkSourceSchema))(
    run.trigger_json ?? ""
  )
  if (Option.isNone(trigger)) return undefined
  return trigger.value.source === AUTOMATION_OCCURRENCE.count
    ? trigger.value.session_id
    : trigger.value.context.chat.session_id
}

const makeForkSessions = ({ writer }: Pick<AutomationStoreDeps, "writer">) => {
  const sql = writer.sql
  const prepareForkSession = Effect.fn("SqliteAutomationStore.prepareForkSession")(function* (
    lease: AutomationJobLeaseRef
  ) {
    const parsed = parseLease(lease)
    const forkId = `fork:${lease.payload.automationRunId}`
    return yield* writer
      .transact(
        Effect.gen(function* () {
          const runs = yield* sql<{
            readonly trigger_json: string | null
            readonly purpose: string
            readonly thread_id: string | null
          }>`
            SELECT r.trigger_json, task.purpose, task.thread_id FROM automation_runs AS r
            JOIN scheduled_tasks AS task ON task.task_id = r.task_id
            WHERE r.id = ${parsed.runId} AND r.task_id = ${lease.payload.automationId}
              AND r.status = 'running' AND r.claim_count = ${parsed.claimAttempt}
              AND EXISTS (
                SELECT 1 FROM automation_event_queue AS q
                WHERE q.id = ${parsed.queueId} AND q.task_id = r.task_id AND q.claimed_at IS NOT NULL
                  AND q.lease_expires_at > ${iso(yield* Clock.currentTimeMillis)}
                  AND json_extract(q.context, '$.automation_run_id') = r.id
              )
          `
          const run = runs[0]
          if (run === undefined) {
            return yield* storeError(
              "prepare_run_session",
              "conflict",
              "The lease is no longer current, so no fork was prepared",
              lease.payload.automationId
            )
          }
          const sourceId = forkSource(run)
          if (sourceId === undefined) return null
          const childId = `${sourceId}::f${lease.payload.automationRunId}`
          const existing = yield* sql<{ readonly session_id: string }>`
            SELECT session_id FROM sessions WHERE session_id = ${childId}
          `
          const fork = { sessionId: childId, sourceSessionId: sourceId }
          if (existing[0] !== undefined) return fork
          const sources = yield* sql<{
            readonly public_ref: string
            readonly space_id: string | null
            readonly model: string | null
            readonly last_message_id: string | null
            readonly last_seq: number | null
          }>`
            SELECT s.public_ref, s.space_id,
                   COALESCE(s.chat_model, (SELECT model_id FROM chat_runs WHERE session_id = s.session_id
                     ORDER BY started_at DESC LIMIT 1)) AS model,
                   (SELECT message_id FROM session_messages WHERE session_id = s.session_id
                     ORDER BY seq DESC LIMIT 1) AS last_message_id,
                   (SELECT MAX(seq) FROM session_messages WHERE session_id = s.session_id) AS last_seq
            FROM sessions AS s
            WHERE s.session_id = ${sourceId} AND s.archived_at IS NULL
          `
          const source = sources[0]
          if (source === undefined || source.last_message_id === null || source.last_seq === null) {
            return null
          }
          const timestamp = iso(yield* Clock.currentTimeMillis)
          yield* insertSession({
            sql,
            session: {
              type: "chat",
              sessionId: childId,
              publicRef: friendlySessionRef(childId),
              startedAt: timestamp,
              name: null,
              metadata: JSON.stringify({
                fork_origin: yield* makeSessionForkOrigin({
                  sourceSessionId: sourceId,
                  sourceSessionRef: source.public_ref,
                  throughSequence: source.last_seq,
                  sourceMessageId: source.last_message_id,
                  createdAt: timestamp
                })
              }),
              spaceId: source.space_id,
              chatModel: source.model,
              originAutomationId: lease.payload.automationId,
              parent: { sessionId: sourceId, messageId: source.last_message_id }
            },
            lifecycle: { kind: "silent", reason: "run_session" }
          })
          const history = yield* loadActiveMessages(sql, sourceId, "fork_session")
          const forked = yield* prepareForkContext({
            history,
            parentSessionId: sourceId,
            forkId,
            closeOpenCall: () =>
              "This call belongs to the chat this one was forked from; its result is not available here.",
            timestamp,
            operation: "fork_session",
            presentation: "inherited"
          })
          const [first] = forked
          if (first !== undefined) {
            yield* appendMessagesInTransaction(
              sql,
              childId,
              forked,
              timestamp,
              "fork_session",
              first.message_id
            )
          }
          return fork
        })
      )
      .pipe(
        Effect.mapError((cause) =>
          cause instanceof AutomationStoreError
            ? cause
            : storeError(
                "prepare_run_session",
                "storage",
                "Could not prepare the fork Session",
                lease.payload.automationId,
                cause
              )
        )
      )
  })
  return { prepareForkSession }
}

interface EventScreens {
  readonly recordEventScreen: (input: {
    readonly lease: { readonly id: string; readonly token: string }
    readonly screen: AutomationEventScreen
    readonly now: number
  }) => Effect.Effect<AutomationEventScreenOutcome, AutomationStoreError>
}

const makeEventScreens = (
  deps: Pick<AutomationStoreDeps, "writer" | "sessionEvents" | "rules">
): EventScreens => {
  const { writer } = deps
  const sql = writer.sql
  const { loadFenced } = makeFencedOccurrences(deps)
  const recordEventScreen = Effect.fn("SqliteAutomationStore.recordEventScreen")(function* (input: {
    readonly lease: { readonly id: string; readonly token: string }
    readonly screen: AutomationEventScreen
    readonly now: number
  }) {
    return yield* writer
      .transact(
        Effect.gen(function* () {
          const fenced = yield* loadFenced(input.lease, "record_skips", input.now)
          const batch = eventBatchOf(fenced.context)
          const [first, ...later] = input.screen.skipped
          if (batch === undefined || first === undefined)
            return yield* storeError(
              "record_skips",
              "invalid",
              "Only a screened event wake records skips",
              fenced.queue.task_id
            )
          const ran = screenedBatch(batch, new Set(input.screen.passed), eventKeyOf)
          const allSkipped = ran === undefined
          const recorded = allSkipped ? later : input.screen.skipped
          const byKey = new Map(batch.events.map((event) => [eventKeyOf(event), event]))
          for (const skipped of recorded) {
            const event = byKey.get(skipped.key)
            if (event !== undefined)
              yield* insertSkip(
                sql,
                fenced.parsed.runId,
                skipped.key,
                event,
                skipped.skip,
                input.now
              )
          }
          const settled = batch.events.find((event) => eventKeyOf(event) === first.key)
          const screened =
            ran ??
            (settled === undefined
              ? undefined
              : ({ events: [settled], overflow: [], omitted: batch.omitted } satisfies EventBatch))
          if (screened === undefined)
            return yield* storeError(
              "record_skips",
              "invalid",
              "A screened event wake kept no event",
              fenced.queue.task_id
            )
          const { run_only_if: _top, ...context } = fenced.context
          const triggerContext = renderEvents(
            screened,
            textOptions(
              fenced.context,
              input.now,
              fenced.owner === undefined ? null : claimedWork(fenced.owner).cooldownMinutes
            )
          )
          const encoded = yield* encodeQueueContext(
            {
              ...context,
              event_batch: screened,
              trigger_context: triggerContext
            },
            "record_skips",
            fenced.queue.task_id
          )
          yield* sql`UPDATE automation_event_queue SET context = ${encoded} WHERE id = ${fenced.parsed.queueId}`
          return allSkipped
            ? ({ kind: AUTOMATION_EVENT_SCREEN_KIND.skip, skip: first.skip } as const)
            : ({
                kind: AUTOMATION_EVENT_SCREEN_KIND.run,
                triggerContext,
                itemIds: eventItemIds(screened)
              } as const)
        })
      )
      .pipe(
        Effect.mapError((cause) =>
          cause instanceof AutomationStoreError
            ? cause
            : storeError(
                "record_skips",
                "storage",
                "Could not record the skipped events",
                undefined,
                cause
              )
        )
      )
  })
  return { recordEventScreen }
}

const insertSkip = Effect.fn("AutomationEventBatch.insertSkip")(function* (
  sql: SqlClient.SqlClient,
  runId: number,
  key: string,
  event: BatchedEvent,
  skip: StoredAutomationRunSkip,
  now: number
) {
  const at = iso(now)
  const inserted = yield* sql<{ readonly id: number }>`INSERT INTO automation_runs (
      task_id, automation_ref, started_at, status, origin, item_id, task_generation, purpose,
      handler, context_mode, trigger_json, claim_count, instruction_revision_id
    )
    SELECT task_id, automation_ref, ${at}, 'running',
      json_set(origin, '$.occurrence_id', json_extract(origin, '$.occurrence_id') || '#' || ${key}),
      item_id, task_generation, purpose, handler, context_mode,
      ${JSON.stringify(eventCauseOf(event))}, 0, instruction_revision_id
    FROM automation_runs WHERE id = ${runId}
    RETURNING id`
  const entry = inserted[0]
  if (entry === undefined) return
  yield* endAutomationRun(sql, {
    id: entry.id,
    ...skipEnd(skip),
    endedAt: at,
    error: null,
    chatRunId: null,
    chatSessionId: null,
    skip
  })
})

const shownOwner = (owner: WorkOwner, holdStartedAt: string | null) => {
  switch (owner.kind) {
    case JOB_SUBJECT_KIND.automation:
      return {
        automation_ref: owner.authored.ref,
        name: owner.authored.name,
        enabled: owner.state.enabled ? 1 : 0,
        held_by_worker_since: owner.state.heldSince,
        session_id: owner.authored.chatId
      }
    case JOB_SUBJECT_KIND.task:
      return {
        automation_ref: internalRef(owner.key),
        name: owner.text,
        enabled: owner.stands ? 1 : 0,
        held_by_worker_since: holdStartedAt,
        session_id: owner.chatId
      }
  }
}

const makeAutomationDiagnostics = ({
  writer,
  reader
}: Pick<PersistenceDeps, "writer" | "reader">) =>
  Effect.fn("SqliteAutomationStore.diagnostics")(function* (automationRef?: string) {
    const now = DateTime.formatIso(yield* DateTime.now)
    const sql = reader
    return yield* writer
      .snapshot(
        Effect.gen(function* () {
          if (automationRef !== undefined) {
            const found = yield* sql`SELECT 1 FROM scheduled_tasks
              WHERE automation_ref = ${automationRef} AND purpose IN ('user_automation', 'system')`
            if (found.length === 0)
              return yield* new AutomationStoreError({
                operation: "diagnostics",
                reason: "not_found",
                message: "Automation no longer exists"
              })
          }
          const counts = yield* sql<AutomationDiagnostics["queue_counts"]>`SELECT
      count(*) AS total,
      coalesce(sum(claimed_at IS NOT NULL AND lease_expires_at > ${now}), 0) AS leased,
      coalesce(sum(claimed_at IS NOT NULL AND (lease_expires_at IS NULL OR lease_expires_at <= ${now})), 0) AS expired,
      coalesce(sum(claimed_at IS NULL), 0) AS unclaimed,
      coalesce(sum(claimed_at IS NULL AND next_attempt_at > ${now}), 0) AS deferred
      FROM automation_event_queue`
          const queued = yield* sql<
            Omit<
              QueueRow,
              "automation_ref" | "name" | "enabled" | "held_by_worker_since" | "session_id"
            > & { readonly owner: string | null; readonly hold_started_at: string | null }
          >`SELECT
      q.id AS queue_id, q.task_id, q.owner, q.hold_started_at, q.source,
      q.created_at, q.claimed_at, q.lease_expires_at, q.next_attempt_at, q.attempt_count,
      q.last_error, r.chat_run_id, c.status AS chat_status,
      (SELECT active.status FROM chat_runs active WHERE active.session_id = q.chat_id
        AND active.status IN ${activeRunStatusList} ORDER BY active.started_at DESC LIMIT 1) AS destination_chat_status,
      (q.item_id IS NOT NULL AND ${hasPendingTaskQuestion(sql, sql`q.item_id`)}) AS pending_task_question
      FROM (SELECT owned.*, json_extract(owned.owner, '$.itemId') AS item_id,
          coalesce(json_extract(owned.owner, '$.authored.chatId'),
            json_extract(owned.owner, '$.chatId')) AS chat_id,
          json_extract(owned.owner, '$.authored.ref') AS automation_ref
        FROM (SELECT queue.id, queue.task_id, queue.source, queue.context, queue.created_at,
            queue.claimed_at, queue.hold_started_at, queue.lease_expires_at, queue.next_attempt_at,
            queue.attempt_count, queue.last_error, ${ownerJson(sql)} AS owner
          FROM automation_event_queue AS queue ${ownerJoin(sql)} WHERE ${hasOwner(sql)}) AS owned
        ) AS q
      LEFT JOIN automation_runs r ON r.id = json_extract(q.context, '$.automation_run_id') AND r.task_id = q.task_id
      LEFT JOIN chat_runs c ON c.run_id = r.chat_run_id
      ORDER BY (q.automation_ref = ${automationRef ?? null}) DESC,
        (q.claimed_at IS NOT NULL) DESC, q.created_at, q.id
      LIMIT 51`
          const queue = yield* Effect.forEach(
            queued,
            ({ owner: stored, hold_started_at: holdStartedAt, ...row }) =>
              decodeOwner({ task_id: row.task_id, owner: stored }, "diagnostics").pipe(
                Effect.flatMap((owner) =>
                  owner === undefined
                    ? Effect.fail(
                        new AutomationStoreError({
                          operation: "diagnostics",
                          reason: "corrupt",
                          message: "Automation job has no owner"
                        })
                      )
                    : Effect.succeed({
                        ...row,
                        ...shownOwner(owner, holdStartedAt)
                      } satisfies QueueRow)
                )
              )
          )
          const schedules =
            yield* sql<ScheduleRow>`SELECT t.task_id, t.automation_ref, t.name, t.enabled,
      t.next_run_at, ${jobHeldSince(sql, "t")} AS held_by_worker_since, t.last_run_at, t.cooldown_minutes, t.thread_id AS session_id,
      (SELECT c.status FROM chat_runs c WHERE c.session_id = t.thread_id
        AND c.status IN ${activeRunStatusList} ORDER BY c.started_at DESC LIMIT 1) AS active_chat_status
      FROM scheduled_tasks t
      WHERE t.purpose IN ('user_automation', 'system')
        AND (t.automation_ref = ${automationRef ?? null}
          OR (t.enabled = 1 AND t.next_run_at <= ${now}))
      ORDER BY (t.automation_ref = ${automationRef ?? null}) DESC, t.next_run_at, t.task_id
      LIMIT 21`
          const queueCounts = counts[0]
          if (queueCounts === undefined)
            return yield* new AutomationStoreError({
              operation: "diagnostics",
              reason: "storage",
              message: "Automation queue counts returned no row"
            })
          return {
            observed_at: now,
            selected_automation_ref: automationRef ?? null,
            queue_counts: queueCounts,
            queue: queue.slice(0, 50),
            queue_has_more: queue.length > 50,
            schedules: schedules.slice(0, 20),
            schedules_has_more: schedules.length > 20
          }
        })
      )
      .pipe(
        Effect.mapError((cause) =>
          cause instanceof AutomationStoreError
            ? cause
            : new AutomationStoreError({
                operation: "diagnostics",
                reason: "storage",
                message: "Could not read automation diagnostics",
                cause
              })
        )
      )
  })

const KEPT_TASK_EVENTS = [
  "created",
  "done",
  "failed",
  "stalled",
  "blocked",
  "on_hold",
  "unblocked",
  "cancelled"
] as const

const makeDayActivity = ({ reader }: Pick<PersistenceDeps, "reader">) => {
  const sql = reader
  const read: DayActivity["Service"]["read"] = Effect.fn("DayActivity.read")(
    function* ({ start, end }) {
      const taskEvents = yield* sql<{
        readonly item_id: string
        readonly title: string
        readonly space_name: string | null
        readonly event_type: string
        readonly created_at: string
        readonly summary: string | null
      }>`
        SELECT event.item_id, task.text AS title, space.name AS space_name, event.event_type,
          event.created_at, COALESCE(event.result_summary, event.summary) AS summary
        FROM space_task_events AS event
        JOIN space_tasks AS task ON task.item_id = event.item_id
        LEFT JOIN spaces AS space ON space.space_id = task.space_id
        WHERE event.created_at >= ${start} AND event.created_at < ${end}
          AND event.event_type IN ${sql.in(KEPT_TASK_EVENTS)}
        ORDER BY event.created_at, event.event_id`
      const items = yield* sql<{
        readonly item_id: string
        readonly source: string
        readonly received_at: string
        readonly sender: string | null
        readonly title: string
        readonly snippet: string
        readonly sent_by_owner: number
      }>`
        SELECT MIN(item.item_id) AS item_id, item.source, MIN(item.received_at) AS received_at,
          item.sender, item.title, item.snippet,
          MAX(COALESCE(json_extract(item.detail, '$.sent_by_owner'), 0)) AS sent_by_owner
        FROM connection_items AS item
        WHERE julianday(item.received_at) >= julianday(${start})
          AND julianday(item.received_at) < julianday(${end})
        GROUP BY item.source, item.title, item.sender, substr(item.received_at, 1, 16)
        ORDER BY received_at, item_id`
      return {
        taskEvents: taskEvents.map((row) => ({
          itemId: row.item_id,
          title: row.title,
          spaceName: row.space_name ?? undefined,
          type: row.event_type,
          at: row.created_at,
          summary: row.summary ?? undefined
        })),
        items: items.map((row) => ({
          itemId: row.item_id,
          source: row.source,
          receivedAt: row.received_at,
          sender: row.sender ?? undefined,
          title: row.title,
          snippet: row.snippet,
          sentByOwner: row.sent_by_owner === 1
        }))
      }
    },
    Effect.mapError((cause) => new Error("Could not read the day's Tasks and items", { cause }))
  )
  return DayActivity.of({ read })
}

const makeAutomationCatalogEdits = ({
  writer,
  sessionEvents,
  rules
}: Pick<AutomationStoreDeps, "writer" | "sessionEvents" | "rules">) => {
  const sql = writer.sql
  const { findAutomationRow } = makeAutomationRowReads({ writer, rules })

  const chosenThread = makeChosenThread({ sql, sessionEvents })
  const create = makeAutomationCreate({ writer, sessionEvents, rules })
  const update = makeAutomationUpdate({ writer, sessionEvents, rules, chosenThread })
  const resetSystemSetting = Effect.fn("SqliteAutomationStore.resetSystemSetting")(function* (
    automationId: string,
    setting: SystemAutomationSetting
  ) {
    const validAutomationId = yield* automationIdEffect(automationId, "update")
    const row = yield* findAutomationRow(validAutomationId, "update")
    if (row === null) return null
    if (row.purpose !== JOB_PURPOSE.system) {
      return yield* storeError(
        "update",
        "invalid",
        "Only a system Automation has defaults to reset",
        validAutomationId
      )
    }
    const spec = yield* systemSpecOf(rules, row, "update")
    const resetTo = (change: AutomationChange) =>
      update(validAutomationId, { changes: [change] }, "agent")
    if (!systemSettable(spec).includes(setting))
      return yield* storeError(
        "update",
        "invalid",
        `This system Automation has no ${setting} to reset. It accepts only ${systemSettable(spec).join(", ")}.`,
        validAutomationId
      )
    switch (setting) {
      case SYSTEM_AUTOMATION_SETTING.triggers:
        return yield* resetTo({ kind: "triggers", triggers: defaultTriggerInputs(spec.triggers) })
      case SYSTEM_AUTOMATION_SETTING.model:
        return yield* resetTo({ kind: "model", model: { kind: "inherited" } })
      case SYSTEM_AUTOMATION_SETTING.prompt:
        return yield* resetTo({ kind: "prompt", prompt: spec.prompt })
      case SYSTEM_AUTOMATION_SETTING.enabled:
        return yield* resetTo({ kind: "enabled", enabled: spec.enabled })
    }
  })

  return { create, update, resetSystemSetting }
}

const handlerToolContent = Effect.fn("AutomationHandlerTool.content")(function* (
  sql: SqlClient.SqlClient,
  input: { readonly runId: string; readonly tool: HandlerToolName }
) {
  const rows = yield* sql<{ readonly result_json: string }>`
    SELECT result_json FROM tool_calls
    WHERE run_id = ${input.runId} AND tool_name = ${input.tool} AND status = 'completed'
      AND COALESCE(json_extract(result_json, '$.is_error'), 0) = 0
    ORDER BY ended_at DESC, tool_call_id DESC
    LIMIT 1`
  const row = rows[0]
  if (row === undefined) return undefined
  return (yield* loadFullResult(row.result_json)).content
})

const makeHandlerToolResults = ({ writer }: Pick<AutomationStoreDeps, "writer">) => ({
  handlerToolResult: (input: { readonly runId: string; readonly tool: HandlerToolName }) =>
    writer
      .withToolResults(handlerToolContent(writer.sql, input))
      .pipe(
        Effect.mapError((cause) =>
          storeError(
            "observe_chat_run",
            cause._tag === STORED_TOOL_RESULT_ERROR_TAG &&
              cause.reason === STORED_TOOL_RESULT_REASON.corrupt
              ? "corrupt"
              : "storage",
            "Could not read the run's result",
            undefined,
            cause
          )
        )
      )
})

export const makeAutomationStores = (
  deps: AutomationStoreDeps
): {
  readonly catalog: AutomationCatalog["Service"]
  readonly queue: AutomationQueue["Service"]
  readonly triggers: AutomationTriggers["Service"]
  readonly wikiOutbox: WikiEventOutbox["Service"]
  readonly dayActivity: DayActivity["Service"]
  readonly handlerItems: AutomationHandlerItems["Service"]
} => {
  const { writer, reader, sessionEvents, rules } = deps
  const { triggers, outbox } = makeAutomationTriggerFeed(deps)
  const catalog = AutomationCatalog.of({
    history: recordedHistoryReader(deps, "automation"),
    diagnostics: makeAutomationDiagnostics({ writer, reader }),
    get: makeAutomationRowReads(deps).get,
    ...makeAutomationCatalog(deps),
    ...makeAutomationCatalogEdits(deps),
    seedSystemAutomations: (specs) => seedSystemAutomations({ writer, sessionEvents, rules, specs })
  })
  return {
    catalog,
    queue: AutomationQueue.of({
      ...makeAutomationRunRequests(deps),
      ...makeHandlerToolResults(deps),
      setFollowup: makeAutomationFollowup(deps),
      runEvents: makeRunEvents(deps),
      ...makeForkSessions(deps),
      ...makeOwnChats(deps),
      ...makeEventScreens(deps),
      jobs: makeAutomationJobs(deps)
    }),
    triggers,
    wikiOutbox: outbox,
    dayActivity: makeDayActivity({ reader }),
    handlerItems: makeHandlerItems({ writer, rules, sessionEvents })
  }
}
