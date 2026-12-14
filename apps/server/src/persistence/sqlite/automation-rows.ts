import type { Row } from "effect/unstable/sql/SqlConnection"
import type { SqlClient, Statement } from "effect/unstable/sql"
import type { SqlError } from "effect/unstable/sql/SqlError"
import { AUTOMATION_APPROVAL } from "@arden-hq/protocol/permissions"
import {
  AUTOMATION_EVENT_TYPE,
  AUTOMATION_OCCURRENCE,
  AUTOMATION_RUN_SKIP_REASON,
  type AutomationContextMode,
  type AutomationRun,
  type AutomationToolScope,
  type AutomationTrigger,
  type AutomationTriggerContext,
  type EventAutomationTrigger,
  isAutomationEventType,
  TRIGGER_TYPE
} from "@arden-hq/protocol/automations"
import {
  AutomationRunSchema,
  AutomationRunSkipSchema,
  AutomationSkipRunWithEventSchema,
  AutomationToolScopeSchema,
  AutomationTriggerContextSchema
} from "@arden-hq/protocol/effect/automations"
import { TaskWorkModeSchema } from "@arden-hq/protocol/effect/spaces/work"
import { Effect, Result, Schema, type SchemaAST } from "effect"
import { RUN_ORIGIN } from "@arden-hq/protocol/runs"
import { RUN_CAPABILITY } from "../../execution/policy.js"

import type { EventBatch } from "../automations/event-batch.js"
import type { PersistenceDeps } from "./deps.js"
import {
  AutomationId,
  SYSTEM_HANDLER,
  type AutomationRules,
  type AutomationTriggerEvent,
  type SystemAutomationSpec,
  type TriggersSource
} from "../automations/model.js"
import {
  AutomationSubjectSchema,
  JOB_SUBJECT_KIND,
  SpaceId,
  TaskItemId,
  taskJobId,
  TaskSubjectSchema
} from "../space-job-id.js"
import { HandlerItemSchema } from "../automations/handler-item.js"
import { JOB_PURPOSE, type JobClassification, JobPurposeSchema } from "../job-classification.js"
import { RunOriginSchema } from "../runs/stored-context.js"
import { STORE_REASON } from "../errors.js"
import { batchedEventOf, producerAutomationId } from "../automations/event-cause.js"
import { decodeJson, encodeJson, type JsonColumnError } from "./json.js"
import { inArdenWords } from "../restart-notice.js"
import { preserveOrMap } from "./store-helpers.js"
import { runOnlyIfSentences } from "../automations/event-words.js"
import { shownRunStatus } from "./automation-run-outcome.js"
import { taskStandsSql } from "./work-records.js"
import {
  type AutomationQueueSource,
  AutomationStoreError,
  type StoredAutomationRunSkip
} from "../automations/store.js"

export const listensForEvents = (
  sql: SqlClient.SqlClient,
  table: Statement.Fragment
): Statement.Statement<Row> => sql`(${table}.enabled = 1 OR ${table}.paused_at IS NOT NULL)`

export const queuedEventType = (
  sql: SqlClient.SqlClient,
  context: Statement.Fragment = sql`context`
): Statement.Statement<Row> =>
  sql`json_extract(${context}, '$.trigger_context_snapshot.event_type')`

export const eventBatchOf = (
  context: QueueContext,
  pausedSince?: string
): EventBatch | undefined => {
  if (context.event_batch !== undefined)
    return { ...context.event_batch, overflow: context.event_batch.overflow ?? [] }
  const snapshot = context.trigger_context_snapshot
  if (snapshot?.source !== AUTOMATION_OCCURRENCE.event) return undefined
  const event = batchedEventOf(snapshot)
  return {
    events: [
      context.run_only_if === undefined ? event : { ...event, run_only_if: context.run_only_if }
    ],
    overflow: [],
    omitted: 0,
    ...(pausedSince === undefined ? {} : { paused_since: pausedSince })
  }
}

export const listensFor = (input: {
  readonly pausedAt: string | null
  readonly eventType: string
}): boolean => input.pausedAt === null || input.eventType !== AUTOMATION_EVENT_TYPE.chat_quiet

export const batchSize = (batch: QueueContext["event_batch"]): number =>
  batch === undefined ? 1 : batch.events.length + (batch.overflow?.length ?? 0)

export const matchEvent = (
  rules: AutomationRules["Service"],
  triggers: ReadonlyArray<AutomationTrigger>,
  event: AutomationTriggerEvent
): { matched: EventAutomationTrigger[]; runOnlyIf: readonly [string, ...string[]] | undefined } => {
  const matched = triggers.filter(
    (t): t is EventAutomationTrigger =>
      t.type === TRIGGER_TYPE.event && rules.eventMatches(t, event)
  )
  return { matched, runOnlyIf: matched.length > 0 ? runOnlyIfSentences(matched) : undefined }
}

export const eventFromSnapshot = (context: QueueContext): AutomationTriggerEvent | undefined => {
  const snapshot = context.trigger_context_snapshot
  if (
    snapshot?.source !== AUTOMATION_OCCURRENCE.event ||
    !isAutomationEventType(snapshot.event_type)
  )
    return undefined
  return {
    eventType: snapshot.event_type,
    eventKey: snapshot.event_key,
    producedBy: producerAutomationId(snapshot.produced_by),
    chainDepth: snapshot.chain_depth,
    context: snapshot.context
  }
}

export interface AutomationRunRow {
  readonly id: number
  readonly task_id: string
  readonly chat_run_id: string | null
  readonly chat_session_id: string | null
  readonly context_mode: AutomationContextMode
  readonly started_at: string
  readonly ended_at: string | null
  readonly outcome: string | null
  readonly result: string | null
  readonly error: string | null
  readonly skip_json: string | null
}

const chatOf = (row: AutomationRunRow) => {
  if (row.chat_run_id !== null)
    return { kind: "chat_run", session_id: row.chat_session_id, run_id: row.chat_run_id } as const
  return row.chat_session_id === null
    ? ({ kind: "none" } as const)
    : ({ kind: "chat", session_id: row.chat_session_id } as const)
}

const outputOf = (result: string | null, error: string | null) => {
  if (result === null) return error === null ? { kind: "none" } : { kind: "error", error }
  return error === null ? { kind: "result", result } : { kind: "result_and_error", result, error }
}

export const SkippedWakeSchema = Schema.Struct({
  prompt: Schema.String,
  run_with_event: AutomationSkipRunWithEventSchema
})

export const skipRan = (
  sql: SqlClient.SqlClient,
  skippedRunId: number | undefined,
  taskId: string,
  runId: number
): Effect.Effect<ReadonlyArray<Row>, SqlError> =>
  skippedRunId === undefined
    ? Effect.succeed([])
    : sql`UPDATE automation_runs
        SET skip_json = json_set(skip_json, '$.run_with_event', json_object('kind', 'started',
          'at', json_extract(skip_json, '$.run_with_event.at'), 'run_id', ${runId}))
        WHERE id = ${skippedRunId} AND task_id = ${taskId}
          AND json_extract(skip_json, '$.run_with_event.kind') IN ('queued', 'started')`

export const askedToRun = AutomationSkipRunWithEventSchema.isAnyOf(["queued", "started"])

export const automationRunOfRow = (
  row: AutomationRunRow
): Effect.Effect<AutomationRun, Schema.SchemaError | JsonColumnError> =>
  Effect.gen(function* () {
    const base = {
      id: row.id,
      task_id: row.task_id,
      context_mode: row.context_mode,
      started_at: row.started_at
    }
    const result = inArdenWords(row.result)
    if (row.skip_json !== null)
      return {
        ...base,
        status: "skipped",
        ended_at: row.ended_at,
        result,
        skip: yield* decodeJson(AutomationRunSkipSchema, row.skip_json)
      }
    const ran = {
      ...base,
      status: yield* shownRunStatus(row.outcome),
      chat: chatOf(row),
      output: outputOf(result, inArdenWords(row.error))
    }
    return row.outcome === null ? ran : { ...ran, ended_at: row.ended_at }
  }).pipe(
    Effect.flatMap((run) => Schema.decodeUnknownEffect(AutomationRunSchema)(run)),
    Effect.map((run): AutomationRun => run)
  )

export const skipEnd = (
  skip: StoredAutomationRunSkip
): {
  readonly outcome: "skipped:prefilter"
  readonly result: "Run only if said no to this event; no run started."
} => {
  switch (skip.reason) {
    case AUTOMATION_RUN_SKIP_REASON.prefilter:
      return {
        outcome: "skipped:prefilter",
        result: "Run only if said no to this event; no run started."
      } as const
  }
}

export const countsAsRun = (
  sql: SqlClient.SqlClient,
  run: Statement.Fragment
): Statement.Statement<Row> =>
  sql`(CASE WHEN ${run}.outcome IS NULL
      THEN ${run}.skip_json IS NULL AND ${run}.disposition IS NOT 'superseded'
      ELSE ${run}.outcome <> 'superseded' AND ${run}.outcome NOT GLOB 'skipped:*' END)`

export const openRunSince = (
  sql: SqlClient.SqlClient,
  automationId: Statement.Fragment
): Statement.Statement<Row> =>
  sql`(SELECT MIN(open_run.started_at) FROM automation_runs AS open_run
    WHERE open_run.status = 'running' AND open_run.task_id = ${automationId})`

export const jobHeldSince = (sql: SqlClient.SqlClient, task: string): Statement.Statement<Row> =>
  sql`${sql.literal(task)}.job_held_since`

const ContextModeSchema = Schema.Literals(["fresh", "continue", "fork"])

const WorkOwnerSchema = Schema.Union([
  Schema.Struct({
    ...AutomationSubjectSchema.fields,
    key: AutomationId,
    purpose: Schema.Literals(["user_automation", "system"]),
    authored: Schema.Struct({
      ref: Schema.String,
      name: Schema.String,
      prompt: Schema.String,
      model: Schema.NullOr(Schema.String),
      contextMode: ContextModeSchema,
      chatId: Schema.NullOr(Schema.String),
      chatOrigin: Schema.NullOr(Schema.String),
      handler: Schema.NullOr(Schema.String),
      triggers: Schema.String,
      cooldownMinutes: Schema.NullOr(Schema.Number),
      instructionRevisionId: Schema.NullOr(Schema.Number)
    }),
    policy: Schema.Struct({ toolScope: AutomationToolScopeSchema, autoApprove: Schema.Boolean }),
    state: Schema.Struct({
      enabled: Schema.Boolean,
      heldSince: Schema.NullOr(Schema.String),
      nextRunAt: Schema.NullOr(Schema.String),
      lastRunAt: Schema.NullOr(Schema.String),
      lastResult: Schema.NullOr(Schema.String)
    })
  }),
  Schema.Struct({
    ...TaskSubjectSchema.fields,
    key: AutomationId,
    spaceId: Schema.NullOr(SpaceId),
    text: Schema.String,
    workMode: TaskWorkModeSchema,
    stands: Schema.Boolean,
    chatId: Schema.NullOr(Schema.String)
  })
])

export type WorkOwner = typeof WorkOwnerSchema.Type
export type DefinitionOwner = Extract<WorkOwner, { readonly kind: "automation" }>

export const ownerJoin = (
  sql: SqlClient.SqlClient,
  key: Statement.Fragment = sql`queue.task_id`
): Statement.Fragment => sql`
  LEFT JOIN scheduled_tasks AS task
    ON task.task_id = ${key} AND task.purpose IN ('user_automation', 'system')
  LEFT JOIN space_job_keys AS job_key
    ON task.task_id IS NULL AND job_key.automation_id = ${key}
  LEFT JOIN space_tasks AS item ON item.item_id = job_key.item_id`

export const hasOwner = (sql: SqlClient.SqlClient): Statement.Fragment =>
  sql`(task.task_id IS NOT NULL OR item.item_id IS NOT NULL)`

const jsonBool = (sql: SqlClient.SqlClient, value: Statement.Fragment) =>
  sql`json(CASE WHEN ${value} THEN 'true' ELSE 'false' END)`

export const ownerJson = (
  sql: SqlClient.SqlClient,
  key: Statement.Fragment = sql`queue.task_id`
): Statement.Fragment => sql`CASE
  WHEN task.task_id IS NOT NULL THEN json_object(
    'kind', 'automation', 'key', task.task_id, 'automationId', task.task_id, 'purpose', task.purpose,
    'authored', json_object(
      'ref', task.automation_ref, 'name', task.name, 'prompt', task.prompt, 'model', task.model,
      'contextMode', task.context_mode, 'chatId', task.thread_id,
      'chatOrigin', (SELECT set_chat.origin_automation_id FROM sessions AS set_chat
        WHERE set_chat.session_id = task.thread_id),
      'handler', task.handler, 'triggers', task.triggers,
      'cooldownMinutes', task.cooldown_minutes, 'instructionRevisionId', task.instruction_revision_id),
    'policy', json_object('toolScope', task.tool_scope,
      'autoApprove', ${jsonBool(sql, sql`task.auto_approve = 1`)}),
    'state', json_object('enabled', ${jsonBool(sql, sql`task.enabled = 1`)},
      'heldSince', ${jobHeldSince(sql, "task")}, 'nextRunAt', task.next_run_at,
      'lastRunAt', task.last_run_at, 'lastResult', task.last_result))
  WHEN item.item_id IS NOT NULL THEN json_object(
    'kind', 'task', 'key', ${key}, 'itemId', item.item_id, 'spaceId', item.space_id,
    'text', item.text, 'workMode', item.work_mode, 'stands', ${jsonBool(sql, taskStandsSql(sql, "item"))},
    'chatId', (SELECT own.session_id FROM sessions AS own
      WHERE own.origin_automation_id = ${key} AND own.session_type = 'channel' AND own.archived_at IS NULL
      ORDER BY own.started_at, own.session_id LIMIT 1))
END`

export type StoreOperation = AutomationStoreError["operation"]

export type AutomationRow = JobClassification & {
  readonly task_id: string
  readonly automation_ref: string
  readonly name: string
  readonly description: string | null
  readonly description_source: DescriptionSource | null
  readonly prompt: string
  readonly model: string | null
  readonly context_mode: AutomationContextMode
  readonly triggers: string
  readonly trigger_last_id: number
  readonly enabled: number
  readonly created_at: string
  readonly last_run_at: string | null
  readonly next_run_at: string | null
  readonly last_result: string | null
  readonly running_since: string | null
  readonly auto_approve: number
  readonly handler: string | null
  readonly builtin: number
  readonly cooldown_minutes: number | null
  readonly thread_id: string | null
  readonly thread_origin_automation_id: string | null
  readonly own_chat_id: string | null
  readonly tool_scope: string
  readonly triggers_source: TriggersSource | null
  readonly prompt_author: string | null
  readonly instruction_revision_id: number | null
}

export interface QueueEntry {
  readonly id: number
  readonly task_id: string
  readonly source: AutomationQueueSource
  readonly context: string
  readonly created_at: string
}

export interface QueueClaim {
  readonly claimed_at: string | null
  readonly hold_started_at: string | null
  readonly lease_expires_at: string | null
  readonly attempt_count: number
  readonly next_attempt_at: string | null
}

export const queueColumns = (sql: SqlClient.SqlClient): Statement.Fragment => sql`
  queue.id, queue.task_id, queue.source, queue.context, queue.created_at,
  queue.claimed_at, queue.hold_started_at, queue.lease_expires_at, queue.attempt_count,
  queue.next_attempt_at`

const BoundAttemptSchema = Schema.Struct({
  purpose: JobPurposeSchema,
  origin: Schema.fromJsonString(RunOriginSchema),
  itemId: Schema.NullOr(TaskItemId),
  generation: Schema.NullOr(Schema.Number),
  handler: Schema.NullOr(Schema.String),
  contextMode: ContextModeSchema
})
export type BoundAttempt = typeof BoundAttemptSchema.Type

export const boundAttemptJson = (sql: SqlClient.SqlClient, attempt: string): Statement.Fragment => {
  const run = sql.literal(attempt)
  return sql`json_object('purpose', ${run}.purpose, 'origin', ${run}.origin,
    'itemId', ${run}.item_id, 'generation', ${run}.task_generation,
    'handler', ${run}.handler, 'contextMode', ${run}.context_mode)`
}

export interface OwnerPolicy {
  readonly toolScope: AutomationToolScope
  readonly approval:
    | { readonly kind: typeof AUTOMATION_APPROVAL.own; readonly autoApprove: boolean }
    | { readonly kind: typeof AUTOMATION_APPROVAL.space }
}

export const ownerPolicy = (owner: WorkOwner): OwnerPolicy => {
  if (owner.kind === JOB_SUBJECT_KIND.automation) {
    if (owner.authored.handler === SYSTEM_HANDLER.postPrep)
      return { toolScope: RUN_CAPABILITY.prep, approval: { kind: "space" } }
    return {
      toolScope: owner.policy.toolScope,
      approval: { kind: "own", autoApprove: owner.policy.autoApprove }
    }
  }
  return {
    toolScope: RUN_CAPABILITY.space,
    approval: owner.spaceId === null ? { kind: "own", autoApprove: false } : { kind: "space" }
  }
}

const decodeOwnerJson = Schema.decodeUnknownEffect(Schema.fromJsonString(WorkOwnerSchema))

export const decodeOwner = (
  row: { readonly task_id: string; readonly owner: string | null },
  operation: StoreOperation
): Effect.Effect<WorkOwner | undefined, AutomationStoreError> =>
  row.owner === null
    ? Effect.succeed(undefined)
    : decodeOwnerJson(row.owner).pipe(
        Effect.mapError(
          automationCorrupt(operation, "Stored Automation job owner is corrupt", row.task_id)
        )
      )

const decodeBoundJson = Schema.decodeUnknownEffect(Schema.fromJsonString(BoundAttemptSchema))

const boundAgrees = (bound: BoundAttempt, key: string): boolean => {
  const { origin } = bound
  return bound.purpose === JOB_PURPOSE.taskExecution
    ? origin.kind === RUN_ORIGIN.task &&
        origin.item_id === bound.itemId &&
        bound.generation !== null &&
        key === taskJobId(origin.item_id)
    : origin.kind === RUN_ORIGIN.automation &&
        origin.automation_id === key &&
        bound.itemId === null &&
        bound.generation === null
}

export const decodeBoundAttempt = (
  row: { readonly task_id: string; readonly bound: string },
  operation: StoreOperation
): Effect.Effect<BoundAttempt, AutomationStoreError> =>
  decodeBoundJson(row.bound).pipe(
    Effect.mapError(
      automationCorrupt(operation, "Stored Automation run identity is corrupt", row.task_id)
    ),
    Effect.filterOrFail(
      (bound) => boundAgrees(bound, row.task_id),
      () =>
        storeError(operation, "corrupt", "Stored Automation run identity is corrupt", row.task_id)
    )
  )

export const decodeOwnedAttempt = Effect.fn("AutomationRows.decodeOwnedAttempt")(function* (
  row: { readonly task_id: string; readonly bound: string },
  owner: WorkOwner,
  operation: "claim" | "renew"
) {
  const bound = yield* decodeBoundAttempt(row, operation)
  if (classificationOf(owner).purpose !== bound.purpose)
    return yield* storeError(
      operation,
      "conflict",
      "Automation job owner is not what its attempt was started as",
      row.task_id
    )
  return bound
})

export const readWorkOwner = Effect.fn("AutomationRows.readWorkOwner")(function* (
  sql: SqlClient.SqlClient,
  key: string
) {
  const [row] = yield* sql<{ readonly owner: string | null }>`
    SELECT ${ownerJson(sql)} AS owner FROM (SELECT ${key} AS task_id) AS queue ${ownerJoin(sql)}`
  return row?.owner == null ? undefined : yield* decodeOwnerJson(row.owner)
})

export const isDefinition = (owner: WorkOwner | undefined): owner is DefinitionOwner =>
  owner?.kind === JOB_SUBJECT_KIND.automation

export const ownerIsOn = (owner: WorkOwner): boolean =>
  owner.kind === JOB_SUBJECT_KIND.automation ? owner.state.enabled : owner.stands

export const classificationOf = (owner: WorkOwner): JobClassification =>
  owner.kind === JOB_SUBJECT_KIND.automation
    ? { purpose: owner.purpose, owner_space_id: null, owner_task_id: null }
    : { purpose: "task_execution", owner_space_id: owner.spaceId, owner_task_id: owner.itemId }

export const DESCRIPTION_SOURCE = { manual: "manual", generated: "generated" } as const
type DescriptionSource = (typeof DESCRIPTION_SOURCE)[keyof typeof DESCRIPTION_SOURCE]

export const strict: SchemaAST.ParseOptions = { onExcessProperty: "error" }

export const storeError = (
  operation: StoreOperation,
  reason: AutomationStoreError["reason"],
  message: string,
  automationId?: string,
  cause?: unknown
): AutomationStoreError =>
  new AutomationStoreError({
    operation,
    reason,
    message,
    ...(automationId === undefined ? {} : { automationId }),
    ...(cause === undefined ? {} : { cause })
  })

export const automationStorage =
  (
    operation: StoreOperation,
    message: string,
    automationId?: string
  ): ((cause: unknown) => AutomationStoreError) =>
  (cause) =>
    storeError(operation, "storage", message, automationId, cause)

export const automationCorrupt =
  (
    operation: StoreOperation,
    message: string,
    automationId?: string
  ): ((cause: unknown) => AutomationStoreError) =>
  (cause) =>
    storeError(operation, "corrupt", message, automationId, cause)

export const preserveAutomationError = (
  operation: StoreOperation,
  message: string,
  automationId?: string
): ((cause: unknown) => AutomationStoreError) =>
  preserveOrMap(
    (e): e is AutomationStoreError => e instanceof AutomationStoreError,
    automationStorage(operation, message, automationId)
  )

export const automationIdEffect = (
  automationId: string,
  operation: StoreOperation
): Effect.Effect<string, AutomationStoreError> =>
  Schema.decodeUnknownEffect(Schema.Trim.check(Schema.isMinLength(1)))(automationId).pipe(
    Effect.mapError((cause) =>
      storeError(operation, "invalid", "Automation id must not be empty", undefined, cause)
    )
  )

export const skipCorrupt = <Row, A, R>(options: {
  readonly rows: ReadonlyArray<Row>
  readonly decode: (row: Row) => Effect.Effect<A, AutomationStoreError, R>
  readonly skipped: (row: Row) => Record<string, string | number>
  readonly what: string
}): Effect.Effect<Array<A>, AutomationStoreError, R> =>
  Effect.filterMapEffect(options.rows, (row) =>
    options.decode(row).pipe(
      Effect.map(Result.succeed),
      Effect.catchIf(
        (error) => error.reason === STORE_REASON.corrupt,
        (error) =>
          Effect.logWarning(`Skipped ${options.what} that no longer decodes`).pipe(
            Effect.annotateLogs({ ...options.skipped(row), store_message: error.message }),
            Effect.as(Result.failVoid)
          )
      )
    )
  )

export const systemSpecOf = (
  rules: Pick<AutomationRules["Service"], "systemSpec">,
  row: Pick<AutomationRow, "task_id" | "handler">,
  operation: StoreOperation
): Effect.Effect<SystemAutomationSpec, AutomationStoreError> => {
  const spec = row.handler === null ? undefined : rules.systemSpec(row.handler)
  return spec === undefined
    ? Effect.fail(
        storeError(
          operation,
          "corrupt",
          `System Automation has no registered handler: ${row.handler ?? "none"}`,
          row.task_id
        )
      )
    : Effect.succeed(spec)
}

export type AutomationStoreDeps = Pick<
  PersistenceDeps,
  "writer" | "sessionEvents" | "reader" | "diagnostics"
> & {
  readonly rules: AutomationRules["Service"]
}

const BatchedEventSchema = Schema.Struct({
  event_type: Schema.NonEmptyString,
  event_key: Schema.NonEmptyString,
  queued_at: Schema.String,
  produced_by: Schema.NullOr(Schema.NonEmptyString),
  chain_depth: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  context: Schema.Record(Schema.String, Schema.Json),
  run_only_if: Schema.optionalKey(Schema.NonEmptyArray(Schema.String))
})

export const QueueContextSchema = Schema.Struct({
  scheduled_for: Schema.NullOr(Schema.String),
  automation_run_id: Schema.NullOr(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
  trigger_context_snapshot: Schema.optionalKey(AutomationTriggerContextSchema),
  trigger_context: Schema.optionalKey(Schema.String),
  triggering_change: Schema.optionalKey(Schema.String),
  run_only_if: Schema.optionalKey(Schema.NonEmptyArray(Schema.String)),
  screened_rules: Schema.optionalKey(Schema.NonEmptyArray(Schema.String)),
  event_batch: Schema.optionalKey(
    Schema.Struct({
      events: Schema.NonEmptyArray(BatchedEventSchema),
      overflow: Schema.optionalKey(Schema.Array(BatchedEventSchema)),
      omitted: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
      unchecked: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
      paused_since: Schema.optionalKey(Schema.String)
    })
  ),
  from_skipped_run: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
  person_change_at: Schema.optionalKey(Schema.String),
  handler_item: Schema.optionalKey(HandlerItemSchema)
})
export type QueueContext = typeof QueueContextSchema.Type

export const decodeQueueContext = (
  row: Pick<QueueEntry, "context" | "task_id">,
  operation: StoreOperation
): Effect.Effect<QueueContext, AutomationStoreError> =>
  decodeJson(QueueContextSchema, row.context).pipe(
    Effect.mapError(
      automationCorrupt(operation, "Stored Automation job context is corrupt", row.task_id)
    )
  )

export const encodeQueueContext = (
  context: QueueContext,
  operation: StoreOperation,
  automationId: string
): Effect.Effect<string, AutomationStoreError> =>
  encodeJson(QueueContextSchema, context).pipe(
    Effect.mapError(
      automationStorage(operation, "Could not encode the Automation job context", automationId)
    )
  )

export const triggerContextForClaim = ({
  context,
  source,
  createdAt: queued_at
}: {
  readonly context: QueueContext
  readonly source: AutomationQueueSource
  readonly createdAt: string
}): AutomationTriggerContext | undefined => {
  if (context.trigger_context_snapshot !== undefined) return context.trigger_context_snapshot
  if (source === AUTOMATION_OCCURRENCE.manual || source === AUTOMATION_OCCURRENCE.wake)
    return { source, queued_at }
  if (source === AUTOMATION_OCCURRENCE.scheduled && context.scheduled_for !== null)
    return { source: "scheduled", queued_at, scheduled_for: context.scheduled_for }
  return undefined
}

const occurrenceCauses = (context: QueueContext) => {
  const snapshot = context.trigger_context_snapshot
  if (snapshot === undefined) return []
  return snapshot.source === AUTOMATION_OCCURRENCE.coalesced ? snapshot.causes : [snapshot]
}

export const answersSchedule = (context: QueueContext, source: AutomationQueueSource): boolean =>
  source === AUTOMATION_OCCURRENCE.scheduled ||
  occurrenceCauses(context).some((cause) => cause.source === AUTOMATION_OCCURRENCE.scheduled)

export const consumeIdleInput = Effect.fn("AutomationOccurrence.consumeIdleInput")(function* ({
  sql,
  automationId,
  context
}: {
  readonly sql: SqlClient.SqlClient
  readonly automationId: string
  readonly context: QueueContext
}) {
  const sequences = occurrenceCauses(context).flatMap((cause) =>
    cause.source === AUTOMATION_OCCURRENCE.idle ? [cause.input_sequence] : []
  )
  if (sequences.length === 0) return
  yield* sql`UPDATE automation_idle_state
    SET consumed_input_sequence = MAX(consumed_input_sequence, ${Math.max(...sequences)})
    WHERE task_id = ${automationId}`
})
