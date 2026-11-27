import type { SqlClient, Statement } from "effect/unstable/sql"
import {
  AUTOMATION_RUN_OUTCOME,
  automationRepeats,
  type AutomationRunOutcome
} from "@arden-hq/protocol/automations"
import { AUTOMATION_TRIGGER_SOURCE } from "@arden-hq/protocol/effect/automations"
import { Effect, Schema } from "effect"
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
      Effect.catch((cause) => Effect.logWarning("A met criterion was not told", cause)),
      Effect.catchDefect((defect) => Effect.logWarning("A met criterion was not told", defect))
    )
  if (record.placeKind === PLACE_KIND.parent) {
    if (context === undefined || record.place === null || address.agent === undefined)
      return yield* Effect.fail(new Error("The worker outcome has no parent to return to"))
    const state = (yield* sql<{
      readonly status: ChatRunRecord["status"]
      readonly stop_reason: ChatRunRecord["stopReason"]
      readonly no_change_reason: string | null
    }>`SELECT status, stop_reason, json_extract(metadata_json, '$.no_change_reason') AS no_change_reason
      FROM chat_runs WHERE run_id = ${record.runId}`)[0]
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
  if (context === undefined || owner === undefined)
    return yield* Effect.fail(new Error("The ending has no chat to be told in"))
  if (verdict.kind === ATTENTION_VERDICT.interrupt && place.kind !== PLACE_KIND.chat)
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
  switch (owner.kind) {
    case RUN_ORIGIN.task:
      return (
        (yield* sql<{ readonly space_id: string | null }>`
          SELECT space_id FROM space_tasks WHERE item_id = ${owner.item_id} LIMIT 1`)[0]
          ?.space_id ?? null
      )
    case RUN_ORIGIN.automation:
      return (
        (yield* sql<{ readonly space_id: string | null }>`
          SELECT COALESCE(task.owner_space_id, session.space_id) AS space_id
          FROM scheduled_tasks AS task
          LEFT JOIN sessions AS session ON session.session_id = task.thread_id
          WHERE task.task_id = ${owner.automation_id} LIMIT 1`)[0]?.space_id ?? null
      )
    case RUN_ORIGIN.chat:
    case RUN_ORIGIN.unrecorded:
      return (
        (yield* sql<{ readonly space_id: string | null }>`
          SELECT space_id FROM sessions WHERE session_id = ${sessionId} LIMIT 1`)[0]?.space_id ??
        null
      )
  }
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
  const task = (yield* sql<{ readonly text: string; readonly space_id: string | null }>`
    SELECT text, space_id FROM space_tasks WHERE item_id = ${wake.itemId}`)[0]
  if (task === undefined) return
  const met = yield* sql<{
    readonly line_id: number
    readonly text: string
    readonly attachment_id: number | null
    readonly attachment_name: string | null
  }>`SELECT line.line_id, line.text,
      json_extract(line.evidence_json, '$[#-1].evidence.attachment_id') AS attachment_id,
      json_extract(line.evidence_json, '$[#-1].evidence.name') AS attachment_name
    FROM task_contract_lines AS line
    JOIN chat_runs AS run ON run.run_id = ${wake.runId}
    WHERE line.item_id = ${wake.itemId} AND line.kind = 'criterion' AND line.retired_at IS NULL
      AND line.line_id IN (SELECT json_extract(call.arguments_json, '$.line_id') FROM tool_calls AS call
        WHERE call.run_id = ${wake.runId} AND call.tool_name = 'task_criterion_met'
          AND call.status = 'completed' AND COALESCE(json_extract(call.result_json, '$.is_error'), 0) = 0)
      AND NOT EXISTS (SELECT 1 FROM json_each(COALESCE(line.evidence_json, '[]')) AS entry
        WHERE julianday(json_extract(entry.value, '$.recorded_at')) < julianday(run.started_at))
    ORDER BY line.line_id`
  if (met.length === 0) return
  let destination = wake.place.row
  if (wake.place.kind === PLACE_KIND.own) destination = yield* chatRow(sql, wake.place.sessionId)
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
              href: `arden:task/${encodeURIComponent(wake.itemId)}`
            }
          : taskDoor(wake.itemId, task.text),
      event: "met",
      occurredAt: wake.occurredAt
    })
})

const arrivalEvent = (outcome: ExecutionOutcomeKind): ArrivalEvent => {
  switch (outcome) {
    case EXECUTION_OUTCOME.blocked:
      return "blocked"
    case EXECUTION_OUTCOME.failed:
      return "failed"
    case EXECUTION_OUTCOME.finished:
    case EXECUTION_OUTCOME.cancelled:
    case EXECUTION_OUTCOME.silent:
    case EXECUTION_OUTCOME.waiting:
      return "finished"
  }
}

export const doorOf = Effect.fn("RunEnding.door")(function* (
  sql: SqlClient.SqlClient,
  origin: RunOrigin,
  source: SourceRunRow,
  context: RunContext
) {
  if (origin.kind === RUN_ORIGIN.task) {
    const task = (yield* sql<{ readonly text: string }>`SELECT text FROM space_tasks
      WHERE item_id = ${origin.item_id}`)[0]
    return taskDoor(origin.item_id, task?.text ?? "Task")
  }
  return yield* runDoor(sql, "Open run", source, context)
})

export const appendRunSettledInTransaction = Effect.fn("SessionLifecycleEvents.appendRunSettled")(
  function* (
    sql: SqlClient.SqlClient,
    sessionEvents: SessionLifecycleEvents["Service"],
    runId: string
  ) {
    const rows = yield* sql<{
      readonly session_id: string
      readonly status: string
      readonly assistant_message_id: string
      readonly session_type: string | null
      readonly origin_automation_id: string | null
    }>`
      SELECT run.session_id, run.status, run.assistant_message_id,
        session.session_type, session.origin_automation_id
      FROM chat_runs AS run
      JOIN sessions AS session ON session.session_id = run.session_id
      WHERE run.run_id = ${runId}
    `.pipe(
      Effect.mapError(
        (cause) =>
          new SessionLifecycleEventError({
            operation: "append",
            message: "Could not read the settled run",
            cause
          })
      )
    )
    const row = rows[0]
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
  const rows = yield* sql<{ readonly completion_message_id: string | null }>`
    SELECT completion_message_id FROM chat_runs WHERE run_id = ${runId}
  `
  if (rows[0]?.completion_message_id !== last.message_id) return undefined
  return hasResumableTail(messages, last.role === ROLE.tool) ? undefined : last
})

export const quietRunOutcome = (
  sql: SqlClient.SqlClient,
  run: "run" | "chat"
): Statement.Fragment => sql.literal(quietRunSql(`${run}.run_id`, `${run}.metadata_json`))

const changedRunOutcome = (sql: SqlClient.SqlClient, run: "run" | "chat") =>
  sql.literal(runChangedSql(`${run}.run_id`))

const newsRunOutcome = (sql: SqlClient.SqlClient, run: "run" | "chat") =>
  sql.literal(declaredNewsSql(`${run}.run_id`))

type Ending =
  | {
      readonly kind: "run"
      readonly runId: string
      readonly terminal: RunTerminal
      readonly now: string
      readonly occurredAt?: string
    }
  | {
      readonly kind: "occurrence"
      readonly purpose: JobPurpose
      readonly run: EndedAutomationRun
    }

const DAMAGED_RUN = "The worker's record is damaged, so its result could not be read."

interface Facts {
  readonly quiet: boolean
  readonly news: boolean
  readonly changed: boolean
  readonly ask: string | null
  readonly askLine: string
  readonly blockedKind: string | null
}

const silent = (detail: EndingDetail | AutomationRunOutcome, text = ""): ExecutionOutcome => ({
  kind: EXECUTION_OUTCOME.silent,
  detail,
  text
})

const saidOf = (input: {
  readonly ending: Ending
  readonly purpose: EndingPurpose
  readonly facts: Facts
  readonly agent: boolean
}): ExecutionOutcome => {
  const { ending } = input
  if (ending.kind === "run") return saidOfRun(ending.terminal, input.agent, input.facts)
  return saidOfOccurrence(ending.run, input.purpose, input.facts)
}

const saidOfRun = (terminal: RunTerminal, agent: boolean, facts: Facts): ExecutionOutcome => {
  switch (terminal.status) {
    case RUN_TERMINAL.cancelled:
      return {
        kind: EXECUTION_OUTCOME.cancelled,
        detail: null,
        text: agent ? "Worker cancelled." : ""
      }
    case RUN_TERMINAL.failed:
      return terminal.error.trim() === "" && !agent
        ? silent(ENDING_DETAIL.empty)
        : { kind: EXECUTION_OUTCOME.failed, detail: null, text: terminal.error }
    case RUN_TERMINAL.completed:
      if (facts.ask !== null)
        return {
          kind: EXECUTION_OUTCOME.waiting,
          detail: facts.ask,
          text: agent ? `Waiting for the owner's answer: ${facts.askLine}` : terminal.result
        }
      if (facts.quiet) return silent(ENDING_DETAIL.noChange, terminal.result)
      if (terminal.result.trim() === "") return silent(ENDING_DETAIL.empty)
      return { kind: EXECUTION_OUTCOME.finished, detail: null, text: terminal.result }
  }
}

const saidOfOccurrence = (
  run: EndedAutomationRun,
  purpose: EndingPurpose,
  facts: Facts
): ExecutionOutcome => {
  switch (run.outcome) {
    case AUTOMATION_RUN_OUTCOME.failed:
      return {
        kind: EXECUTION_OUTCOME.failed,
        detail: null,
        text: run.error ?? run.result ?? "The run failed."
      }
    case AUTOMATION_RUN_OUTCOME.finished:
      if (facts.ask !== null)
        return { kind: EXECUTION_OUTCOME.waiting, detail: facts.ask, text: run.result ?? "" }
      return run.result === null || run.result.trim() === ""
        ? silent(ENDING_DETAIL.empty)
        : { kind: EXECUTION_OUTCOME.finished, detail: null, text: run.result }
    case AUTOMATION_RUN_OUTCOME.blocked:
      return run.result === null || run.result.trim() === ""
        ? silent(ENDING_DETAIL.empty)
        : { kind: EXECUTION_OUTCOME.blocked, detail: facts.blockedKind, text: run.result }
    case AUTOMATION_RUN_OUTCOME.needs_you:
      if (facts.ask !== null)
        return { kind: EXECUTION_OUTCOME.waiting, detail: facts.ask, text: run.result ?? "" }
      return isUserAutomationPurpose(purpose) || purpose === ENDING_PURPOSE.taskExecution
        ? {
            kind: EXECUTION_OUTCOME.blocked,
            detail: ENDING_DETAIL.needsYou,
            text: run.result ?? ""
          }
        : silent(ENDING_DETAIL.needsYou, run.result ?? "")
    case AUTOMATION_RUN_OUTCOME.cancelled:
      return { kind: EXECUTION_OUTCOME.cancelled, detail: null, text: "" }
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
  switch (terminal.status) {
    case RUN_TERMINAL.cancelled:
      return { kind: EXECUTION_OUTCOME.cancelled, detail: ENDING_DETAIL.damaged, text: DAMAGED_RUN }
    case RUN_TERMINAL.failed:
      return {
        kind: EXECUTION_OUTCOME.failed,
        detail: ENDING_DETAIL.damaged,
        text: `${DAMAGED_RUN} ${terminal.error}`.trim()
      }
    case RUN_TERMINAL.completed:
      return { kind: EXECUTION_OUTCOME.finished, detail: ENDING_DETAIL.damaged, text: DAMAGED_RUN }
  }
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
  const plain = address.damaged
    ? saidDamaged(ending)
    : saidOf({ ending, purpose, facts, agent: agent !== undefined })
  const ownTask =
    purpose === ENDING_PURPOSE.taskExecution && owner?.kind === RUN_ORIGIN.task ? owner : undefined
  const recurring =
    ownTask === undefined ? false : yield* taskDoneBefore(sql, ownTask.item_id, runId)
  const closedEvent =
    ownTask === undefined
      ? undefined
      : (yield* sql<{
          readonly line: string | null
        }>`SELECT COALESCE(result_summary, summary) AS line
          FROM space_task_events
          WHERE item_id = ${ownTask.item_id} AND run_ref = ${runId}
            AND event_type IN ('done', 'cancelled')
          ORDER BY event_id DESC LIMIT 1`)[0]
  const closedTask = closedEvent !== undefined
  const retryPending =
    ownTask === undefined
      ? false
      : (yield* sql`SELECT 1 FROM space_tasks
          WHERE item_id = ${ownTask.item_id} AND next_attempt_at IS NOT NULL
          LIMIT 1`).length > 0
  const finished =
    plain.kind === EXECUTION_OUTCOME.finished ||
    (plain.kind === EXECUTION_OUTCOME.silent && plain.detail === ENDING_DETAIL.empty)
  const added =
    finished && ownTask !== undefined ? yield* wakeAdded(sql, ownTask.item_id, runId) : []
  const step = added.length > 0
  const closedLine = closedEvent?.line?.trim() ?? ""
  const outcome = resolveSaid({ plain, step, added, closedTask, closedLine })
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
      recurring,
      closedTask,
      retryPending,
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
      shown = excluded.shown, decided = excluded.decided,
      delivery_error = excluded.delivery_error
    WHERE run_endings.decided = 0
    RETURNING run_id`
  if (ending.kind === "occurrence") yield* decideOccurrenceEndings(sql, ending.run)
  if (stored.length === 0 || !record.decided) return record
  yield* deliver(sql, {
    record,
    address,
    now: ending.kind === "run" ? ending.now : ending.run.endedAt,
    ...(sessionEvents === undefined ? {} : { sessionEvents })
  }).pipe(
    Effect.catch((cause) => keepError(sql, runId, cause)),
    Effect.catchDefect((defect) => keepError(sql, runId, defect))
  )
  return record
})

const resolveSaid = (input: {
  readonly plain: ExecutionOutcome
  readonly step: boolean
  readonly added: ReadonlyArray<string>
  readonly closedTask: boolean
  readonly closedLine: string
}): ExecutionOutcome => {
  if (input.step) {
    return {
      kind: EXECUTION_OUTCOME.finished,
      detail: ENDING_DETAIL.step,
      text: input.plain.text.trim() || input.added.join("\n")
    }
  }
  if (
    input.closedTask &&
    input.plain.kind === EXECUTION_OUTCOME.silent &&
    input.plain.detail === ENDING_DETAIL.empty &&
    input.closedLine !== ""
  ) {
    return {
      kind: EXECUTION_OUTCOME.finished,
      detail: null,
      text: input.closedLine
    }
  }
  return input.plain
}

const keepError = (sql: SqlClient.SqlClient, runId: string, cause: unknown) =>
  sql`UPDATE run_endings SET delivery_error = ${serializeOperationalCause(cause)} WHERE run_id = ${runId}`.pipe(
    Effect.asVoid
  )

export const purposeOf = Effect.fn("RunEnding.purpose")(function* (
  sql: SqlClient.SqlClient,
  origin: RunOrigin | undefined
) {
  if (origin === undefined) return ENDING_PURPOSE.chat
  switch (origin.kind) {
    case RUN_ORIGIN.task:
      return ENDING_PURPOSE.taskExecution
    case RUN_ORIGIN.chat:
    case RUN_ORIGIN.unrecorded:
      return ENDING_PURPOSE.chat
    case RUN_ORIGIN.automation: {
      const rows = yield* sql<{
        readonly purpose: string
      }>`SELECT purpose FROM scheduled_tasks WHERE task_id = ${origin.automation_id}`
      return isUserAutomationPurpose(rows[0]?.purpose)
        ? ENDING_PURPOSE.userAutomation
        : ENDING_PURPOSE.system
    }
  }
})

const automationRunRepeats = Effect.fn("RunEnding.repeats")(function* (
  sql: SqlClient.SqlClient,
  runId: string
) {
  const rows = yield* sql<{
    readonly triggers: string | null
    readonly source: string | null
    readonly again: number
  }>`SELECT automation.triggers,
      json_extract(attempt.trigger_json, '$.source') AS source,
      EXISTS (SELECT 1 FROM automation_runs AS earlier
        WHERE earlier.task_id = attempt.task_id AND earlier.id < attempt.id
          AND COALESCE(json_extract(earlier.trigger_json, '$.source'), '') <> 'manual') AS again
    FROM automation_runs AS attempt
    JOIN scheduled_tasks AS automation ON automation.task_id = attempt.task_id
    WHERE attempt.chat_run_id = ${runId}
    ORDER BY attempt.id DESC LIMIT 1`
  const row = rows[0]
  if (row === undefined || row.source === AUTOMATION_TRIGGER_SOURCE.manual) return false
  return (
    row.again === 1 ||
    (row.triggers !== null && automationRepeats(parseJsonTextOrUndefined(row.triggers)))
  )
})

const taskDoneBefore = Effect.fn("RunEnding.taskDoneBefore")(function* (
  sql: SqlClient.SqlClient,
  itemId: string,
  runId: string
) {
  const rows = yield* sql`SELECT 1 FROM space_task_events
    WHERE item_id = ${itemId} AND event_type = 'done' AND (run_ref IS NULL OR run_ref <> ${runId})
      AND event_id > COALESCE((SELECT MAX(event_id) FROM space_task_events
        WHERE item_id = ${itemId} AND event_type IN ('reopened', 'unblocked')), 0)
    LIMIT 1`
  return rows.length > 0
})

const decideOccurrenceEndings = Effect.fn("RunEnding.decideOccurrence")(function* (
  sql: SqlClient.SqlClient,
  run: EndedAutomationRun
) {
  if (run.chatSessionId === null) return
  yield* sql`UPDATE run_endings SET decided = 1
    WHERE decided = 0 AND run_id IN (
      SELECT chat.run_id FROM chat_runs AS chat
      WHERE chat.session_id = ${run.chatSessionId}
        AND json_extract(chat.metadata_json, '$.run_context.origin') =
          json((SELECT origin FROM automation_runs WHERE id = ${run.id})))`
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
    const decided =
      yield* sql`UPDATE run_endings SET decided = 1 WHERE run_id = ${runId} AND decided = 0
      RETURNING purpose, status, detail, text, place, place_kind, occurred_at, shown`
    if (decided[0] === undefined) continue
    yield* Schema.decodeUnknownEffect(StoredEndingSchema)(decided[0]).pipe(
      Effect.flatMap((row) =>
        deliverStored(
          sql,
          {
            runId,
            purpose: row.purpose,
            outcome: { kind: row.status, detail: row.detail, text: row.text },
            place: row.place,
            placeKind: row.place_kind,
            occurredAt: row.occurred_at,
            shown: row.shown === 1,
            decided: true
          },
          sessionEvents
        )
      ),
      Effect.catch((cause) => keepError(sql, runId, cause)),
      Effect.catchDefect((defect) => keepError(sql, runId, defect))
    )
  }
})

const deliverStored = Effect.fn("RunEnding.deliverStored")(function* (
  sql: SqlClient.SqlClient,
  record: EndingRecord,
  sessionEvents?: SessionLifecycleEvents["Service"]
) {
  const address = yield* addressOfRun(sql, record.runId)
  if (address === undefined) return
  yield* deliver(sql, {
    record,
    address,
    now: record.occurredAt,
    ...(sessionEvents === undefined ? {} : { sessionEvents })
  })
})

const factsOf = Effect.fn("RunEnding.facts")(function* (sql: SqlClient.SqlClient, runId: string) {
  const quiet =
    (yield* sql`SELECT 1 FROM chat_runs AS run WHERE run.run_id = ${runId}
    AND ${quietRunOutcome(sql, "run")}`).length > 0
  const news =
    (yield* sql`SELECT 1 FROM chat_runs AS run WHERE run.run_id = ${runId}
    AND ${newsRunOutcome(sql, "run")}`).length > 0
  const changed =
    (yield* sql`SELECT 1 FROM chat_runs AS run WHERE run.run_id = ${runId}
    AND ${changedRunOutcome(sql, "run")}`).length > 0
  const question = (yield* sql<{
    readonly question_id: string
    readonly prompt: string | null
  }>`SELECT question_id, json_extract(content, '$.prompt') AS prompt FROM run_questions
    WHERE run_id = ${runId} AND resolution IS NULL AND closed_at IS NULL LIMIT 1`)[0]
  const approval =
    question === undefined
      ? (yield* sql<{
          readonly tool_call_id: string
          readonly tool_name: string
          readonly preview: string | null
        }>`SELECT tool_call_id, tool_name, preview FROM pending_approvals
          WHERE run_id = ${runId} AND status = 'pending' LIMIT 1`)[0]
      : undefined
  const blocked = (yield* sql<{ readonly kind: string | null }>`SELECT
      json_extract(evidence_json, '$.automation_outcome.kind') AS kind
    FROM run_sidecars WHERE run_id = ${runId}`)[0]
  return {
    quiet,
    news,
    changed,
    ask: question?.question_id ?? approval?.tool_call_id ?? null,
    askLine: askLineOf(question, approval),
    blockedKind: blocked?.kind ?? null
  } satisfies Facts
})

const askLineOf = (
  question: { readonly prompt: string | null } | undefined,
  approval: { readonly tool_name: string; readonly preview: string | null } | undefined
): string => {
  if (question !== undefined) return question.prompt ?? "a question"
  if (approval === undefined) return ""
  const use = `approval to use ${approval.tool_name}`
  return approval.preview === null ? use : `${use}: ${approval.preview}`
}

const wakeAdded = Effect.fn("RunEnding.wakeAdded")(function* (
  sql: SqlClient.SqlClient,
  itemId: string,
  runId: string
) {
  const closed = yield* sql`SELECT 1 FROM space_task_events
    WHERE item_id = ${itemId} AND run_ref = ${runId}
      AND event_type IN ('done', 'cancelled') LIMIT 1`
  if (closed.length > 0) return []
  const task = (yield* sql<{ readonly state: string | null }>`
    SELECT continuation_context AS state FROM space_tasks
    WHERE item_id = ${itemId}`)[0]
  if (task === undefined) return []
  const record = yield* readTaskState(task.state)
  if (record?.run_id !== runId || record.added === undefined) return []
  return [...record.added.done, ...record.added.decided]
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
  const lateMove = yield* applySpaceMoveAtRunEnd({
    sql: writer.sql,
    runId
  })
  if (lateMove !== undefined) {
    const [origin] = yield* writer.sql<{ readonly session_id: string }>`
      SELECT call.session_id FROM tool_calls AS call
      JOIN chat_runs AS ending ON ending.run_id = ${runId}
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
