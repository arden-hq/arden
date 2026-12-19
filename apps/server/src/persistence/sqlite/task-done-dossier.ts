import { EVIDENCE_KIND } from "@arden-hq/protocol/spaces/work"
import { cutText } from "@arden-hq/std/text"
import { Effect } from "effect"
import type { SqlClient, SqlError } from "effect/unstable/sql"
import { isDraftResult, TASK_WRITE_PROOF, taskWriteProof } from "../work/completion-write.js"
import { CONTRACT_LINE_KIND } from "../work/contract.js"
import { WorkStoreError } from "../work/store.js"
import { taskDirectionReceipt } from "../work/task-direction.js"
import {
  TASK_DONE_RECEIPT,
  TaskDoneDossiers,
  type TaskDoneCriterion,
  type TaskDoneReceipt
} from "../work/task-done.js"
import type { PersistenceDeps } from "./deps.js"
import { preserveOrMap } from "./store-helpers.js"
import { TASK_RUNS_SQL } from "./task-contract.js"
import { findTaskFile, TASK_FILE_MATCH, type TaskFileCite } from "./task-files.js"
import { readTaskDirection } from "./task-next-move.js"
import { TOOL_STATUS } from "./status-sets.js"
import { workError } from "./work-records.js"

const ARGS_CHARS = 600
const RESULT_CHARS = 1_200
const EXCERPT_CHARS = 1_500
const TEXT_MEDIA = /^(text\/|application\/(json|xml|x-ndjson|markdown))/

const preserveWork = (message: string) =>
  preserveOrMap(
    (cause): cause is WorkStoreError => cause instanceof WorkStoreError,
    (cause: unknown) => workError("storage", message, cause)
  )

const CALL_COLUMNS = `call.tool_call_id, call.tool_name, call.status, call.changes_state,
    call.arguments_json, call.result_json, call.run_id`

const TASK_CALL_SQL = `SELECT ${CALL_COLUMNS} FROM tool_calls AS call
  WHERE call.run_id IN (${TASK_RUNS_SQL}) AND call.tool_call_id = ?
  ORDER BY call.started_at DESC LIMIT 1`

const RUN_CALL_SQL = `SELECT ${CALL_COLUMNS} FROM tool_calls AS call
  WHERE call.run_id = ? AND call.tool_call_id = ?`

interface CallRow {
  readonly tool_call_id: string
  readonly tool_name: string
  readonly status: string
  readonly changes_state: number
  readonly arguments_json: string
  readonly result_json: string | null
  readonly run_id: string
}

type CallScope = { readonly itemId: string } | { readonly runId: string }

const callReceipt = Effect.fn("TaskDone.callReceipt")(function* (
  sql: SqlClient.SqlClient,
  scope: CallScope,
  toolCallId: string,
  requirement: string
): Effect.fn.Return<TaskDoneReceipt, SqlError.SqlError> {
  const [row] =
    "runId" in scope
      ? yield* sql.unsafe<CallRow>(RUN_CALL_SQL, [scope.runId, toolCallId])
      : yield* sql.unsafe<CallRow>(TASK_CALL_SQL, [scope.itemId, scope.itemId, toolCallId])
  if (row === undefined)
    return {
      kind: TASK_DONE_RECEIPT.missing,
      cited: `tool call ${toolCallId}`,
      requirement
    } satisfies TaskDoneReceipt
  return {
    kind: TASK_DONE_RECEIPT.call,
    toolCallId,
    toolName: row.tool_name,
    requirement,
    proof:
      row.status === TOOL_STATUS.completed && row.changes_state === 1
        ? taskWriteProof(row.result_json, { runId: row.run_id, toolCallId })
        : TASK_WRITE_PROOF.unproven,
    draft: isDraftResult(row.result_json),
    args: cutText(row.arguments_json, ARGS_CHARS),
    result: cutText(row.result_json ?? "(no result recorded)", RESULT_CHARS)
  } satisfies TaskDoneReceipt
})

const savedFileReceipt = Effect.fn("TaskDone.savedFileReceipt")(function* (
  sql: SqlClient.SqlClient,
  itemId: string,
  cite: TaskFileCite,
  requirement: string
): Effect.fn.Return<TaskDoneReceipt, SqlError.SqlError> {
  const match = yield* findTaskFile(sql, itemId, cite)
  const missing = {
    kind: TASK_DONE_RECEIPT.missing,
    cited: `saved file ${cite.name ?? String(cite.attachment_id)}`,
    requirement
  } satisfies TaskDoneReceipt
  if (match.kind !== TASK_FILE_MATCH.found) return missing
  const [row] = yield* sql<{ readonly media_type: string; readonly head: string }>`
    SELECT media_type, CAST(substr(data, 1, ${EXCERPT_CHARS * 4}) AS TEXT) AS head
    FROM space_task_attachments
    WHERE item_id = ${itemId} AND attachment_id = ${match.file.attachment_id}`
  if (row === undefined) return missing
  return {
    kind: TASK_DONE_RECEIPT.savedFile,
    name: match.file.name,
    requirement,
    excerpt: TEXT_MEDIA.test(row.media_type) ? cutText(row.head, EXCERPT_CHARS) : undefined
  } satisfies TaskDoneReceipt
})

export const makeTaskDoneDossiers = ({
  writer
}: Pick<PersistenceDeps, "writer">): TaskDoneDossiers["Service"] => {
  const sql = writer.reader
  return TaskDoneDossiers.of({
    read: (input) =>
      Effect.gen(function* () {
        const direction = yield* readTaskDirection(sql, input.itemId)
        if (direction === undefined) return undefined
        const criteria = yield* Effect.forEach(
          direction.lines.flatMap((line) =>
            line.kind === CONTRACT_LINE_KIND.criterion ? [line] : []
          ),
          Effect.fn(function* (line) {
            const receipts = yield* Effect.forEach(line.evidence, ({ evidence }) => {
              switch (evidence.kind) {
                case EVIDENCE_KIND.tool_call:
                  return callReceipt(
                    sql,
                    { itemId: input.itemId },
                    evidence.tool_call_id,
                    line.text
                  )
                case EVIDENCE_KIND.url:
                  return callReceipt(
                    sql,
                    { itemId: input.itemId },
                    evidence.tool_call_id,
                    line.text
                  )
                case EVIDENCE_KIND.attachment:
                  return savedFileReceipt(
                    sql,
                    input.itemId,
                    { attachment_id: evidence.attachment_id },
                    line.text
                  )
                case EVIDENCE_KIND.file:
                  return Effect.succeed({
                    kind: TASK_DONE_RECEIPT.savedFile,
                    name: evidence.path,
                    requirement: line.text,
                    excerpt: undefined
                  } satisfies TaskDoneReceipt)
              }
            })
            return { lineId: line.lineId, text: line.text, receipts } satisfies TaskDoneCriterion
          })
        )
        const cited = yield* Effect.forEach(input.evidence, (evidence) =>
          evidence.kind === EVIDENCE_KIND.attachment
            ? savedFileReceipt(
                sql,
                input.itemId,
                { attachment_id: evidence.attachment_id, name: evidence.name },
                evidence.description
              )
            : callReceipt(sql, { runId: input.runId }, evidence.tool_call_id, evidence.description)
        )
        return {
          itemId: input.itemId,
          direction: taskDirectionReceipt(direction, { includeEvidence: true }),
          text: direction.text,
          body: direction.body,
          rules: direction.lines.flatMap((line) =>
            line.kind === CONTRACT_LINE_KIND.rule ? [line.text] : []
          ),
          criteria,
          cited
        }
      }).pipe(Effect.mapError(preserveWork("Could not read the Task's completion evidence")))
  })
}
