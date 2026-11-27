import type {
  Automation,
  AutomationContextMode,
  AutomationFields,
  AutomationToolScope,
  AutomationWaitingOn,
  SystemAutomation,
  SystemAutomationChat,
  UserAutomation
} from "@arden-hq/protocol/automations"
import type { JobLeaseRef } from "@arden-hq/jobs"
import type { Row } from "effect/unstable/sql/SqlConnection"
import type { SqlClient, Statement } from "effect/unstable/sql"
import {
  AutomationSchema,
  AutomationToolScopeSchema,
  SystemAutomationChatSchema
} from "@arden-hq/protocol/effect/automations"
import { Clock, Effect, Schema } from "effect"
import { isActiveRunStatus, RUN_STATUS } from "@arden-hq/protocol/runs"

import type { AutomationRules } from "../automations/model.js"
import type { SessionLifecycleEvents } from "../sessions/events.js"
import { AUTOMATION_BLOCKED_KIND, isAutomationBlockedKind } from "../automations/queue.js"
import { AutomationHandlerItems } from "../automations/handler-items.js"
import { AutomationStoreError } from "../automations/store.js"
import { AutomationTriggersSchema } from "./automation-trigger-arming.js"
import {
  HANDLER_ITEM_KIND,
  HANDLER_ITEM_PHASE,
  type HandlerItem,
  handlerItemClientId,
  type HandlerItemData,
  type HandlerItemInput,
  HandlerItemInputSchema,
  type HandlerItemRef,
  HandlerItemRefSchema,
  HandlerItemSchema,
  MAX_HANDLER_ITEM_ATTEMPTS
} from "../automations/handler-item.js"
import { JOB_PURPOSE } from "../job-classification.js"
import {
  automationIdEffect,
  type AutomationRow,
  countsAsRun,
  DESCRIPTION_SOURCE,
  hasOwner,
  openRunSince,
  ownerJoin,
  type QueueContext,
  QueueContextSchema,
  skipCorrupt,
  storeError,
  type StoreOperation,
  systemSpecOf
} from "./automation-rows.js"
import { causingAutomation } from "./run-cause.js"
import { changedSystemSettings, systemSettable } from "../automations/system-settings.js"
import { decodeJson, encodeJson } from "./json.js"
import { endStreak, givesUp, giveUpReason, ITEM_GIVE_UP } from "./automation-auto-pause.js"
import { freshRow, parseLease } from "./automation-enqueue.js"
import { inArdenWords } from "../restart-notice.js"
import { iso } from "../../runtime/clock.js"
import { nextId, type PersistenceDeps, type Writer } from "./deps.js"
import { oldConditions } from "../automations/event-words.js"
import { outcomeSql, shownRunStatus } from "./automation-run-outcome.js"
import { pendingDecisionCards } from "./run-question-read.js"
import { recordAutomationEvent } from "./notices.js"

const failure = (message: string, cause?: unknown) =>
  new AutomationStoreError({
    operation: "handler_item",
    reason: "conflict",
    message,
    ...(cause === undefined ? {} : { cause })
  })

const load = Effect.fn("HandlerItem.load")(function* (
  sql: SqlClient.SqlClient,
  lease: JobLeaseRef
) {
  const parsed = parseLease(lease)
  const rows = yield* sql<{ readonly context: string; readonly handler: string | null }>`
    SELECT queue.context, task.handler FROM automation_event_queue AS queue
    ${ownerJoin(sql)}
    JOIN automation_runs AS run ON run.id = ${parsed.runId} AND run.task_id = queue.task_id
    WHERE queue.id = ${parsed.queueId} AND queue.claimed_at IS NOT NULL
      AND run.claim_count = ${parsed.claimAttempt}
      AND queue.lease_expires_at > ${iso(yield* Clock.currentTimeMillis)} AND run.status = 'running'
      AND json_extract(queue.context, '$.automation_run_id') = run.id
      AND ${hasOwner(sql)}`
  const row = rows[0]
  if (!row) return yield* failure("The handler lease is no longer current")
  return {
    ...parsed,
    handler: row.handler,
    context: yield* decodeJson(QueueContextSchema, row.context)
  }
})

const save = Effect.fn("HandlerItem.save")(function* (
  sql: SqlClient.SqlClient,
  current: { readonly queueId: number; readonly context: QueueContext },
  item: HandlerItem
) {
  const encoded = yield* encodeJson(QueueContextSchema, { ...current.context, handler_item: item })
  yield* sql`UPDATE automation_event_queue SET context = ${encoded} WHERE id = ${current.queueId}`
  return item
})
type HandlerTransition = "settle" | "retry"

const blockedReport = (kind: string | null, reason: string | null) => {
  if (!isAutomationBlockedKind(kind)) return undefined
  const trimmed = reason?.trim()
  return { kind, reason: trimmed === undefined || trimmed === "" ? "No reason given." : trimmed }
}

const streakItem = (data: HandlerItemData): string =>
  data.kind === HANDLER_ITEM_KIND.memory
    ? JSON.stringify([data.batch.identity.sessionId, data.batch.identity.start])
    : String(data.kind === HANDLER_ITEM_KIND.daily ? data.date : data.processedHead)

export const makeHandlerItems = ({
  writer,
  rules,
  sessionEvents
}: {
  readonly writer: Writer
  readonly rules: Pick<AutomationRules["Service"], "itemOwner">
  readonly sessionEvents: SessionLifecycleEvents["Service"]
}): AutomationHandlerItems["Service"] => {
  const sql = writer.sql
  const prepareHandlerItem: AutomationHandlerItems["Service"]["prepareHandlerItem"] = Effect.fn(
    "HandlerItem.prepare"
  )(
    function* (lease, input) {
      const valid = yield* Schema.decodeUnknownEffect(HandlerItemInputSchema)(input)
      return yield* writer.transact(
        Effect.gen(function* () {
          const current = yield* load(sql, lease)
          if (current.handler !== rules.itemOwner(valid.data.kind))
            return yield* failure("The handler does not own this item kind")
          if (current.context.handler_item?.phase === HANDLER_ITEM_PHASE.pending)
            return current.context.handler_item
          return yield* save(sql, current, {
            id: yield* nextId,
            attempt: 1,
            phase: "pending",
            runId: null,
            reviewed: current.context.handler_item?.reviewed ?? 0,
            skipped: current.context.handler_item?.skipped ?? 0,
            previousRunId:
              current.context.handler_item?.runId ??
              current.context.handler_item?.previousRunId ??
              null,
            input: valid
          })
        })
      )
    },
    Effect.mapError((cause) =>
      cause instanceof AutomationStoreError
        ? cause
        : failure("Could not prepare handler input", cause)
    )
  )

  const transition = (kind: HandlerTransition) =>
    Effect.fn("HandlerItem.transition")(
      function* (lease: JobLeaseRef, ref: HandlerItemRef) {
        const valid = yield* Schema.decodeUnknownEffect(HandlerItemRefSchema)(ref)
        return yield* writer.transact(
          Effect.gen(function* () {
            const current = yield* load(sql, lease)
            const item = current.context.handler_item
            if (!item || item.id !== valid.id) return yield* failure("The handler item changed")
            if (kind === "retry" && item.attempt === valid.attempt + 1) return item
            if (item.attempt !== valid.attempt || item.runId === null)
              return yield* failure("The handler execution changed")
            if (kind === "settle" && item.phase === HANDLER_ITEM_PHASE.settled) return item
            if (item.phase !== HANDLER_ITEM_PHASE.pending)
              return yield* failure("The handler item already settled")
            const observed = yield* sql<{
              readonly status: string
              readonly blocked_kind: string | null
              readonly blocked_reason: string | null
              readonly detail: string | null
            }>`
        SELECT run.status, json_extract(sidecar.evidence_json, '$.automation_outcome.kind') AS blocked_kind,
          json_extract(sidecar.evidence_json, '$.automation_outcome.reason') AS blocked_reason,
          COALESCE(json_extract(sidecar.evidence_json, '$.automation_outcome.reason'), run.error_message, run.stop_reason) AS detail
        FROM chat_runs AS run LEFT JOIN run_sidecars AS sidecar ON sidecar.run_id = run.run_id
        WHERE run.run_id = ${item.runId} AND run.session_id = ${item.input.sessionId}`
            const run = observed[0]
            if (!run || isActiveRunStatus(run.status))
              return yield* failure("The handler Run has not finished")
            if (run.status === RUN_STATUS.cancelled)
              return yield* failure("Cancelled handler work cannot retry or consume evidence")
            if (kind === "settle") {
              const completed = run.status === RUN_STATUS.completed
              const blocked = completed
                ? blockedReport(run.blocked_kind, run.blocked_reason)
                : undefined
              if (blocked !== undefined)
                return yield* save(sql, current, {
                  ...item,
                  phase: "settled",
                  runId: item.runId,
                  failure: null,
                  blocked
                })
              return yield* save(sql, current, {
                ...item,
                phase: "settled",
                runId: item.runId,
                reviewed: item.reviewed + (completed ? 1 : 0),
                skipped: item.skipped + (completed ? 0 : 1),
                failure: completed ? null : (run.detail ?? `Handler Run ${run.status}`)
              })
            }
            if (
              run.status === RUN_STATUS.completed &&
              run.blocked_kind !== AUTOMATION_BLOCKED_KIND.transient
            )
              return yield* failure("Completed handler work cannot be retried")
            if (item.attempt >= MAX_HANDLER_ITEM_ATTEMPTS)
              return yield* failure("Handler execution attempts are exhausted")
            return yield* save(sql, current, {
              ...item,
              attempt: item.attempt + 1,
              phase: "pending",
              previousRunId: item.runId,
              runId: null
            })
          })
        )
      },
      Effect.mapError((cause) =>
        cause instanceof AutomationStoreError
          ? cause
          : failure("Could not checkpoint handler work", cause)
      )
    )

  const giveUp: AutomationHandlerItems["Service"]["giveUp"] = Effect.fn("HandlerItem.giveUp")(
    function* (lease, runId, tell) {
      const { runId: attemptId } = parseLease(lease)
      const automationId = lease.payload.automationId
      const data = (yield* load(sql, lease)).context.handler_item?.input.data
      const cause = yield* givesUp(sql, {
        automationId,
        attemptId,
        chatRunId: runId,
        item: data === undefined ? null : streakItem(data)
      })
      if (cause === undefined) return undefined
      const text = yield* tell({ then: ITEM_GIVE_UP[cause.kind], reason: giveUpReason(cause) })
      yield* writer.transact(
        Effect.andThen(
          endStreak(sql, automationId),
          recordAutomationEvent(sql, {
            sessionEvents,
            automationId,
            attemptId,
            event: "failed",
            text
          })
        )
      )
      return text
    },
    Effect.mapError((cause) =>
      cause instanceof Error ? cause : failure("Could not give up on the handler item", cause)
    )
  )

  return AutomationHandlerItems.of({
    prepareHandlerItem,
    settleHandlerItem: transition("settle"),
    retryHandlerItem: transition("retry"),
    giveUp
  })
}

export const bindHandlerItem = Effect.fn("HandlerItem.bind")(function* (
  sql: SqlClient.SqlClient,
  options: {
    readonly lease: JobLeaseRef
    readonly item?: HandlerItemRef
    readonly runId: string
    readonly sessionId: string
    readonly clientId: string
    readonly name: string
    readonly prompt: string
    readonly itemPrompt: (input: HandlerItemInput) => string
  }
) {
  const current = yield* load(sql, options.lease)
  const item = current.context.handler_item
  if (item === undefined && options.item === undefined) return
  if (
    !item ||
    options.item === undefined ||
    item.phase !== HANDLER_ITEM_PHASE.pending ||
    item.runId !== null ||
    item.id !== options.item.id ||
    item.attempt !== options.item.attempt ||
    item.input.sessionId !== options.sessionId ||
    item.input.name !== options.name ||
    handlerItemClientId(item) !== options.clientId ||
    options.itemPrompt(item.input) !== options.prompt
  ) {
    return yield* failure("Chat admission does not match the frozen handler item")
  }
  const bound = yield* Schema.decodeUnknownEffect(HandlerItemSchema)({
    ...item,
    runId: options.runId
  })
  yield* save(sql, current, bound)
  if (bound.input.data.kind === HANDLER_ITEM_KIND.memory) {
    const identity = JSON.stringify(bound.input.data.batch.identity)
    yield* sql`UPDATE chat_runs
      SET metadata_json = json_set(metadata_json, '$.memory_capture_batch', json(${identity}))
      WHERE run_id = ${options.runId} AND session_id = ${options.sessionId}`
  }
})

const CONTINUE_CONTEXT: AutomationContextMode = "continue"

const automationChat = (row: AutomationRow) => {
  if (row.thread_id === null) return { kind: "none" as const }
  if (row.thread_origin_automation_id === row.task_id)
    return { kind: "own" as const, session_id: row.thread_id }
  return {
    kind: "yours" as const,
    session_id: row.thread_id,
    own_chat:
      row.own_chat_id === null
        ? { kind: "none" as const }
        : { kind: "chat" as const, session_id: row.own_chat_id }
  }
}

const automationDescription = (row: AutomationRow) => {
  if (row.description === null) return { kind: "none" as const }
  return row.description_source === DESCRIPTION_SOURCE.manual
    ? { kind: "manual" as const, text: row.description }
    : { kind: "generated" as const, text: row.description }
}

const automationActivity = (row: AutomationRow, waitingOn: AutomationWaitingOn | undefined) => {
  if (row.running_since === null) return { kind: "idle" as const }
  return waitingOn === undefined
    ? { kind: "running" as const, since: row.running_since }
    : { kind: "waiting" as const, since: row.running_since, on: waitingOn }
}

const SCOPE_LABELS: Record<AutomationToolScope, string> = {
  read_only: "Read only",
  reports: "Read + save reports",
  browser: "Browser on this Mac",
  all: "All tools",
  space: "Space tools",
  memory_capture: "Memory capture",
  chat_summary: "Chat summary"
}

const lastResultOf = (text: string | null) =>
  text === null ? { kind: "none" as const } : { kind: "text" as const, text }

const systemProjection = Effect.fn("SqliteAutomationStore.systemProjection")(function* (
  rules: Pick<AutomationRules["Service"], "systemSpec">,
  row: AutomationRow,
  common: AutomationFields,
  chat: SystemAutomationChat,
  operation: StoreOperation
) {
  const spec = yield* systemSpecOf(rules, row, operation)
  return {
    ...common,
    kind: "system",
    handler: spec.handler,
    chat,
    manual_run: spec.manualRun,
    settings: {
      default_triggers: spec.triggers,
      settable: systemSettable({ contextMode: row.context_mode, promptEdit: spec.promptEdit }),
      changed: changedSystemSettings(row, spec)
    }
  } satisfies SystemAutomation
})

const projectionOf = Effect.fn("SqliteAutomationStore.projectionOf")(function* (
  rules: Pick<AutomationRules["Service"], "systemSpec">,
  row: AutomationRow,
  common: AutomationFields,
  operation: StoreOperation
) {
  const chat = automationChat(row)
  if (row.purpose === JOB_PURPOSE.system)
    return yield* systemProjection(rules, row, common, chat, operation)
  if (SystemAutomationChatSchema.guards.none(chat))
    return yield* storeError(operation, "corrupt", "Stored Automation is corrupt", row.task_id)
  return {
    ...common,
    kind: "user",
    chat,
    history: row.context_mode === CONTINUE_CONTEXT ? "chat" : "fresh"
  } satisfies UserAutomation
})

export const automationRowSelect = (sql: SqlClient.SqlClient): Statement.Statement<Row> => sql`
  SELECT task_id, automation_ref, name, description, description_source,
         prompt, model, context_mode, triggers, trigger_last_id, enabled, created_at, last_run_at,
         next_run_at, last_result, ${openRunSince(sql, sql`scheduled_tasks.task_id`)} AS running_since,
         auto_approve, handler, builtin, cooldown_minutes, thread_id, tool_scope, triggers_source,
         prompt_author, instruction_revision_id,
         purpose, owner_space_id, owner_task_id,
         (SELECT origin_automation_id FROM sessions WHERE session_id = scheduled_tasks.thread_id)
           AS thread_origin_automation_id,
         -- Its own chat: one lookup in idx_sessions_automation_channel, whose
         -- condition this repeats word for word.
         (SELECT session_id FROM sessions WHERE origin_automation_id = scheduled_tasks.task_id
           AND session_type = 'channel' AND archived_at IS NULL
           ORDER BY started_at DESC LIMIT 1) AS own_chat_id
  FROM scheduled_tasks`

export interface AutomationRowReads {
  readonly project: (
    row: AutomationRow,
    operation: StoreOperation
  ) => Effect.Effect<Automation, AutomationStoreError>
  readonly findAutomationRow: (
    automationId: string,
    operation: StoreOperation
  ) => Effect.Effect<AutomationRow | null, AutomationStoreError>
  readonly get: (automationId: string) => Effect.Effect<Automation | null, AutomationStoreError>
}

export const makeAutomationRowReads = ({
  writer,
  rules
}: Pick<PersistenceDeps, "writer"> & {
  readonly rules: Pick<AutomationRules["Service"], "systemSpec">
}): AutomationRowReads => {
  const sql = writer.sql
  const project = Effect.fn("SqliteAutomationStore.project")(function* (
    row: AutomationRow,
    operation: StoreOperation
  ) {
    const triggers = yield* decodeJson(AutomationTriggersSchema, row.triggers).pipe(
      Effect.mapError((cause) =>
        storeError(
          operation,
          "corrupt",
          "Stored Automation triggers are corrupt",
          row.task_id,
          cause
        )
      )
    )
    const statusRows = yield* sql<{ readonly id: number; readonly outcome: string | null }>`
      SELECT run.id, ${outcomeSql(sql, sql`run`)} AS outcome FROM automation_runs AS run
      WHERE run.task_id = ${row.task_id} AND ${countsAsRun(sql, sql`run`)}
      ORDER BY run.id DESC
      LIMIT 7
    `.pipe(
      Effect.mapError((cause) =>
        storeError(
          operation,
          "storage",
          "Could not load recent Automation outcomes",
          row.task_id,
          cause
        )
      )
    )
    const recentStatuses = yield* skipCorrupt({
      rows: statusRows,
      decode: (statusRow) =>
        shownRunStatus(statusRow.outcome).pipe(
          Effect.mapError((cause) =>
            storeError(
              operation,
              "corrupt",
              "Stored Automation outcome is corrupt",
              row.task_id,
              cause
            )
          )
        ),
      skipped: (statusRow) => ({ automation_id: row.task_id, run_id: statusRow.id }),
      what: "an Automation run"
    })
    const waitingRows = yield* sql<{ readonly waiting_on: "approval" | "connection" }>`
      SELECT CASE WHEN approval.action = 'connection' THEN 'connection' ELSE 'approval' END AS waiting_on
      FROM automation_runs AS run
      JOIN pending_approvals AS approval ON approval.run_id = run.chat_run_id
      WHERE run.task_id = ${row.task_id}
        AND run.status = 'running'
        AND approval.delivery_mode = 'pause'
        AND approval.status = 'pending'
      ORDER BY run.id DESC, approval.requested_at
      LIMIT 1
    `.pipe(
      Effect.mapError((cause) =>
        storeError(
          operation,
          "storage",
          "Could not load pending Automation attention",
          row.task_id,
          cause
        )
      )
    )
    const waitingEventRows = yield* sql<{ readonly count: number }>`
      SELECT COUNT(*) AS count FROM automation_event_queue AS queue
      WHERE queue.task_id = ${row.task_id} AND queue.source = 'event' AND ${freshRow(sql)}
    `.pipe(
      Effect.mapError((cause) =>
        storeError(
          operation,
          "storage",
          "Could not count waiting Automation events",
          row.task_id,
          cause
        )
      )
    )
    const pendingRows = yield* sql<{
      readonly count: number
      readonly run_id: string
      readonly tool_call_id: string
      readonly session_id: string
      readonly destination_session_id: string
    }>`
      SELECT COUNT(*) OVER () AS count, card.run_id, card.tool_call_id, card.session_id,
        card.destination_session_id
      FROM (${pendingDecisionCards(sql)}) AS card
      JOIN chat_runs AS run ON run.run_id = card.run_id
      WHERE ${causingAutomation(sql, "run")} = ${row.task_id}
      ORDER BY card.requested_at, card.run_id, card.tool_call_id
      LIMIT 1
    `.pipe(
      Effect.mapError((cause) =>
        storeError(
          operation,
          "storage",
          "Could not load pending Automation cards",
          row.task_id,
          cause
        )
      )
    )
    const scope = yield* Schema.decodeUnknownEffect(AutomationToolScopeSchema)(row.tool_scope).pipe(
      Effect.mapError((cause) =>
        storeError(
          operation,
          "corrupt",
          "Stored Automation tool scope is corrupt",
          row.task_id,
          cause
        )
      )
    )
    const pending = pendingRows[0]
    const common: AutomationFields = {
      task_id: row.task_id,
      automation_ref: row.automation_ref,
      name: row.name,
      description: automationDescription(row),
      prompt: row.prompt,
      model: row.model === null ? { kind: "inherited" } : { kind: "chosen", model_id: row.model },
      triggers,
      enabled: row.enabled === 1,
      created_at: row.created_at,
      last_run: row.last_run_at === null ? { kind: "never" } : { kind: "ran", at: row.last_run_at },
      next_run:
        row.next_run_at === null
          ? { kind: "unscheduled" }
          : { kind: "scheduled", at: row.next_run_at },
      recent_statuses: recentStatuses,
      last_result: lastResultOf(inArdenWords(row.last_result)),
      auto_approve: row.auto_approve === 1,
      activity: automationActivity(row, waitingRows[0]?.waiting_on),
      waiting_events: waitingEventRows[0]?.count ?? 0,
      pending_approvals:
        pending === undefined
          ? { kind: "none" }
          : {
              kind: "pending",
              count: pending.count,
              first: {
                run_id: pending.run_id,
                tool_call_id: pending.tool_call_id,
                session_id: pending.session_id,
                destination_session_id: pending.destination_session_id
              }
            },
      builtin: row.builtin === 1,
      cooldown:
        row.cooldown_minutes === null
          ? { kind: "none" }
          : { kind: "minutes", minutes: row.cooldown_minutes },
      old_conditions: oldConditions(triggers),
      tool_scope: scope,
      tool_scope_label: SCOPE_LABELS[scope]
    }
    const projected = yield* projectionOf(rules, row, common, operation)
    return yield* Schema.decodeUnknownEffect(AutomationSchema)(projected).pipe(
      Effect.mapError((cause) =>
        storeError(operation, "corrupt", "Stored Automation is corrupt", row.task_id, cause)
      )
    )
  })

  const findAutomationRow = Effect.fn("SqliteAutomationStore.findAutomationRow")(function* (
    automationId: string,
    operation: StoreOperation
  ) {
    const rows = yield* sql<AutomationRow>`
      ${automationRowSelect(sql)}
      WHERE task_id = ${automationId}
        AND purpose IN ('user_automation', 'system')
      LIMIT 1
    `.pipe(
      Effect.mapError((cause) =>
        storeError(operation, "storage", "Could not load Automation", automationId, cause)
      )
    )
    return rows[0] ?? null
  })

  const get = Effect.fn("SqliteAutomationStore.get")(function* (automationId: string) {
    const validAutomationId = yield* automationIdEffect(automationId, "get")
    const row = yield* findAutomationRow(validAutomationId, "get")
    return row === null ? null : yield* project(row, "get")
  })

  return { project, findAutomationRow, get }
}
