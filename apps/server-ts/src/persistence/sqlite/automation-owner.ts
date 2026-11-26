import { jobHeldSince } from "./automation-running.js"
import { taskStandsSql } from "./task-wake.js"
import { AutomationToolScopeSchema } from "@arden-hq/protocol/effect/automations"
import { Schema } from "effect"
import { AutomationId } from "../automations/model.js"
import { AutomationSubjectSchema, SpaceId, TaskSubjectSchema } from "../space-job-id.js"
import type { SqlClient, Statement } from "effect/unstable/sql"

export const ContextModeSchema = Schema.Literals(["fresh", "continue", "fork"])

const AuthoredConfigSchema = Schema.Struct({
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
})

const DefinitionPolicySchema = Schema.Struct({
  toolScope: AutomationToolScopeSchema,
  autoApprove: Schema.Boolean
})

const DefinitionStateSchema = Schema.Struct({
  enabled: Schema.Boolean,
  heldSince: Schema.NullOr(Schema.String),
  nextRunAt: Schema.NullOr(Schema.String),
  lastRunAt: Schema.NullOr(Schema.String),
  lastResult: Schema.NullOr(Schema.String)
})

const AutomationOwnerSchema = Schema.Struct({
  ...AutomationSubjectSchema.fields,
  key: AutomationId,
  purpose: Schema.Literals(["user_automation", "system"]),
  authored: AuthoredConfigSchema,
  policy: DefinitionPolicySchema,
  state: DefinitionStateSchema
})

const TaskOwnerSchema = Schema.Struct({
  ...TaskSubjectSchema.fields,
  key: AutomationId,
  spaceId: Schema.NullOr(SpaceId),
  text: Schema.String,
  stands: Schema.Boolean,
  chatId: Schema.NullOr(Schema.String)
})

export const WorkOwnerSchema = Schema.Union([AutomationOwnerSchema, TaskOwnerSchema])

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

const jsonBool = (sql: SqlClient.SqlClient, value: Statement.Fragment): Statement.Fragment =>
  sql`json(CASE WHEN ${value} THEN 'true' ELSE 'false' END)`

export const ownerJson = (
  sql: SqlClient.SqlClient,
  key: Statement.Fragment = sql`queue.task_id`
): Statement.Fragment => sql`CASE
  WHEN task.task_id IS NOT NULL THEN json_object(
    'kind', 'automation', 'key', task.task_id, 'automationId', task.task_id,
    'purpose', task.purpose,
    'authored', json_object(
      'ref', task.automation_ref, 'name', task.name, 'prompt', task.prompt, 'model', task.model,
      'contextMode', task.context_mode, 'chatId', task.thread_id,
      'chatOrigin', (SELECT set_chat.origin_automation_id FROM sessions AS set_chat
        WHERE set_chat.session_id = task.thread_id),
      'handler', task.handler, 'triggers', task.triggers,
      'cooldownMinutes', task.cooldown_minutes,
      'instructionRevisionId', task.instruction_revision_id),
    'policy', json_object('toolScope', task.tool_scope,
      'autoApprove', ${jsonBool(sql, sql`task.auto_approve = 1`)}),
    'state', json_object('enabled', ${jsonBool(sql, sql`task.enabled = 1`)},
      'heldSince', ${jobHeldSince(sql, "task")}, 'nextRunAt', task.next_run_at,
      'lastRunAt', task.last_run_at, 'lastResult', task.last_result))
  WHEN item.item_id IS NOT NULL THEN json_object(
    'kind', 'task', 'key', ${key}, 'itemId', item.item_id, 'spaceId', item.space_id,
    'text', item.text, 'stands', ${jsonBool(sql, taskStandsSql(sql, "item"))},
    'chatId', (SELECT own.session_id FROM sessions AS own
      WHERE own.origin_automation_id = ${key} AND own.session_type = 'channel'
        AND own.archived_at IS NULL
      ORDER BY own.started_at, own.session_id LIMIT 1))
END`
