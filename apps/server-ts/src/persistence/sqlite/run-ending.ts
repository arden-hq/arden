import type { SqlClient, Statement } from "effect/unstable/sql"
import {
  AUTOMATION_RUN_OUTCOME,
  TRIGGER_STATE,
  TRIGGER_TYPE,
  decodeTimeTrigger,
  type AutomationRunOutcome
} from "@arden-hq/protocol/automations"
import {
  AUTOMATION_TRIGGER_SOURCE,
  AutomationTriggerSchema
} from "@arden-hq/protocol/effect/automations"
import { Effect, Option, Schema } from "effect"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { isTerminalRunStatus, RUN_ORIGIN } from "@arden-hq/protocol/runs"
import { parseJsonTextOrUndefined } from "@arden-hq/protocol/common"
import { type AgentMode, UPDATE_WEIGHT } from "@arden-hq/protocol/chat"

import type { ChatEventStore } from "../events/store.js"
import type { ChatRunRecord } from "../runs/model.js"
import type { EndedAutomationRun } from "./automation-run-outcome.js"
import type { QueueWriter } from "./automation-enqueue.js"
import type { RunContext, RunOrigin } from "../runs/stored-context.js"
import type { StoredMessageEnvelope } from "../transcript/model.js"
import {
  ATTENTION_VERDICT,
  type AttentionVerdict,
  classifyAttention,
  EXECUTION_OUTCOME,
  type ExecutionOutcome,
  type ExecutionOutcomeKind,
  ExecutionOutcomeKindSchema,
  isEndingShown
} from "../runs/outcome-verdict.js"
import {
  ENDING_DETAIL,
  ENDING_PURPOSE,
  type EndingDetail,
  type EndingPurpose,
  EndingPurposeSchema,
  type EndingRecord,
  PLACE_KIND,
  PlaceKindSchema,
  RUN_TERMINAL,
  type RunTerminal
} from "../runs/ending.js"
import { SessionLifecycleEventError, type SessionLifecycleEvents } from "../sessions/events.js"
import { activeRunStatusList } from "./status-sets.js"
import { addressOfRun, chatRow, type Place, RUN_RECORD, type RunAddress } from "./run-context.js"
import { announceNotice } from "./notices.js"
import { applySpaceMoveAtRunEnd } from "./session-archive.js"
import { namedPublicRef } from "../public-ref.js"
import { declaredNewsSql, quietRunSql, runChangedSql } from "../schema/run-change.js"
import { type ArrivalEvent, deliverAttention, taskDoor } from "./owner-update.js"
import { enqueueRunDelivery } from "./work-records.js"
import { feedsActivityTriggers } from "../automations/triggers.js"
import { hasResumableTail } from "./chat-transcript.js"
import { isUserAutomationPurpose, type JobPurpose } from "../job-classification.js"
import { parentCompletion } from "../runs/parent-completion.js"
import { readRunCause } from "./run-cause.js"
import { readTaskState } from "../work/task-state.js"
import { runDoor, type SourceRunRow } from "./continuity.js"
import { serializeOperationalCause } from "../../runtime/operational-events.js"
import { recordTaskReport, settleTaskRun } from "./task-next-move.js"

export const workerNames: Record<AgentMode, string> = {
  code: "Code worker",
  research: "Research worker",
  work: "Worker"
}

const arrivalEvent = (kind: ExecutionOutcomeKind): ArrivalEvent => {
  if (kind === EXECUTION_OUTCOME.blocked) return "blocked"
  return kind === EXECUTION_OUTCOME.failed ? "failed" : "finished"
}

const out = (
  kind: ExecutionOutcomeKind,
  text: string,
  detail: string | null = null
): ExecutionOutcome => ({ kind, detail, text })

const silent = (detail: EndingDetail | AutomationRunOutcome, text = ""): ExecutionOutcome =>
  out(EXECUTION_OUTCOME.silent, text, detail)

const keepError = (sql: SqlClient.SqlClient, runId: string, cause: unknown) =>
  sql`UPDATE run_endings SET delivery_error = ${serializeOperationalCause(cause)} WHERE run_id = ${runId}`.pipe(
    Effect.asVoid
  )

const deliver = Effect.fn("RunEnding.deliver")(function* (
  sql: SqlClient.SqlClient,
  input: {
    readonly record: EndingRecord
    readonly address: RunAddress
    readonly now: string
    readonly sessionEvents?: SessionLifecycleEvents["Service"]
  }
) {
  const { record, address, sessionEvents } = input
  const { place, source } = address
  const { context, owner } = address.reply
  if (record.purpose === ENDING_PURPOSE.taskExecution && owner?.kind === RUN_ORIGIN.task)
    yield* tellCriteriaMet(sql, {
      runId: record.runId,
      itemId: owner.item_id,
      place,
      source,
      occurredAt: record.occurredAt,
      ...(sessionEvents === undefined ? {} : { sessionEvents })
    }).pipe(
      Effect.catch((c) => Effect.logWarning("A met criterion was not told", c)),
      Effect.catchDefect((d) => Effect.logWarning("A met criterion was not told", d))
    )
  if (record.placeKind === PLACE_KIND.parent) {
    if (context === undefined || record.place === null || address.agent === undefined)
      return yield* Effect.fail(new Error("The worker outcome has no parent to return to"))
    const [state] = yield* sql<{
      readonly status: ChatRunRecord["status"]
      readonly stop_reason: ChatRunRecord["stopReason"]
      readonly no_change_reason: string | null
    }>`SELECT status, stop_reason, json_extract(metadata_json, '$.no_change_reason') AS no_change_reason
      FROM chat_runs WHERE run_id = ${record.runId}`
    if (state === undefined) return yield* Effect.fail(new Error("The worker run is missing"))
    const report = parentCompletion({
      runId: record.runId,
      sessionRef: source.source_ref,
      status: state.status,
      stopReason: state.stop_reason,
      ending: record.outcome,
      noChangeReason: state.no_change_reason ?? undefined
    })
    yield* enqueueRunDelivery({
      sql,
      eventId: `ending:run:${record.runId}`,
      subject: `${workerNames[address.agent.mode]} ${report.label}`,
      body: report.text,
      payload: {
        kind: "result",
        sessionId: record.place,
        context,
        runIds: [record.runId],
        questionId: null
      },
      now: input.now
    })
    return
  }
  const verdict = classifyAttention(record.outcome, {
    kind: "stored_ending",
    purpose: record.purpose,
    placeKind: record.placeKind,
    shown: record.shown
  })
  if (verdict.kind === ATTENTION_VERDICT.silent) return
  if (
    context === undefined ||
    owner === undefined ||
    (verdict.kind === ATTENTION_VERDICT.interrupt && place.kind !== PLACE_KIND.chat)
  )
    return yield* Effect.fail(new Error("The ending has no chat to be told in"))
  const destination = place.kind === PLACE_KIND.chat ? place.row : undefined
  const spaceId =
    destination === undefined ? yield* spaceIdOfOwner(sql, owner, source.session_id) : undefined
  yield* deliverAttention({
    sql,
    verdict,
    occurrenceKey: `ending:run:${record.runId}`,
    source: { kind: "ending", runId: record.runId },
    sourceRunId: record.runId,
    sourceSessionRef: source.source_ref,
    destination,
    spaceId,
    sessionEvents,
    line: record.outcome.text,
    door: yield* doorOf(sql, owner, source, context),
    event:
      record.outcome.kind === EXECUTION_OUTCOME.finished &&
      record.outcome.detail === ENDING_DETAIL.step
        ? "told"
        : arrivalEvent(record.outcome.kind),
    occurredAt: record.occurredAt
  })
})

const spaceIdOfOwner = Effect.fn("RunEnding.spaceIdOfOwner")(function* (
  sql: SqlClient.SqlClient,
  owner: RunOrigin,
  sessionId: string
) {
  let rows: ReadonlyArray<{ readonly space_id: string | null }>
  if (owner.kind === RUN_ORIGIN.task)
    rows = yield* sql<{ readonly space_id: string | null }>`
      SELECT space_id FROM space_tasks WHERE item_id = ${owner.item_id} LIMIT 1`
  else if (owner.kind === RUN_ORIGIN.automation)
    rows = yield* sql<{ readonly space_id: string | null }>`
      SELECT COALESCE(task.owner_space_id, session.space_id) AS space_id
      FROM scheduled_tasks AS task
      LEFT JOIN sessions AS session ON session.session_id = task.thread_id
      WHERE task.task_id = ${owner.automation_id} LIMIT 1`
  else
    rows = yield* sql<{ readonly space_id: string | null }>`
      SELECT space_id FROM sessions WHERE session_id = ${sessionId} LIMIT 1`
  return rows[0]?.space_id ?? null
})

const tellCriteriaMet = Effect.fn("RunEnding.criteriaMet")(function* (
  sql: SqlClient.SqlClient,
  wake: {
    readonly runId: string
    readonly itemId: string
    readonly place: Place
    readonly source: SourceRunRow
    readonly occurredAt: string
    readonly sessionEvents?: SessionLifecycleEvents["Service"]
  }
) {
  const closed = yield* sql`SELECT 1 FROM space_task_events
    WHERE item_id = ${wake.itemId} AND run_ref = ${wake.runId}
      AND event_type IN ('done', 'cancelled') LIMIT 1`
  if (closed.length > 0) return
  const [task] = yield* sql<{
    readonly text: string
    readonly task_ref: string | null
    readonly space_id: string | null
  }>`SELECT text, task_ref, space_id FROM space_tasks WHERE item_id = ${wake.itemId}`
  if (task === undefined) return
  const taskRef = task.task_ref ?? namedPublicRef(task.text, wake.itemId)
  const met = yield* sql<{
    readonly line_id: number
    readonly text: string
    readonly attachment_id: number | null
    readonly attachment_name: string | null
  }>`SELECT line.line_id, line.text,
      json_extract(line.evidence_json, '$[#-1].evidence.attachment_id') AS attachment_id,
      json_extract(line.evidence_json, '$[#-1].evidence.name') AS attachment_name
    FROM task_contract_lines AS line JOIN chat_runs AS run ON run.run_id = ${wake.runId}
    WHERE line.item_id = ${wake.itemId} AND line.kind = 'criterion' AND line.retired_at IS NULL
      AND line.line_id IN (SELECT json_extract(call.arguments_json, '$.line_id') FROM tool_calls AS call
        WHERE call.run_id = ${wake.runId} AND call.tool_name = 'task_criterion_met'
          AND call.status = 'completed' AND COALESCE(json_extract(call.result_json, '$.is_error'), 0) = 0)
      AND NOT EXISTS (SELECT 1 FROM json_each(COALESCE(line.evidence_json, '[]')) AS entry
        WHERE julianday(json_extract(entry.value, '$.recorded_at')) < julianday(run.started_at))
    ORDER BY line.line_id`
  if (met.length === 0) return
  const destination =
    wake.place.kind === PLACE_KIND.own ? yield* chatRow(sql, wake.place.sessionId) : wake.place.row
  const verdict: AttentionVerdict =
    wake.place.kind === PLACE_KIND.chat
      ? { kind: ATTENTION_VERDICT.interrupt, urgency: UPDATE_WEIGHT.news }
      : { kind: ATTENTION_VERDICT.digest }
  for (const line of met)
    yield* deliverAttention({
      sql,
      verdict,
      occurrenceKey: `criterion-met:${wake.runId}:${line.line_id}`,
      source: { kind: "met", runId: wake.runId, lineId: line.line_id },
      sourceRunId: wake.runId,
      sourceSessionRef: wake.source.source_ref,
      destination,
      spaceId: task.space_id,
      sessionEvents: wake.sessionEvents,
      line: line.text,
      door:
        line.attachment_id !== null && line.attachment_name !== null
          ? {
              kind: "artifact",
              label: line.attachment_name,
              item_id: wake.itemId,
              attachment_id: line.attachment_id,
              href: `arden:task/${encodeURIComponent(taskRef)}`
            }
          : taskDoor({ itemId: wake.itemId, taskRef }, task.text),
      event: "met",
      occurredAt: wake.occurredAt
    })
})

export const doorOf = Effect.fn("RunEnding.door")(function* (
  sql: SqlClient.SqlClient,
  origin: RunOrigin,
  source: SourceRunRow,
  context: RunContext
) {
  if (origin.kind === RUN_ORIGIN.task) {
    const [task] = yield* sql<{ readonly text: string; readonly task_ref: string | null }>`
      SELECT text, task_ref FROM space_tasks WHERE item_id = ${origin.item_id}`
    const text = task?.text ?? "Task"
    return taskDoor(
      {
        itemId: origin.item_id,
        taskRef: task?.task_ref ?? namedPublicRef(text, origin.item_id)
      },
      text
    )
  }
  return yield* runDoor(sql, "Open run", source, context)
})

export const appendRunSettledInTransaction = Effect.fn("SessionLifecycleEvents.appendRunSettled")(
  function* (
    sql: SqlClient.SqlClient,
    sessionEvents: SessionLifecycleEvents["Service"],
    runId: string
  ) {
    const [row] = yield* sql<{
      readonly session_id: string
      readonly status: string
      readonly assistant_message_id: string
      readonly session_type: string | null
      readonly origin_automation_id: string | null
    }>`SELECT run.session_id, run.status, run.assistant_message_id,
        session.session_type, session.origin_automation_id
      FROM chat_runs AS run JOIN sessions AS session ON session.session_id = run.session_id
      WHERE run.run_id = ${runId}`.pipe(
      Effect.mapError(
        (cause) =>
          new SessionLifecycleEventError({
            operation: "append",
            message: "Could not read the settled run",
            cause
          })
      )
    )
    if (row === undefined || !isTerminalRunStatus(row.status)) return
    yield* sessionEvents.appendEventInTransaction({
      type: "run_settled",
      run_id: runId,
      session_id: row.session_id,
      status: row.status,
      final_message_id: row.assistant_message_id,
      personal: feedsActivityTriggers({
        sessionType: row.session_type ?? "chat",
        originAutomationId: row.origin_automation_id
      }),
      ...(yield* readRunCause(sql, runId))
    })
  }
)

export const completedRunReply = Effect.fn("RunCompletion.reply")(function* (
  sql: SqlClient.SqlClient,
  runId: string,
  messages: ReadonlyArray<StoredMessageEnvelope>
) {
  const last = messages.at(-1)
  if (last === undefined) return undefined
  const [row] = yield* sql<{ readonly completion_message_id: string | null }>`
    SELECT completion_message_id FROM chat_runs WHERE run_id = ${runId}`
  if (row?.completion_message_id !== last.message_id) return undefined
  return hasResumableTail(messages, last.role === ROLE.tool) ? undefined : last
})

export const quietRunOutcome = (
  sql: SqlClient.SqlClient,
  run: "run" | "chat"
): Statement.Fragment => sql.literal(quietRunSql(`${run}.run_id`, `${run}.metadata_json`))

type Ending =
  | {
      readonly kind: "run"
      readonly runId: string
      readonly terminal: RunTerminal
      readonly now: string
      readonly occurredAt?: string
    }
  | { readonly kind: "occurrence"; readonly purpose: JobPurpose; readonly run: EndedAutomationRun }

const DAMAGED_RUN = "The worker's record is damaged, so its result could not be read."

interface Facts {
  readonly quiet: boolean
  readonly news: boolean
  readonly changed: boolean
  readonly ask: string | null
  readonly askLine: string
  readonly blockedKind: string | null
}

const saidOfRun = (terminal: RunTerminal, agent: boolean, facts: Facts): ExecutionOutcome => {
  if (terminal.status === RUN_TERMINAL.cancelled)
    return out(EXECUTION_OUTCOME.cancelled, agent ? "Worker cancelled." : "")
  if (terminal.status === RUN_TERMINAL.failed)
    return terminal.error.trim() === "" && !agent
      ? silent(ENDING_DETAIL.empty)
      : out(EXECUTION_OUTCOME.failed, terminal.error)
  if (facts.ask !== null)
    return out(
      EXECUTION_OUTCOME.waiting,
      agent ? `Waiting for the owner's answer: ${facts.askLine}` : terminal.result,
      facts.ask
    )
  if (facts.quiet) return silent(ENDING_DETAIL.noChange, terminal.result)
  return terminal.result.trim() === ""
    ? silent(ENDING_DETAIL.empty)
    : out(EXECUTION_OUTCOME.finished, terminal.result)
}

const saidOfOccurrence = (
  run: EndedAutomationRun,
  purpose: EndingPurpose,
  facts: Facts
): ExecutionOutcome => {
  switch (run.outcome) {
    case AUTOMATION_RUN_OUTCOME.failed:
      return out(EXECUTION_OUTCOME.failed, run.error ?? run.result ?? "The run failed.")
    case AUTOMATION_RUN_OUTCOME.finished:
      if (facts.ask !== null) return out(EXECUTION_OUTCOME.waiting, run.result ?? "", facts.ask)
      return !run.result?.trim()
        ? silent(ENDING_DETAIL.empty)
        : out(EXECUTION_OUTCOME.finished, run.result)
    case AUTOMATION_RUN_OUTCOME.blocked:
      return !run.result?.trim()
        ? silent(ENDING_DETAIL.empty)
        : out(EXECUTION_OUTCOME.blocked, run.result, facts.blockedKind)
    case AUTOMATION_RUN_OUTCOME.needs_you:
      if (facts.ask !== null) return out(EXECUTION_OUTCOME.waiting, run.result ?? "", facts.ask)
      return isUserAutomationPurpose(purpose) || purpose === ENDING_PURPOSE.taskExecution
        ? out(EXECUTION_OUTCOME.blocked, run.result ?? "", ENDING_DETAIL.needsYou)
        : silent(ENDING_DETAIL.needsYou, run.result ?? "")
    case AUTOMATION_RUN_OUTCOME.cancelled:
      return out(EXECUTION_OUTCOME.cancelled, "")
    case AUTOMATION_RUN_OUTCOME.no_change:
    case AUTOMATION_RUN_OUTCOME.interrupted:
    case AUTOMATION_RUN_OUTCOME.superseded:
    case AUTOMATION_RUN_OUTCOME.skipped_prefilter:
      return silent(run.outcome, run.result ?? "")
  }
}

const saidDamaged = (ending: Ending): ExecutionOutcome => {
  const terminal: RunTerminal =
    ending.kind === "run" ? ending.terminal : { status: RUN_TERMINAL.failed, error: "" }
  if (terminal.status === RUN_TERMINAL.cancelled)
    return out(EXECUTION_OUTCOME.cancelled, DAMAGED_RUN, ENDING_DETAIL.damaged)
  if (terminal.status === RUN_TERMINAL.failed)
    return out(
      EXECUTION_OUTCOME.failed,
      `${DAMAGED_RUN} ${terminal.error}`.trim(),
      ENDING_DETAIL.damaged
    )
  return out(EXECUTION_OUTCOME.finished, DAMAGED_RUN, ENDING_DETAIL.damaged)
}

export const recordEnding = Effect.fn("RunEnding.record")(function* (
  sql: SqlClient.SqlClient,
  ending: Ending,
  sessionEvents?: SessionLifecycleEvents["Service"]
) {
  const runId = ending.kind === "run" ? ending.runId : ending.run.chatRunId
  if (runId === null) return undefined
  const address = yield* addressOfRun(sql, runId)
  if (address === undefined) return undefined
  const { origin, owner, place, agent } = address
  const owned = origin?.kind === RUN_ORIGIN.automation || origin?.kind === RUN_ORIGIN.task
  const purpose: EndingPurpose =
    ending.kind === "occurrence" &&
    !(ending.purpose === ENDING_PURPOSE.system && owner?.kind === RUN_ORIGIN.automation)
      ? ending.purpose
      : yield* purposeOf(sql, owner)
  const facts = yield* factsOf(sql, runId)
  let plain: ExecutionOutcome
  if (address.damaged) plain = saidDamaged(ending)
  else if (ending.kind === "run") plain = saidOfRun(ending.terminal, agent !== undefined, facts)
  else plain = saidOfOccurrence(ending.run, purpose, facts)
  const ownTask =
    purpose === ENDING_PURPOSE.taskExecution && owner?.kind === RUN_ORIGIN.task ? owner : undefined
  const [taskMeta] =
    ownTask === undefined
      ? []
      : yield* sql<{
          readonly recurring: number
          readonly retry_pending: number
          readonly closed_line: string | null
          readonly closed: number
        }>`SELECT
          EXISTS (SELECT 1 FROM space_task_events
            WHERE item_id = ${ownTask.item_id} AND event_type = 'done'
              AND (run_ref IS NULL OR run_ref <> ${runId})
              AND event_id > COALESCE((SELECT MAX(event_id) FROM space_task_events
                WHERE item_id = ${ownTask.item_id} AND event_type IN ('reopened', 'unblocked')), 0)) AS recurring,
          EXISTS (SELECT 1 FROM space_tasks
            WHERE item_id = ${ownTask.item_id} AND next_attempt_at IS NOT NULL) AS retry_pending,
          EXISTS (SELECT 1 FROM space_task_events
            WHERE item_id = ${ownTask.item_id} AND run_ref = ${runId}
              AND event_type IN ('done', 'cancelled')) AS closed,
          (SELECT COALESCE(result_summary, summary) FROM space_task_events
            WHERE item_id = ${ownTask.item_id} AND run_ref = ${runId}
              AND event_type IN ('done', 'cancelled')
            ORDER BY event_id DESC LIMIT 1) AS closed_line`
  const closedTask = taskMeta?.closed === 1
  const finished =
    plain.kind === EXECUTION_OUTCOME.finished ||
    (plain.kind === EXECUTION_OUTCOME.silent && plain.detail === ENDING_DETAIL.empty)
  let added: ReadonlyArray<string> = []
  if (finished && ownTask !== undefined && !closedTask) {
    const [task] = yield* sql<{ readonly state: string | null }>`
      SELECT continuation_context AS state FROM space_tasks WHERE item_id = ${ownTask.item_id}`
    const state = task === undefined ? undefined : yield* readTaskState(task.state)
    if (state?.run_id === runId && state.added !== undefined)
      added = [...state.added.done, ...state.added.decided]
  }
  const closedLine = taskMeta?.closed_line?.trim() ?? ""
  let outcome = plain
  if (added.length > 0)
    outcome = out(
      EXECUTION_OUTCOME.finished,
      plain.text.trim() || added.join("\n"),
      ENDING_DETAIL.step
    )
  else if (
    closedTask &&
    plain.kind === EXECUTION_OUTCOME.silent &&
    plain.detail === ENDING_DETAIL.empty &&
    closedLine !== ""
  )
    outcome = out(EXECUTION_OUTCOME.finished, closedLine)
  const repeats =
    purpose === ENDING_PURPOSE.userAutomation && (yield* automationRunRepeats(sql, runId))
  const record: EndingRecord = {
    runId,
    purpose,
    outcome,
    place: place.sessionId ?? null,
    placeKind: place.kind,
    occurredAt: ending.kind === "run" ? (ending.occurredAt ?? ending.now) : ending.run.endedAt,
    decided: ending.kind === "occurrence" || !owned,
    shown: isEndingShown(outcome, {
      purpose,
      placeKind: place.kind,
      recurring: taskMeta?.recurring === 1,
      closedTask,
      retryPending: taskMeta?.retry_pending === 1,
      repeats,
      news: facts.news,
      changed: facts.changed
    })
  }
  const stored = yield* sql`INSERT INTO run_endings (run_id, purpose, status, detail, text, place,
      place_kind, occurred_at, shown, decided, delivery_error)
    VALUES (${record.runId}, ${record.purpose}, ${record.outcome.kind}, ${record.outcome.detail},
      ${record.outcome.text}, ${record.place}, ${record.placeKind}, ${record.occurredAt},
      ${record.shown ? 1 : 0}, ${record.decided ? 1 : 0},
      ${address.record.kind === RUN_RECORD.corrupt ? address.record.error : null})
    ON CONFLICT(run_id) DO UPDATE SET purpose = excluded.purpose, status = excluded.status,
      detail = excluded.detail, text = excluded.text, place = excluded.place,
      place_kind = excluded.place_kind, occurred_at = excluded.occurred_at,
      shown = excluded.shown, decided = excluded.decided, delivery_error = excluded.delivery_error
    WHERE run_endings.decided = 0 RETURNING run_id`
  if (ending.kind === "occurrence" && ending.run.chatSessionId !== null) {
    yield* sql`UPDATE run_endings SET decided = 1
      WHERE decided = 0 AND run_id IN (
        SELECT chat.run_id FROM chat_runs AS chat
        WHERE chat.session_id = ${ending.run.chatSessionId}
          AND json_extract(chat.metadata_json, '$.run_context.origin') =
            json((SELECT origin FROM automation_runs WHERE id = ${ending.run.id})))`
  }
  if (stored.length === 0 || !record.decided) return record
  yield* deliver(sql, {
    record,
    address,
    now: ending.kind === "run" ? ending.now : ending.run.endedAt,
    ...(sessionEvents === undefined ? {} : { sessionEvents })
  }).pipe(
    Effect.catch((c) => keepError(sql, runId, c)),
    Effect.catchDefect((d) => keepError(sql, runId, d))
  )
  return record
})

export const purposeOf = Effect.fn("RunEnding.purpose")(function* (
  sql: SqlClient.SqlClient,
  origin: RunOrigin | undefined
) {
  if (
    origin === undefined ||
    origin.kind === RUN_ORIGIN.chat ||
    origin.kind === RUN_ORIGIN.unrecorded
  )
    return ENDING_PURPOSE.chat
  if (origin.kind === RUN_ORIGIN.task) return ENDING_PURPOSE.taskExecution
  const [row] = yield* sql<{ readonly purpose: string }>`
    SELECT purpose FROM scheduled_tasks WHERE task_id = ${origin.automation_id}`
  return isUserAutomationPurpose(row?.purpose)
    ? ENDING_PURPOSE.userAutomation
    : ENDING_PURPOSE.system
})

const automationRunRepeats = Effect.fn("RunEnding.repeats")(function* (
  sql: SqlClient.SqlClient,
  runId: string
) {
  const [row] = yield* sql<{
    readonly triggers: string | null
    readonly source: string | null
    readonly again: number
  }>`SELECT automation.triggers, json_extract(attempt.trigger_json, '$.source') AS source,
      EXISTS (SELECT 1 FROM automation_runs AS earlier
        WHERE earlier.task_id = attempt.task_id AND earlier.id < attempt.id
          AND COALESCE(json_extract(earlier.trigger_json, '$.source'), '') <> 'manual') AS again
    FROM automation_runs AS attempt
    JOIN scheduled_tasks AS automation ON automation.task_id = attempt.task_id
    WHERE attempt.chat_run_id = ${runId} ORDER BY attempt.id DESC LIMIT 1`
  if (row === undefined || row.source === AUTOMATION_TRIGGER_SOURCE.manual) return false
  return (
    row.again === 1 ||
    (row.triggers !== null && automationRepeats(parseJsonTextOrUndefined(row.triggers)))
  )
})

const decodeStoredTriggers = Schema.decodeUnknownOption(Schema.Array(AutomationTriggerSchema))

const automationRepeats = (triggers: unknown): boolean =>
  Option.getOrElse(decodeStoredTriggers(triggers), () => []).some((trigger) => {
    if (trigger.type !== TRIGGER_TYPE.time) return true
    const kind = decodeTimeTrigger(trigger.schedule)?.schedule.kind
    return kind === TRIGGER_STATE.daily || kind === TRIGGER_STATE.interval
  })

const StoredEndingSchema = Schema.Struct({
  purpose: EndingPurposeSchema,
  status: ExecutionOutcomeKindSchema,
  detail: Schema.NullOr(Schema.String),
  text: Schema.String,
  place: Schema.NullOr(Schema.String),
  place_kind: PlaceKindSchema,
  occurred_at: Schema.String,
  shown: Schema.Number
})

export const reconcileEndings = Effect.fn("RunEnding.reconcile")(function* (
  sql: SqlClient.SqlClient,
  sessionEvents?: SessionLifecycleEvents["Service"]
) {
  const stale = yield* sql<{ readonly run_id: string }>`
    SELECT pending.run_id FROM run_endings AS pending
    JOIN chat_runs AS chat ON chat.run_id = pending.run_id
    WHERE pending.decided = 0 AND chat.status NOT IN ${activeRunStatusList}
      AND NOT EXISTS (SELECT 1 FROM automation_runs AS attempt
        WHERE attempt.status = 'running'
          AND json(attempt.origin) = json_extract(chat.metadata_json, '$.run_context.origin'))`
  for (const { run_id: runId } of stale) {
    const [decided] = yield* sql`UPDATE run_endings SET decided = 1
      WHERE run_id = ${runId} AND decided = 0
      RETURNING purpose, status, detail, text, place, place_kind, occurred_at, shown`
    if (decided === undefined) continue
    yield* Schema.decodeUnknownEffect(StoredEndingSchema)(decided).pipe(
      Effect.flatMap(
        Effect.fnUntraced(function* (row) {
          const address = yield* addressOfRun(sql, runId)
          if (address === undefined) return
          yield* deliver(sql, {
            record: {
              runId,
              purpose: row.purpose,
              outcome: out(row.status, row.text, row.detail),
              place: row.place,
              placeKind: row.place_kind,
              occurredAt: row.occurred_at,
              shown: row.shown === 1,
              decided: true
            },
            address,
            now: row.occurred_at,
            ...(sessionEvents === undefined ? {} : { sessionEvents })
          })
        })
      ),
      Effect.catch((c) => keepError(sql, runId, c)),
      Effect.catchDefect((d) => keepError(sql, runId, d))
    )
  }
})

const factsOf = Effect.fn("RunEnding.facts")(function* (sql: SqlClient.SqlClient, runId: string) {
  const [flags] = yield* sql<{
    readonly quiet: number
    readonly news: number
    readonly changed: number
    readonly blocked_kind: string | null
  }>`SELECT (${quietRunOutcome(sql, "run")}) AS quiet,
      (${sql.literal(declaredNewsSql("run.run_id"))}) AS news,
      (${sql.literal(runChangedSql("run.run_id"))}) AS changed,
      json_extract(sidecar.evidence_json, '$.automation_outcome.kind') AS blocked_kind
    FROM chat_runs AS run LEFT JOIN run_sidecars AS sidecar ON sidecar.run_id = run.run_id
    WHERE run.run_id = ${runId}`
  const [question] = yield* sql<{ readonly question_id: string; readonly prompt: string | null }>`
    SELECT question_id, json_extract(content, '$.prompt') AS prompt FROM run_questions
    WHERE run_id = ${runId} AND resolution IS NULL AND closed_at IS NULL LIMIT 1`
  const approval =
    question === undefined
      ? (yield* sql<{
          readonly tool_call_id: string
          readonly tool_name: string
          readonly preview: string | null
        }>`SELECT tool_call_id, tool_name, preview FROM pending_approvals
          WHERE run_id = ${runId} AND status = 'pending' LIMIT 1`)[0]
      : undefined
  let askLine = ""
  if (question !== undefined) askLine = question.prompt ?? "a question"
  else if (approval !== undefined) {
    const use = `approval to use ${approval.tool_name}`
    askLine = approval.preview === null ? use : `${use}: ${approval.preview}`
  }
  return {
    quiet: flags?.quiet === 1,
    news: flags?.news === 1,
    changed: flags?.changed === 1,
    ask: question?.question_id ?? approval?.tool_call_id ?? null,
    askLine,
    blockedKind: flags?.blocked_kind ?? null
  } satisfies Facts
})

export const settleRun = Effect.fn("RunSettle.settle")(function* (
  writer: QueueWriter & { readonly chatEvents: ChatEventStore["Service"] },
  input: {
    readonly runId: string
    readonly terminal: RunTerminal
    readonly now: string
    readonly occurredAt?: string
  }
) {
  const { runId, terminal, now } = input
  yield* recordEnding(
    writer.sql,
    {
      kind: "run",
      runId,
      terminal,
      now,
      ...(input.occurredAt === undefined ? {} : { occurredAt: input.occurredAt })
    },
    writer.sessionEvents
  )
  if (terminal.status === RUN_TERMINAL.completed) yield* recordTaskReport(writer, runId)
  yield* settleTaskRun(writer, runId, now)
  const lateMove = yield* applySpaceMoveAtRunEnd({ sql: writer.sql, runId })
  if (lateMove !== undefined) {
    const [origin] = yield* writer.sql<{ readonly session_id: string }>`
      SELECT call.session_id FROM tool_calls AS call JOIN chat_runs AS ending ON ending.run_id = ${runId}
      WHERE call.run_id = ${lateMove.runId} AND call.tool_call_id = ${lateMove.toolCallId}
        AND call.session_id <> ending.session_id
        AND EXISTS (SELECT 1 FROM session_mutation_links AS link
          WHERE link.run_id = call.run_id AND link.tool_call_id = call.tool_call_id)`
    if (origin !== undefined)
      yield* writer.chatEvents.appendInTransaction({
        sessionId: origin.session_id,
        events: [{ event: { type: "transcript_changed" } }]
      })
  }
  yield* announceNotice(writer.sql, writer.sessionEvents, `ending:${runId}`)
})
