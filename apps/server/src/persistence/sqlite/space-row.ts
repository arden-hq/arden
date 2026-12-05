import type { AutomationTriggerContext } from "@arden-hq/protocol/automations"
import type { Row } from "effect/unstable/sql/SqlConnection"
import type { SqlClient, Statement } from "effect/unstable/sql"
import type { SqlError } from "effect/unstable/sql/SqlError"
import { Effect, Schema } from "effect"
import { IsoDateTimeStringSchema } from "@arden-hq/protocol/effect/common"
import {
  SpaceKindSchema,
  SpaceProactivitySchema,
  TaskInferencePolicySchema
} from "@arden-hq/protocol/effect/spaces"
import { sha256Hex } from "@arden-hq/std/hash"

import type { SessionLifecycleEventError } from "../sessions/events.js"
import type { SpaceJobRecoveryCursor } from "./space-jobs.js"
import type { UnitOfWork } from "../unit-of-work.js"
import { INSTRUCTIONS_SOURCE, SpaceStoreError } from "../spaces/store.js"
import { SpaceId } from "../space-job-id.js"
import { StoredMarkLookSchema } from "../spaces/mark.js"
import { activeRunStatusList } from "./status-sets.js"
import { decodeJson, type JsonColumnError } from "./json.js"
import { sessionDescendants } from "./tree-walk.js"
import { taskConversationSql, taskHasHold } from "./work-records.js"
import { wakeCause } from "../automations/event-cause.js"

export const chatsFollowJobName = Effect.fn("JobLabels.chatsFollow")(function* (
  sql: SqlClient.SqlClient,
  automationId: string,
  name: string
) {
  yield* sql`UPDATE sessions SET name = ${name}
    WHERE origin_automation_id = ${automationId} AND session_type = 'channel'
      AND name IS NOT ${name}
      AND name IS (SELECT name FROM scheduled_tasks WHERE task_id = ${automationId})`
})

export const renameOwnedJob = Effect.fn("JobLabels.rename")(function* (
  sql: SqlClient.SqlClient,
  automationId: string,
  name: string
) {
  yield* chatsFollowJobName(sql, automationId, name)
  yield* sql`UPDATE scheduled_tasks SET name = ${name} WHERE task_id = ${automationId} AND name IS NOT ${name}`
})

export interface TaskRow {
  readonly item_id: string
  readonly task_ref: string
  readonly space_id: string | null
  readonly home_session_id: string | null
  readonly speaks_in_space_chat: number
  readonly runs_in: "chat" | "background"
  readonly work_mode: "full" | "prep"
  readonly stable_key: string
  readonly text: string
  readonly body: string | null
  readonly continuation_context: string | null
  readonly block_reason: string | null
  readonly status: string
  readonly owner: string
  readonly blocked: number
  readonly held: number
  readonly waiting_on: string | null
  readonly due_at: string | null
  readonly next_attempt_at: string | null
  readonly updated_at: string
  readonly space_name: string | null
  readonly space_ref: string
  readonly space_instructions: string | null
  readonly page_id: string | null
  readonly page_path: string | null
  readonly space_archived_at: string | null
}

export const readJobTask = Effect.fn("SpaceJobSql.taskByItemId")(function* (
  sql: SqlClient.SqlClient,
  itemId: string
) {
  const rows = yield* sql<TaskRow>`
    SELECT item.item_id, item.task_ref, item.space_id, item.home_session_id, item.runs_in, item.work_mode, item.stable_key,
           ${taskConversationSql(sql, sql`item.item_id`)} IS (SELECT conversation.session_id
             FROM space_conversations AS conversation WHERE conversation.space_id = item.space_id)
             AS speaks_in_space_chat,
           item.text, item.body, item.continuation_context,
           (SELECT event.summary FROM space_task_events AS event
            WHERE event.item_id = item.item_id AND event.event_type = 'blocked'
            ORDER BY event.event_id DESC LIMIT 1) AS block_reason,
           item.status, item.owner, item.blocked, item.waiting_on, item.due_at,
           item.next_attempt_at, item.updated_at, ${taskHasHold(sql, sql`item`)} AS held,
           space.name AS space_name, space.space_ref, space.instructions AS space_instructions,
           space.page_id, space.page_path,
           space.archived_at AS space_archived_at
    FROM space_tasks AS item
    LEFT JOIN spaces AS space ON space.space_id = item.space_id
    WHERE item.item_id = ${itemId}
    LIMIT 1
  `
  return rows[0] ?? null
})

export type EventWake = Extract<AutomationTriggerContext, { readonly source: "event" }>

export type WakeCause = Pick<EventWake, "produced_by" | "chain_depth">

export const woken: (producedBy: string | null, chainDepth: number) => WakeCause = wakeCause

export const NO_RUN = woken(null, 0)

export const TASK_WAKER = { run: "run", owner: "owner", continuation: "continuation" } as const

export type TaskWaker =
  | { readonly kind: typeof TASK_WAKER.run; readonly runId: string }
  | { readonly kind: typeof TASK_WAKER.owner }
  | { readonly kind: typeof TASK_WAKER.continuation }

export const taskWaker = (runId: string | undefined): TaskWaker =>
  runId === undefined ? { kind: TASK_WAKER.owner } : { kind: TASK_WAKER.run, runId }

export interface JobState {
  readonly automationId: string
  readonly enabled: boolean
  readonly purpose: "task_execution"
}

type SpaceJobWrite<A> = Effect.Effect<
  A,
  SqlError | JsonColumnError | SessionLifecycleEventError,
  UnitOfWork
>

export interface SpaceJobSql {
  readonly reconcile: (
    now: string,
    cursor: SpaceJobRecoveryCursor | undefined
  ) => SpaceJobWrite<SpaceJobRecoveryCursor | undefined>
  readonly materializeDue: (now: string) => SpaceJobWrite<void>
  readonly stopSpaceTasks: (spaceId: string) => SpaceJobWrite<void>
  readonly queueTaskWake: (
    itemId: string,
    now: string,
    by: TaskWaker,
    fromPerson?: boolean
  ) => SpaceJobWrite<void>
  readonly stopTask: (itemId: string, settlingRunId?: string) => SpaceJobWrite<void>
  readonly keepMoving: (itemId: string, chatRunId: string, now: string) => SpaceJobWrite<void>
  readonly failTask: (
    itemId: string,
    error: string | null,
    now: string,
    chatRunId: string | null
  ) => SpaceJobWrite<void>
}

export const internalRef = (automationId: string): string => {
  const digest = sha256Hex(automationId).slice(0, 12)
  return `internal-job~${digest}`
}

export const mainSpaceId = Effect.fn("MainSpace.id")(function* (sql: SqlClient.SqlClient) {
  const rows = yield* sql<{ readonly space_id: string }>`
    SELECT space_id FROM spaces WHERE kind = 'main'`
  const row = rows[0]
  if (row === undefined) return yield* Effect.die(new Error("The Main Space is missing"))
  return SpaceId.make(row.space_id)
})

export const ownerChatSpace = Effect.fn("MainSpace.ownerChatSpace")(function* (
  sql: SqlClient.SqlClient,
  spaceId: string | null
) {
  return spaceId === null ? yield* mainSpaceId(sql) : SpaceId.make(spaceId)
})

export const mainSpaceIdSql = (sql: SqlClient.SqlClient): Statement.Fragment =>
  sql`(SELECT main.space_id FROM spaces AS main WHERE main.kind = 'main')`

const subtree = (sql: SqlClient.SqlClient, rootId: string) =>
  sessionDescendants(sql, {
    name: "subtree",
    from: sql`SELECT session_id FROM sessions WHERE session_id = ${rootId}`
  })

export const subtreeWorking = (
  sql: SqlClient.SqlClient,
  rootId: string
): Effect.Effect<boolean, SqlError, never> =>
  sql<{ readonly working: number }>`WITH RECURSIVE ${subtree(sql, rootId)}
    SELECT EXISTS (SELECT 1 FROM chat_runs AS run
      WHERE run.session_id IN (SELECT session_id FROM subtree)
        AND run.status IN ${activeRunStatusList}) AS working`.pipe(
    Effect.map((rows) => rows[0]?.working === 1)
  )

export const descendantsFollowRoot = (
  sql: SqlClient.SqlClient,
  rootId: string
): Statement.Statement<Row> => sql`
  WITH RECURSIVE ${subtree(sql, rootId)}
  UPDATE sessions
  SET space_id = (SELECT root.space_id FROM sessions AS root WHERE root.session_id = ${rootId})
  WHERE space_id IS NULL AND session_id IN (SELECT session_id FROM subtree)`

const SpaceRecordSchema = Schema.Struct({
  inference: TaskInferencePolicySchema,
  proactivity: SpaceProactivitySchema,
  space_id: Schema.NonEmptyString,
  space_ref: Schema.NonEmptyString,
  kind: SpaceKindSchema,
  name: Schema.String,
  instructions: Schema.NullOr(Schema.String),
  instructions_source: Schema.NullOr(Schema.Literals(Object.values(INSTRUCTIONS_SOURCE))),
  page_path: Schema.NullOr(Schema.String),
  page_id: Schema.NullOr(Schema.String),
  mark: Schema.NullOr(StoredMarkLookSchema),
  created_at: IsoDateTimeStringSchema,
  updated_at: IsoDateTimeStringSchema,
  archived_at: Schema.NullOr(IsoDateTimeStringSchema)
})

export interface SpaceRow {
  readonly space_id: string
  readonly space_ref: string
  readonly name: string
  readonly instructions: string | null
  readonly instructions_source: string | null
  readonly page_path: string | null
  readonly page_id: string | null
  readonly inference_policy: string
  readonly proactivity: string
  readonly mark: string | null
  readonly kind: string
  readonly created_at: string
  readonly updated_at: string
  readonly archived_at: string | null
}

export const storeError = (
  operation: SpaceStoreError["operation"],
  reason: "invalid" | "conflict" | "storage",
  message: string,
  spaceId?: string,
  cause?: unknown
): SpaceStoreError =>
  new SpaceStoreError({
    operation,
    reason,
    message,
    ...(spaceId === undefined ? {} : { spaceId }),
    ...(cause === undefined ? {} : { cause })
  })

export const decodeRow = Effect.fn("SqliteSpaceStore.decodeRow")(function* (
  row: SpaceRow,
  operation: "list" | "create" | "get" | "update" | "restore" | "page" | "detail" | "overview"
) {
  const mark =
    row.mark === null
      ? null
      : yield* decodeJson(StoredMarkLookSchema, row.mark).pipe(Effect.orElseSucceed(() => null))
  return yield* Schema.decodeUnknownEffect(SpaceRecordSchema)({
    inference: yield* decodeJson(TaskInferencePolicySchema, row.inference_policy).pipe(
      Effect.mapError((cause) =>
        storeError(
          operation,
          "storage",
          "Stored Task inference policy is corrupt",
          row.space_id,
          cause
        )
      )
    ),
    proactivity: row.proactivity,
    space_id: row.space_id,
    space_ref: row.space_ref,
    kind: row.kind,
    name: row.name,
    instructions: row.instructions,
    instructions_source: row.instructions_source,
    page_path: row.page_path,
    page_id: row.page_id,
    mark,
    created_at: row.created_at,
    updated_at: row.updated_at,
    archived_at: row.archived_at
  }).pipe(
    Effect.mapError((cause) =>
      storeError(operation, "storage", "Stored Space row is corrupt", row.space_id, cause)
    )
  )
})
