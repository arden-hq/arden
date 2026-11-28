import type { SqlClient } from "effect/unstable/sql"
import type { Statement } from "effect/unstable/sql/Statement"
import { CONTRACT_LINE, EVIDENCE_KIND } from "@arden-hq/protocol/spaces/work"
import { CONTRACT_PROPOSAL_CHANGE, RUN_QUESTION_ANSWER } from "@arden-hq/protocol/runs"
import { DateTime, Effect, Option, Schema } from "effect"
import { isAbsolute } from "node:path"
import { stat } from "node:fs/promises"

import type { StoredResolveAnswer } from "../runs/stored-question.js"
import type { Writer } from "./deps.js"
import {
  CONTRACT_LINE_LIMIT,
  type ContractChange,
  ContractChangeSchema,
  type ContractLine,
  type ContractProposalRecord,
  CRITERION_EVIDENCE_LIMIT,
  CriterionEvidenceSchema,
  type EvidenceInput,
  evidenceWords,
  type TaskContract
} from "../work/contract.js"
import { TOOL_EFFECT } from "../../execution/tool-effect.js"
import { TOOL_STATUS } from "./status-sets.js"
import { ownMessageThisTurn } from "./permission-rules.js"
import { preserveOrMap } from "./store-helpers.js"
import { taskUnfinishedSql } from "./task-status-sql.js"
import { type WorkStore, WorkStoreError } from "../work/store.js"
import { workError } from "./work-records.js"

const workStorage = (message: string) => (cause: unknown) => workError("storage", message, cause)
const preserveWorkError = (message: string) =>
  preserveOrMap((e): e is WorkStoreError => e instanceof WorkStoreError, workStorage(message))

const TASK_RUNS_SQL = `SELECT run.run_id FROM chat_runs AS run
    WHERE json_extract(run.metadata_json, '$.run_context.task.item_id') = ?
  UNION
  SELECT run.run_id FROM chat_runs AS run
    WHERE run.session_id = (SELECT home_session_id FROM space_tasks WHERE item_id = ? AND runs_in = 'chat')`

const EVIDENCE_TOOL_CALL_SQL = `SELECT call.run_id, call.tool_name, call.status, call.effect,
    json_extract(call.result_json, '$.is_error') AS is_error,
    json_extract(call.result_json, '$.data.exit_code') AS exit_code
  FROM tool_calls AS call
  WHERE call.run_id IN (${TASK_RUNS_SQL}) AND call.tool_call_id = ? AND call.started_at > ?
  ORDER BY call.started_at DESC LIMIT 1`

const EVIDENCE_URL_SQL = `SELECT call.tool_call_id FROM tool_calls AS call
  WHERE call.run_id IN (${TASK_RUNS_SQL}) AND call.tool_name = 'web_fetch' AND call.status = 'completed'
    AND COALESCE(json_extract(call.result_json, '$.is_error'), 0) = 0
    AND (json_extract(call.result_json, '$.data.requested_url') = ?
      OR json_extract(call.result_json, '$.data.final_url') = ?)
    AND call.started_at > ?
  ORDER BY call.started_at DESC LIMIT 1`

const COMMAND_TOOLS: ReadonlySet<string> = new Set(["exec_command", "write_stdin"])
const refuse = (reason: string) => Effect.fail(workError("invalid", reason))

const resolveEvidence = Effect.fn("TaskContract.resolveEvidence")(
  function* ({
    sql,
    itemId,
    evidence,
    after
  }: {
    readonly sql: SqlClient.SqlClient
    readonly itemId: string
    readonly evidence: EvidenceInput
    readonly after: string
  }) {
    const tooOld = `It predates the criterion (saved ${after}); cite work done since.`
    switch (evidence.kind) {
      case EVIDENCE_KIND.tool_call: {
        const [call] = yield* sql.unsafe<{
          readonly run_id: string
          readonly tool_name: string
          readonly status: string
          readonly effect: string | null
          readonly is_error: number | null
          readonly exit_code: number | null
        }>(EVIDENCE_TOOL_CALL_SQL, [itemId, itemId, evidence.tool_call_id, after])
        if (call === undefined)
          return yield* refuse(
            `No run of this Task made tool call ${evidence.tool_call_id} after the criterion was saved (${after}). Cite a call one of its runs made since.`
          )
        if (call.status !== TOOL_STATUS.completed)
          return yield* refuse(
            `Tool call ${evidence.tool_call_id} has not finished (${call.status}).`
          )
        if (call.is_error === 1)
          return yield* refuse(
            `Tool call ${evidence.tool_call_id} failed; a failed call proves nothing.`
          )
        if (call.effect === TOOL_EFFECT.runRecord || call.tool_name.startsWith("task_"))
          return yield* refuse(
            `${call.tool_name} only records what a run says. Cite the call that did the work.`
          )
        if (!COMMAND_TOOLS.has(call.tool_name))
          return {
            kind: "tool_call" as const,
            tool_call_id: evidence.tool_call_id,
            tool_name: call.tool_name
          }
        if (call.exit_code !== 0)
          return yield* refuse(
            `Command call ${evidence.tool_call_id} has no exit code 0 recorded: it is still running or it failed. Cite it once it exits 0.`
          )
        return {
          kind: "tool_call" as const,
          tool_call_id: evidence.tool_call_id,
          tool_name: call.tool_name,
          exit_code: 0
        }
      }
      case EVIDENCE_KIND.file: {
        if (!isAbsolute(evidence.path))
          return yield* refuse(
            `Give the file's absolute path, not ${JSON.stringify(evidence.path)}.`
          )
        const found = Option.getOrUndefined(
          yield* Effect.option(Effect.tryPromise(() => stat(evidence.path)))
        )
        if (found === undefined) return yield* refuse(`No file exists at ${evidence.path}.`)
        const modifiedAt = found.mtime.toISOString()
        if (modifiedAt <= after)
          return yield* refuse(`${evidence.path} was last changed ${modifiedAt}. ${tooOld}`)
        return {
          kind: "file" as const,
          path: evidence.path,
          size: found.size,
          modified_at: modifiedAt
        }
      }
      case EVIDENCE_KIND.attachment: {
        const [saved] = yield* sql<{
          readonly attachment_id: number
          readonly name: string
          readonly created_at: string
        }>`
          SELECT attachment_id, name, created_at FROM space_task_attachments
          WHERE item_id = ${itemId} AND size > 0
            AND (attachment_id = ${evidence.attachment_id ?? null} OR name = ${evidence.name ?? null})
          ORDER BY attachment_id DESC LIMIT 1`
        if (saved === undefined)
          return yield* refuse(
            `This Task has no saved result named ${JSON.stringify(evidence.name ?? "")}.`
          )
        if (saved.created_at <= after)
          return yield* refuse(
            `${JSON.stringify(saved.name)} was saved ${saved.created_at}. ${tooOld}`
          )
        return {
          kind: "attachment" as const,
          attachment_id: saved.attachment_id,
          name: saved.name
        }
      }
      case EVIDENCE_KIND.url: {
        const url = URL.canParse(evidence.url) ? new URL(evidence.url).toString() : undefined
        if (url === undefined) return yield* refuse(`${JSON.stringify(evidence.url)} is not a URL.`)
        const [fetched] = yield* sql.unsafe<{ readonly tool_call_id: string }>(EVIDENCE_URL_SQL, [
          itemId,
          itemId,
          url,
          url,
          after
        ])
        if (fetched === undefined)
          return yield* refuse(
            `No run of this Task fetched ${url} successfully since the criterion was saved (${after}). Fetch it with web_fetch, then cite it.`
          )
        return { kind: "url" as const, url, tool_call_id: fetched.tool_call_id }
      }
    }
  },
  Effect.mapError(preserveWorkError("Could not read evidence"))
)

const decodeChange = Schema.decodeUnknownOption(Schema.fromJsonString(ContractChangeSchema))
const decodeEvidence = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(CriterionEvidenceSchema))
)
const evidenceOf = (json: string | null) =>
  json === null ? [] : (Option.getOrUndefined(decodeEvidence(json)) ?? [])

export const readTaskContract = Effect.fn("TaskContract.read")(function* (
  sql: SqlClient.SqlClient,
  itemId: string
) {
  const lines = yield* sql<{
    readonly line_id: number
    readonly kind: "rule" | "criterion" | "decision"
    readonly text: string
    readonly rejected: string | null
    readonly source_message_id: string
    readonly evidence_json: string | null
  }>`SELECT line_id, kind, text, rejected, source_message_id, evidence_json
    FROM task_contract_lines WHERE item_id = ${itemId} AND retired_at IS NULL ORDER BY line_id`
  const pending = yield* sql<{ readonly question_id: string; readonly change_json: string }>`
    SELECT proposal.question_id, proposal.change_json FROM task_contract_proposals AS proposal
    JOIN run_questions AS question ON question.question_id = proposal.question_id
    WHERE proposal.item_id = ${itemId} AND proposal.decision IS NULL
      AND question.resolution IS NULL AND question.closed_at IS NULL
    ORDER BY proposal.created_at, proposal.question_id`
  return {
    lines: lines.map((row): ContractLine => {
      const base = { lineId: row.line_id, text: row.text, sourceMessageId: row.source_message_id }
      if (row.kind === CONTRACT_LINE.rule) return { ...base, kind: "rule" }
      if (row.kind === CONTRACT_LINE.criterion)
        return { ...base, kind: "criterion", evidence: evidenceOf(row.evidence_json) }
      return { ...base, kind: "decision", rejected: row.rejected ?? undefined }
    }),
    pending: pending.flatMap((row) => {
      const change = Option.getOrUndefined(decodeChange(row.change_json))
      return change === undefined ? [] : [{ questionId: row.question_id, change }]
    })
  } satisfies TaskContract
})

export const unmetCriteria = (
  sql: SqlClient.SqlClient,
  itemId: string
): Statement<{ readonly line_id: number; readonly text: string }> =>
  sql<{ readonly line_id: number; readonly text: string }>`SELECT line_id, text
    FROM task_contract_lines
    WHERE item_id = ${itemId} AND kind = 'criterion' AND retired_at IS NULL AND evidence_json IS NULL
    ORDER BY line_id`

export const metCriteriaWords = Effect.fn("TaskContract.metWords")(function* (
  sql: SqlClient.SqlClient,
  itemId: string
) {
  const rows = yield* sql<{
    readonly line_id: number
    readonly text: string
    readonly evidence_json: string
  }>`SELECT line_id, text, evidence_json FROM task_contract_lines
    WHERE item_id = ${itemId} AND kind = 'criterion' AND retired_at IS NULL AND evidence_json IS NOT NULL
    ORDER BY line_id`
  return rows.map(
    (row) =>
      `L${row.line_id} ${JSON.stringify(row.text)}: ${evidenceOf(row.evidence_json)
        .map((entry) => evidenceWords(entry.evidence))
        .join("; ")}`
  )
})

const liveLine = Effect.fn("TaskContract.liveLine")(
  function* (sql: SqlClient.SqlClient, itemId: string, lineId: number) {
    const [line] = yield* sql<{
      readonly kind: "rule" | "criterion" | "decision"
      readonly evidence_json: string | null
      readonly created_at: string
      readonly retired_at: string | null
    }>`SELECT kind, evidence_json, created_at, retired_at FROM task_contract_lines
      WHERE line_id = ${lineId} AND item_id = ${itemId}`
    if (line === undefined)
      return yield* workError("not_found", `L${lineId} is not a line of this Task's contract`)
    if (line.retired_at !== null)
      return yield* workError("invalid", `L${lineId} was removed by the owner`)
    return line
  },
  Effect.mapError(preserveWorkError("Could not read the contract line"))
)

const targetOf = (change: ContractChange) =>
  change.kind === CONTRACT_PROPOSAL_CHANGE.add ? change.replaces : change.line_id

export const recordContractProposalInTransaction = Effect.fn("TaskContract.recordProposal")(
  function* (options: {
    readonly sql: SqlClient.SqlClient
    readonly questionId: string
    readonly runId: string
    readonly proposal: ContractProposalRecord
    readonly now: string
  }) {
    const { sql, proposal } = options
    const messageId = yield* ownMessageThisTurn(sql, options.runId)
    if (messageId === undefined)
      return yield* workError(
        "invalid",
        "A contract line is proposed only from the owner's own message in this turn"
      )
    const [task] = yield* sql<{ readonly lines: number }>`SELECT (SELECT COUNT(*)
        FROM task_contract_lines WHERE item_id = task.item_id AND retired_at IS NULL) AS lines
      FROM space_tasks AS task WHERE task.item_id = ${proposal.itemId} AND ${taskUnfinishedSql("task")}`
    if (task === undefined) return yield* workError("not_found", "The Task is not live")
    const named = targetOf(proposal.change)
    if (named !== undefined) yield* liveLine(sql, proposal.itemId, named)
    if (named === undefined && task.lines >= CONTRACT_LINE_LIMIT)
      return yield* workError(
        "invalid",
        `The Task's contract holds ${CONTRACT_LINE_LIMIT} lines. Propose one that replaces a line, or ask the owner which line to remove.`
      )
    yield* sql`INSERT INTO task_contract_proposals
      (question_id, item_id, change_json, source_message_id, decision, created_at)
      VALUES (${options.questionId}, ${proposal.itemId}, ${JSON.stringify(proposal.change)},
        ${messageId}, NULL, ${options.now})`
  },
  Effect.mapError(preserveWorkError("Could not record the proposal"))
)

export const isContractProposal = (
  sql: SqlClient.SqlClient,
  questionId: string
): Effect.Effect<boolean, WorkStoreError, never> =>
  sql`SELECT 1 FROM task_contract_proposals WHERE question_id = ${questionId}`.pipe(
    Effect.map((rows) => rows.length > 0),
    Effect.mapError(workStorage("Could not read the proposal"))
  )

export const contractAnswerMisfit = (answer: StoredResolveAnswer): string | undefined =>
  answer.kind === RUN_QUESTION_ANSWER.choice ||
  answer.kind === RUN_QUESTION_ANSWER.dismiss ||
  answer.kind === RUN_QUESTION_ANSWER.text
    ? undefined
    : "A contract line takes Save, a reply or Skip."

export const settleContractProposalInTransaction = Effect.fn("TaskContract.settle")(
  function* ({
    sql,
    questionId,
    answer,
    now
  }: {
    readonly sql: SqlClient.SqlClient
    readonly questionId: string
    readonly answer: StoredResolveAnswer
    readonly now: string
  }) {
    const [proposal] = yield* sql<{
      readonly item_id: string
      readonly change_json: string
      readonly source_message_id: string
    }>`SELECT item_id, change_json, source_message_id FROM task_contract_proposals
      WHERE question_id = ${questionId} AND decision IS NULL`
    if (proposal === undefined) return
    const change = Option.getOrUndefined(decodeChange(proposal.change_json))
    if (change === undefined) return yield* workError("storage", "Stored proposal is corrupt")
    const confirmed = answer.kind === RUN_QUESTION_ANSWER.choice
    if (confirmed) {
      const target = targetOf(change)
      if (target !== undefined)
        yield* sql`UPDATE task_contract_lines SET retired_at = ${now}
          WHERE line_id = ${target} AND item_id = ${proposal.item_id} AND retired_at IS NULL`
      if (change.kind === CONTRACT_PROPOSAL_CHANGE.add) {
        const { line } = change
        yield* sql`INSERT INTO task_contract_lines
          (item_id, kind, text, rejected, source_message_id, evidence_json, created_at, retired_at)
          VALUES (${proposal.item_id}, ${line.kind}, ${line.text},
            ${line.kind === CONTRACT_LINE.decision ? (line.rejected ?? null) : null},
            ${proposal.source_message_id}, NULL, ${now}, NULL)`
      }
    }
    yield* sql`UPDATE task_contract_proposals
      SET decision = ${confirmed ? "confirmed" : "dismissed"} WHERE question_id = ${questionId}`
  },
  Effect.mapError(preserveWorkError("Could not settle the proposal"))
)

export const makeTaskContractSql = ({
  writer
}: {
  readonly writer: Writer
}): Pick<WorkStore["Service"], "meetCriterion"> => ({
  meetCriterion: (input) =>
    writer
      .transact(
        Effect.gen(function* () {
          const sql = writer.sql
          const line = yield* liveLine(sql, input.itemId, input.lineId)
          if (line.kind !== CONTRACT_LINE.criterion)
            return yield* workError(
              "invalid",
              `L${input.lineId} is a ${line.kind}, not a done-when criterion`
            )
          const evidence = yield* resolveEvidence({
            sql,
            itemId: input.itemId,
            evidence: input.evidence,
            after: line.created_at
          })
          const now = DateTime.formatIso(yield* DateTime.now)
          const recorded = evidenceOf(line.evidence_json)
          if (!recorded.some((e) => JSON.stringify(e.evidence) === JSON.stringify(evidence))) {
            const kept = [...recorded, { evidence, recorded_at: now }].slice(
              -CRITERION_EVIDENCE_LIMIT
            )
            yield* sql`UPDATE task_contract_lines SET evidence_json = ${JSON.stringify(kept)}
              WHERE line_id = ${input.lineId}`
          }
          const unmet = yield* unmetCriteria(sql, input.itemId)
          return { lineId: input.lineId, evidence, unmet: unmet.length }
        })
      )
      .pipe(Effect.mapError(preserveWorkError("Could not record the evidence")))
})
