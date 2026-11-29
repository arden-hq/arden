import { Clock, Effect, Schema } from "effect"
import { parseJsonText } from "@arden-hq/protocol/common"
import { AUTOMATION_WRITE_TOOL } from "../automations/tool-names.js"
import {
  type AutomationCatalog,
  type AutomationInstructionRevision,
  type AutomationOriginPolicy
} from "../automations/catalog.js"
import { AutomationTriggersSchema, scheduleEffect } from "./automation-trigger-arming.js"
import { JOB_SUBJECT_KIND } from "../space-job-id.js"
import { TOOL_STATUS } from "./status-sets.js"
import {
  automationCorrupt,
  automationIdEffect,
  type AutomationRow,
  automationRunOfRow,
  type AutomationRunRow,
  automationStorage,
  type AutomationStoreDeps,
  preserveAutomationError,
  readWorkOwner,
  skipCorrupt,
  storeError
} from "./automation-rows.js"
import { automationRowSelect, makeAutomationRowReads } from "./automation-row-reads.js"
import { decodeJson } from "./json.js"
import { fullResultJson } from "./tool-rows.js"
import { deleteAutomationRow, haltAutomation } from "./automation-authority.js"
import {
  instructionDestination,
  instructionHash,
  matchesInstructionReceipt
} from "./automation-update.js"
import { iso } from "../../runtime/clock.js"
import { makeSpaceJobSql, type SpaceJobRecoveryCursor } from "./space-jobs.js"
import { outcomeSql } from "./automation-run-outcome.js"
import { resumeAutomation } from "./automation-auto-pause.js"
import { userAutomationSql } from "./authority-sql.js"

const PromptAuthorSchema = Schema.Literals(["owner", "agent", "unknown"])
const InstructionSnapshotSchema = Schema.Struct({
  prompt: Schema.String,
  model: Schema.NullOr(Schema.String),
  context_mode: Schema.Literals(["fresh", "continue"]),
  triggers: Schema.Array(Schema.Record(Schema.String, Schema.Json)),
  thread_id: Schema.NullOr(Schema.String),
  cooldown_minutes: Schema.NullOr(Schema.Number)
})
const GeneratedDescriptionSchema = Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(220))

export const makeAutomationCatalog = ({
  writer,
  sessionEvents,
  rules
}: Pick<AutomationStoreDeps, "writer" | "sessionEvents" | "rules">): Pick<
  AutomationCatalog["Service"],
  | "list"
  | "delegation"
  | "instructionRevision"
  | "originPolicy"
  | "runs"
  | "setGeneratedDescription"
  | "toggle"
  | "delete"
  | "reconcileSpaceJobs"
> => {
  const sql = writer.sql
  const spaceJobs = makeSpaceJobSql(sql, sessionEvents)
  const { project, findAutomationRow, get } = makeAutomationRowReads({ writer, rules })

  return {
    list: Effect.fn("SqliteAutomationStore.list")(function* () {
      const rows = yield* sql<AutomationRow>`
        ${automationRowSelect(sql)}
        WHERE purpose IN ('user_automation', 'system') ORDER BY created_at, task_id`.pipe(
        Effect.mapError(automationStorage("list", "Could not list Automations"))
      )
      return yield* skipCorrupt({
        rows,
        decode: (row) => project(row, "list"),
        skipped: (row) => ({ automation_id: row.task_id }),
        what: "an Automation"
      })
    }),
    runs: Effect.fn("SqliteAutomationStore.runs")(function* (automationId: string, limit: number) {
      const validId = yield* automationIdEffect(automationId, "runs")
      const validLimit = yield* Schema.decodeUnknownEffect(
        Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))
      )(limit).pipe(
        Effect.mapError((cause) =>
          storeError(
            "runs",
            "invalid",
            "Automation run limit must be between 1 and 200",
            validId,
            cause
          )
        )
      )
      if ((yield* findAutomationRow(validId, "runs")) === null) return null
      const rows = yield* sql<AutomationRunRow>`
        SELECT run.id, run.task_id, run.chat_run_id, run.chat_session_id, run.context_mode,
               run.started_at, run.ended_at, ${outcomeSql(sql, sql`run`)} AS outcome,
               run.result, run.error,
               CASE WHEN json_extract(run.skip_json, '$.reason') = 'prefilter'
                 THEN run.skip_json END AS skip_json
        FROM automation_runs AS run
        WHERE run.task_id = ${validId} ORDER BY run.id DESC LIMIT ${validLimit}`.pipe(
        Effect.mapError(automationStorage("runs", "Could not list Automation runs", validId))
      )
      return yield* skipCorrupt({
        rows,
        decode: (row) =>
          automationRunOfRow(row).pipe(
            Effect.mapError(automationCorrupt("runs", "Stored Automation run is corrupt", validId))
          ),
        skipped: (row) => ({ automation_id: validId, run_id: row.id }),
        what: "an Automation run"
      })
    }),
    delegation: Effect.fn("SqliteAutomationStore.delegation")(function* (automationId: string) {
      const validId = yield* automationIdEffect(automationId, "get")
      const [row] = yield* sql<{ readonly prompt: string; readonly prompt_author: string | null }>`
        SELECT prompt, prompt_author FROM scheduled_tasks
        WHERE task_id = ${validId} AND builtin = 0 AND ${userAutomationSql()} LIMIT 1`.pipe(
        Effect.mapError(automationStorage("get", "Could not load Automation prompt", validId))
      )
      if (row === undefined) return null
      const author = yield* Schema.decodeUnknownEffect(PromptAuthorSchema)(
        row.prompt_author ?? "unknown"
      ).pipe(
        Effect.mapError(
          automationCorrupt("get", "Stored Automation prompt author is corrupt", validId)
        )
      )
      return { prompt: row.prompt, author }
    }),
    instructionRevision: Effect.fn("SqliteAutomationStore.instructionRevision")(
      (revisionId: number) =>
        writer.withToolResults(
          Effect.gen(function* () {
            const [row] = yield* sql<{
              readonly revision_id: number
              readonly task_id: string
              readonly instruction_json: string
              readonly instruction_hash: string
              readonly prompt_author: string | null
              readonly source_run_id: string | null
              readonly source_tool_call_id: string | null
            }>`SELECT revision_id, task_id, instruction_json, instruction_hash,
                prompt_author, source_run_id, source_tool_call_id
              FROM automation_instruction_revisions WHERE revision_id = ${revisionId} LIMIT 1`
            if (row === undefined) return null
            const corrupt = (msg: string, cause?: unknown) =>
              storeError("get", "corrupt", msg, row.task_id, cause)
            const parsed = yield* Schema.decodeUnknownEffect(InstructionSnapshotSchema)(
              parseJsonText(row.instruction_json)
            ).pipe(
              Effect.mapError((cause) => corrupt("Stored Automation instruction is corrupt", cause))
            )
            if (instructionHash(row.instruction_json) !== row.instruction_hash)
              return yield* corrupt("Automation instruction digest changed")
            const author = yield* Schema.decodeUnknownEffect(PromptAuthorSchema)(
              row.prompt_author ?? "unknown"
            ).pipe(
              Effect.mapError((cause) => corrupt("Automation instruction author is corrupt", cause))
            )
            if ((row.source_run_id === null) !== (row.source_tool_call_id === null))
              return yield* corrupt("Automation instruction source is incomplete")
            if (row.source_run_id !== null && row.source_tool_call_id !== null) {
              const [receipt] = yield* sql<{
                readonly tool_name: string
                readonly status: string
                readonly arguments_json: string
                readonly result_json: string | null
              }>`SELECT tool_name, status, arguments_json, result_json FROM tool_calls
                WHERE run_id = ${row.source_run_id} AND tool_call_id = ${row.source_tool_call_id} LIMIT 1`
              const validName =
                receipt?.tool_name === AUTOMATION_WRITE_TOOL.create ||
                receipt?.tool_name === AUTOMATION_WRITE_TOOL.update
              if (
                !validName ||
                receipt.status !== TOOL_STATUS.completed ||
                receipt.result_json === null
              )
                return yield* corrupt("Automation write receipt is missing")
              const resultJson = yield* fullResultJson(receipt.result_json).pipe(
                Effect.mapError((cause) => corrupt(cause.message, cause))
              )
              const [refRow] = yield* sql<{ readonly automation_ref: string }>`
                SELECT automation_ref FROM scheduled_tasks WHERE task_id = ${row.task_id} LIMIT 1`
              if (
                !matchesInstructionReceipt({
                  result: parseJsonText(resultJson),
                  args: parseJsonText(receipt.arguments_json),
                  toolName: receipt.tool_name,
                  automationRef: refRow?.automation_ref,
                  destination: yield* instructionDestination(sql, row.task_id, parsed.thread_id),
                  instruction: parsed
                })
              )
                return yield* corrupt("Automation write receipt does not match its instruction")
            }
            return {
              revisionId: row.revision_id,
              automationId: row.task_id,
              prompt: parsed.prompt,
              author,
              source:
                row.source_run_id === null || row.source_tool_call_id === null
                  ? undefined
                  : { runId: row.source_run_id, toolCallId: row.source_tool_call_id }
            } satisfies AutomationInstructionRevision
          }).pipe(
            Effect.mapError(preserveAutomationError("get", "Could not load Automation instruction"))
          )
        )
    ),
    originPolicy: Effect.fn("SqliteAutomationStore.originPolicy")(function* (automationId: string) {
      const validId = yield* automationIdEffect(automationId, "get")
      const owner = yield* readWorkOwner(sql, validId).pipe(
        Effect.mapError((cause) =>
          Schema.isSchemaError(cause)
            ? storeError(
                "get",
                "corrupt",
                "Stored Automation-origin policy is corrupt",
                validId,
                cause
              )
            : storeError(
                "get",
                "storage",
                "Could not load Automation-origin policy",
                validId,
                cause
              )
        )
      )
      if (owner === undefined)
        return yield* storeError(
          "get",
          "not_found",
          "Automation-origin policy does not exist",
          validId
        )
      return (
        owner.kind === JOB_SUBJECT_KIND.automation
          ? {
              purpose: owner.purpose,
              handler: owner.authored.handler,
              threadId: owner.authored.chatId
            }
          : { purpose: "task_execution", handler: null, threadId: owner.chatId }
      ) satisfies AutomationOriginPolicy
    }),
    setGeneratedDescription: Effect.fn("SqliteAutomationStore.setGeneratedDescription")(function* (
      automationId: string,
      description: string
    ) {
      const validId = yield* automationIdEffect(automationId, "update")
      const validDescription = yield* Schema.decodeUnknownEffect(GeneratedDescriptionSchema)(
        description
      ).pipe(
        Effect.mapError((cause) =>
          storeError(
            "update",
            "invalid",
            "Invalid generated Automation description",
            validId,
            cause
          )
        )
      )
      const found = yield* writer
        .transact(
          Effect.gen(function* () {
            if ((yield* findAutomationRow(validId, "update")) === null) return false
            yield* sql`UPDATE scheduled_tasks
              SET description = ${validDescription}, description_source = 'generated'
              WHERE task_id = ${validId} AND purpose IN ('user_automation', 'system')
                AND (description_source IS NULL OR description_source = 'generated')`
            return true
          })
        )
        .pipe(
          Effect.mapError(
            preserveAutomationError(
              "update",
              "Could not store generated Automation description",
              validId
            )
          )
        )
      return found ? yield* get(validId) : null
    }),
    toggle: Effect.fn("SqliteAutomationStore.toggle")(function* (automationId: string) {
      const validId = yield* automationIdEffect(automationId, "toggle")
      return yield* writer
        .transact(
          Effect.gen(function* () {
            const row = yield* findAutomationRow(validId, "toggle")
            if (row === null) return null
            const enabled = row.enabled !== 1
            const triggers = yield* decodeJson(AutomationTriggersSchema, row.triggers).pipe(
              Effect.mapError(
                automationCorrupt("toggle", "Stored Automation triggers are corrupt", validId)
              )
            )
            const schedule = yield* scheduleEffect(rules, triggers, "toggle", validId)
            if (!enabled) {
              yield* haltAutomation({ sql, sessionEvents, automationId: validId, halt: "pause" })
              return enabled
            }
            const next = rules.nextRunAt(schedule, yield* Clock.currentTimeMillis)
            yield* resumeAutomation({
              sql,
              automationId: validId,
              nextRunAt: next === null ? null : iso(next)
            })
            return enabled
          })
        )
        .pipe(
          Effect.mapError(preserveAutomationError("toggle", "Could not toggle Automation", validId))
        )
    }),
    delete: Effect.fn("SqliteAutomationStore.delete")(function* (automationId: string) {
      const validId = yield* automationIdEffect(automationId, "delete")
      return yield* writer
        .transact(
          Effect.gen(function* () {
            const row = yield* findAutomationRow(validId, "delete")
            if (row === null) return null
            if (row.builtin === 1)
              return yield* storeError(
                "delete",
                "conflict",
                "Built-in Automations cannot be deleted",
                validId
              )
            if (row.running_since !== null)
              return yield* storeError(
                "delete",
                "conflict",
                "A running Automation cannot be deleted",
                validId
              )
            yield* deleteAutomationRow({ sql, sessionEvents, automationId: validId })
            return true as const
          })
        )
        .pipe(
          Effect.mapError(preserveAutomationError("delete", "Could not delete Automation", validId))
        )
    }),
    reconcileSpaceJobs: Effect.fn("SqliteAutomationStore.reconcileSpaceJobs")(function* () {
      const now = iso(yield* Clock.currentTimeMillis)
      let cursor: SpaceJobRecoveryCursor | undefined = { stage: "tasks", after: undefined }
      while (cursor !== undefined) {
        cursor = yield* writer
          .transact(spaceJobs.reconcile(now, cursor))
          .pipe(
            Effect.mapError(
              automationStorage("reconcile_space_jobs", "Could not reconcile Space jobs")
            )
          )
        yield* Effect.yieldNow
      }
    })
  }
}
