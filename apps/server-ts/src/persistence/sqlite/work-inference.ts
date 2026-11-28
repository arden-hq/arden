import type { SqlError as TaskProposalSupportSqlError } from "effect/unstable/sql/SqlError"
import { DateTime, Effect, Schema } from "effect"
import { SOURCE_KIND } from "@arden-hq/protocol/spaces/work"
import { TASK_PROPOSAL_STATUS } from "@arden-hq/protocol/proposals"
import { TaskInferencePolicySchema } from "@arden-hq/protocol/effect/spaces"
import { sha256Hex } from "@arden-hq/std/hash"
import { type SqlClient, type SqlError, Statement } from "effect/unstable/sql"

import type { TaskInferenceReview } from "../work/inference.js"
import { TaskProposalStoreError } from "../proposals/store.js"
import { WorkStoreError } from "../work/store.js"
import { assertCurrentTaskRevision } from "./work-items.js"
import { assertItemEvidence } from "./permissions.js"
import {
  citedTurnFinished,
  OFFER_EXPIRY_HOURS,
  OFFER_LATER_HOURS,
  offerAnchorRefusal,
  UNFINISHED_TURN
} from "./permission-rules.js"
import { decodeJson } from "./json.js"
import { openProposalStatusList, refusedProposalStatusList } from "./status-sets.js"
import { ownerPresentSql } from "./owner-update.js"
import { ownerTurnFingerprint, readChatSettled, userChatSql } from "./chat-ownership.js"
import { runMayActSql } from "./run-liveness.js"
import { type TaskSourceRecord, TaskSourceRecordSchema } from "../work/task-record.js"
import { workError } from "./work-records.js"
import { namedPublicRef } from "../public-ref.js"

export const sourceIdentity = (source: typeof TaskSourceRecordSchema.Type): string => {
  switch (source.kind) {
    case SOURCE_KIND.chat:
      return JSON.stringify([source.kind, source.session_id, source.turn_id])
    case SOURCE_KIND.memory:
      return JSON.stringify([source.kind, source.page_ref])
    case SOURCE_KIND.task:
      return JSON.stringify([source.kind, source.item_id])
    case SOURCE_KIND.space:
      return JSON.stringify([source.kind, source.space_id])
    case SOURCE_KIND.connection_item:
      return JSON.stringify([source.kind, source.item_id])
  }
}

const sourceRevision = (source: typeof TaskSourceRecordSchema.Type): string =>
  JSON.stringify([sourceIdentity(source), source.revision])

export const normalized = (
  sources: ReadonlyArray<typeof TaskSourceRecordSchema.Type>,
  key: (source: typeof TaskSourceRecordSchema.Type) => string
): ReadonlyArray<string> => [...new Set(sources.map(key))].sort()

export const evidenceKey = (sources: ReadonlyArray<typeof TaskSourceRecordSchema.Type>): string =>
  sha256Hex(JSON.stringify(normalized(sources, sourceRevision)))

export const TASK_PROPOSAL_ID_PREFIX = "task-proposal:"

export const proposalHash = (value: unknown): string => sha256Hex(JSON.stringify(value))

export interface ProposalRow {
  readonly proposal_id: string
  readonly place: "space" | "chat"
  readonly space_id: string | null
  readonly chat_session_id: string | null
  readonly dedupe_key: string
  readonly stable_key: string
  readonly text: string
  readonly body: string | null
  readonly owner: "worker" | "user" | "external"
  readonly capture_json: string
  readonly sources_json: string
  readonly signal_json: string | null
  readonly evidence_revision_key: string
  readonly candidate_hash: string
  readonly source_run_id: string | null
  readonly source_session_id: string | null
  readonly source_turn_id: string | null
  readonly source_tool_call_id: string | null
  readonly capture_policy_json: string | null
  readonly revision: number
  readonly seq: number
  readonly status: "held" | "offered" | "accepted" | "rejected" | "expired" | "retired"
  readonly retirement_json: string | null
  readonly item_id: string | null
  readonly settlement_client_id: string | null
  readonly settlement_decision: string | null
  readonly settlement_task_json: string | null
  readonly created_at: string
  readonly updated_at: string
  readonly settled_at: string | null
  readonly put_off_until: string | null
  readonly waiting_since: string | null
}

export const failure = (
  reason: TaskProposalStoreError["reason"],
  message: string,
  cause?: unknown
): TaskProposalStoreError =>
  new TaskProposalStoreError({
    reason,
    message,
    ...(cause === undefined ? {} : { cause })
  })

export const canonicalizeSources = (
  sources: ReadonlyArray<typeof TaskSourceRecordSchema.Type>
): Effect.Effect<ReadonlyArray<typeof TaskSourceRecordSchema.Type>, TaskProposalStoreError> => {
  const byIdentity = new Map<string, typeof TaskSourceRecordSchema.Type>()
  for (const source of sources) {
    const identity = sourceIdentity(source)
    const prior = byIdentity.get(identity)
    if (prior !== undefined && sourceRevision(prior) !== sourceRevision(source)) {
      return Effect.fail(
        failure("invalid", "Task proposal evidence contains conflicting revisions for one source")
      )
    }
    byIdentity.set(identity, source)
  }
  return Effect.succeed(
    [...byIdentity.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([, source]) => source)
  )
}

export const decided = (status: string): boolean =>
  status === TASK_PROPOSAL_STATUS.accepted || status === TASK_PROPOSAL_STATUS.rejected

const SPACE_OPEN_PROPOSAL_CAP = 3

const assertOpenProposalRoom = Effect.fn("Work.assertOpenProposalRoom")(function* (
  sql: SqlClient.SqlClient,
  options: { readonly spaceId: string; readonly proposalId: string | undefined }
) {
  const open = yield* sql<{ readonly count: number }>`SELECT COUNT(*) AS count
    FROM task_proposals WHERE place = 'space' AND space_id = ${options.spaceId} AND status = 'offered'
      AND (${options.proposalId ?? null} IS NULL OR proposal_id != ${options.proposalId ?? null})`
  if ((open[0]?.count ?? 0) >= SPACE_OPEN_PROPOSAL_CAP)
    return yield* workError(
      "conflict",
      `This Space already has ${SPACE_OPEN_PROPOSAL_CAP} open proposals; a new one waits until the person settles one. Finish without proposing it.`
    )
})

export const restartOfferWait = Statement.fragment([
  Statement.literal("put_off_until = NULL, waiting_since = NULL")
])

const offerInSightSql = (sql: SqlClient.SqlClient, alias: string | undefined, at: string) => {
  const column = (name: string) =>
    Statement.fragment([Statement.literal(alias === undefined ? name : `${alias}.${name}`)])
  return sql`(${column("status")} = 'offered'
    AND (${column("put_off_until")} IS NULL OR ${column("put_off_until")} <= ${at}))`
}

export const putOfferOff = (
  sql: SqlClient.SqlClient,
  proposalId: string,
  now: DateTime.Utc
): Effect.Effect<void, TaskProposalSupportSqlError, never> =>
  sql`UPDATE task_proposals SET revision = revision + 1, updated_at = ${DateTime.formatIso(now)},
    ${restartOfferWait},
    put_off_until = ${DateTime.formatIso(DateTime.add(now, { hours: OFFER_LATER_HOURS }))}
    WHERE proposal_id = ${proposalId} AND status = 'offered'`.pipe(Effect.asVoid)

export const expireOverdueOffers = Effect.fn("Work.expireOverdueOffers")(function* (
  sql: SqlClient.SqlClient,
  now: DateTime.Utc
) {
  const at = DateTime.formatIso(now)
  const cutoff = DateTime.formatIso(DateTime.subtract(now, { hours: OFFER_EXPIRY_HOURS }))
  yield* sql`UPDATE task_proposals SET waiting_since = ${at}
    WHERE ${offerInSightSql(sql, undefined, at)} AND waiting_since IS NULL
      AND ${ownerPresentSql(sql, at)}`
  const overdue = yield* sql<ProposalRow>`SELECT * FROM task_proposals
    WHERE status = 'offered' AND waiting_since <= ${cutoff}
    ORDER BY seq`
  if (overdue.length === 0) return overdue
  yield* sql`UPDATE task_proposals SET status = 'expired', revision = revision + 1,
    updated_at = ${at}, settled_at = ${at}
    WHERE proposal_id IN ${sql.in(overdue.map((row) => row.proposal_id))}`
  return overdue
})

const WORK_CHANGED =
  "Space work changed since review; inspect the new Tasks and rejections before inferring again"

const BARE_SPACE =
  "A proposal needs Chat, Memory, stored item or its own Task evidence, not a bare Space reference"

export const readInferenceReview = Effect.fn("Work.inferenceReview")(function* (
  read: {
    readonly sql: SqlClient.SqlClient
    readonly consistent: <A, E>(
      read: Effect.Effect<A, E>
    ) => Effect.Effect<A, E | SqlError.SqlError>
  },
  spaceId: string
) {
  const { sql } = read
  return yield* read
    .consistent(
      Effect.gen(function* () {
        const taskRows = yield* sql<
          Omit<TaskInferenceReview["tasks"][number], "task_ref"> & {
            readonly task_ref: string | null
          }
        >`SELECT item_id, task_ref, text, status, updated_at
      FROM space_tasks WHERE space_id = ${spaceId} ORDER BY item_id LIMIT 1001`
        const tasks = taskRows.map((row) => ({
          ...row,
          task_ref: row.task_ref ?? namedPublicRef(row.text, row.item_id)
        }))
        const chats = yield* readChatSettled(sql, spaceId)
        const proposalRows = yield* sql<{
          readonly proposal_id: string
          readonly text: string
          readonly body: string | null
          readonly revision: number
          readonly status: string
          readonly sources_json: string
        }>`SELECT proposal_id, text, body, revision, status, sources_json FROM task_proposals
          WHERE space_id = ${spaceId} AND status IN ${openProposalStatusList}
          ORDER BY proposal_id LIMIT 1001`
        const proposals = yield* Effect.forEach(proposalRows, ({ sources_json, ...row }) =>
          decodeJson(Schema.Array(TaskSourceRecordSchema), sources_json).pipe(
            Effect.map((sources) => ({ ...row, sources }))
          )
        )
        const refusedProposals = yield* sql<{
          readonly proposal_id: string
          readonly status: "rejected" | "expired"
          readonly sources: string
          readonly reason: string
        }>`SELECT proposal_id, status, sources_json AS sources,
      json_extract(capture_json, '$.reason') AS reason
      FROM task_proposals
      WHERE space_id = ${spaceId} AND status IN ${refusedProposalStatusList}
      ORDER BY proposal_id LIMIT 1001`
        const stoppedTasks = yield* sql<{
          readonly proposal_id: string | null
          readonly item_id: string
          readonly task_ref: string | null
          readonly text: string
          readonly sources: string
          readonly reason: string
        }>`SELECT task.item_id, task.task_ref, task.text,
      (SELECT proposal.proposal_id FROM task_proposals AS proposal
        WHERE proposal.item_id = task.item_id AND proposal.status = 'accepted'
        ORDER BY proposal.proposal_id LIMIT 1) AS proposal_id,
      COALESCE((SELECT json_group_array(json(cited.source)) FROM (SELECT source.source
        FROM space_task_sources AS source WHERE source.item_id = task.item_id
        ORDER BY source.source_key) AS cited), '[]') AS sources,
      COALESCE(json_extract(task.capture, '$.reason'), '') AS reason
      FROM space_tasks AS task
      WHERE task.space_id = ${spaceId} AND task.status = 'cancelled'
        AND json_extract(task.capture, '$.basis') = 'inferred'
      ORDER BY task.item_id LIMIT 1001`
        if (
          tasks.length > 1000 ||
          proposals.length > 1000 ||
          refusedProposals.length + stoppedTasks.length > 1000
        ) {
          return yield* workError(
            "conflict",
            "This Space exceeds the inference review window; automatic capture is paused until its complete history can be reviewed"
          )
        }
        const rejections = yield* Effect.forEach(
          [
            ...refusedProposals.map((row) => ({
              kind:
                row.status === TASK_PROPOSAL_STATUS.rejected
                  ? ("proposal" as const)
                  : ("expired" as const),
              item_id: null,
              task_ref: null,
              proposal_id: row.proposal_id,
              sources: row.sources,
              reason: row.reason
            })),
            ...stoppedTasks.map((row) => ({
              kind: "stopped_task" as const,
              item_id: row.item_id,
              task_ref: row.task_ref ?? namedPublicRef(row.text, row.item_id),
              proposal_id: row.proposal_id,
              sources: row.sources,
              reason: row.reason
            }))
          ],
          (row) =>
            decodeJson(Schema.Array(TaskSourceRecordSchema), row.sources).pipe(
              Effect.map((sources) => ({ ...row, sources }))
            )
        )
        const snapshot = sha256Hex(
          JSON.stringify({
            tasks,
            rejections,
            chats: ownerTurnFingerprint(chats),
            proposals: proposals.map(({ proposal_id, revision, status }) => ({
              proposal_id,
              revision,
              status
            }))
          })
        )
        return { snapshot, tasks, rejections, chats, proposals }
      })
    )
    .pipe(
      Effect.mapError((cause) =>
        cause instanceof WorkStoreError
          ? cause
          : workError("storage", "Could not review inferred work", cause)
      )
    )
})

export const assertInferenceAdmission = Effect.fn("Work.admitInference")(function* (
  sql: SqlClient.SqlClient,
  options: {
    readonly spaceId: string
    readonly runId: string
    readonly snapshot: string
    readonly sources: ReadonlyArray<TaskSourceRecord>
    readonly proposalId?: string
  }
) {
  yield* Effect.gen(function* () {
    const rows = yield* sql<{
      readonly inference_policy: string
      readonly captured_inference: string
      readonly origin_task: string | null
    }>`SELECT space.inference_policy,
      json_extract(run.metadata_json, '$.run_policy.space.inference') AS captured_inference,
      CASE WHEN json_extract(run.metadata_json, '$.run_context.origin.kind') = 'task'
        THEN json_extract(run.metadata_json, '$.run_context.origin.item_id') END AS origin_task
      FROM spaces AS space
      JOIN chat_runs AS run ON run.run_id = ${options.runId}
      WHERE space.space_id = ${options.spaceId} AND space.archived_at IS NULL
        AND ${runMayActSql(sql, "run")}
        AND json_extract(run.metadata_json, '$.run_policy.space.inference.enabled') = 1
        AND CASE json_extract(run.metadata_json, '$.run_context.origin.kind')
          WHEN 'task' THEN EXISTS (SELECT 1 FROM space_tasks AS origin_task
            WHERE origin_task.item_id = json_extract(run.metadata_json, '$.run_context.origin.item_id')
              AND origin_task.space_id = space.space_id)
          WHEN 'automation' THEN json_extract(run.metadata_json, '$.run_policy.space.space_id') = space.space_id
          ELSE 0 END`
    const policy = yield* decodeJson(TaskInferencePolicySchema, rows[0]?.inference_policy ?? "null")
    const captured = yield* decodeJson(
      TaskInferencePolicySchema,
      rows[0]?.captured_inference ?? "null"
    )
    if (!policy.enabled || !captured.enabled)
      return yield* workError("conflict", "Task inference is disabled for this Space")
    const unanchored = offerAnchorRefusal(options.sources)
    if (unanchored !== undefined) return yield* workError("invalid", unanchored)
    const review = yield* readInferenceReview({ sql, consistent: (read) => read }, options.spaceId)
    if (review.snapshot !== options.snapshot) return yield* workError("conflict", WORK_CHANGED)
    yield* assertCitedTurnsFinished(sql, options.sources)
    for (const source of options.sources) {
      if (source.revision === null)
        return yield* workError("invalid", "Inferred Tasks require exact evidence revisions")
      if (source.kind === SOURCE_KIND.chat) {
        const evidence =
          yield* sql`SELECT 1 FROM chat_runs AS run JOIN sessions AS session ON session.session_id = run.session_id
          WHERE run.session_id = ${source.session_id} AND session.space_id = ${options.spaceId}
            AND json_extract(run.metadata_json, '$.turn_id') = ${source.turn_id}
            AND ${source.revision} = ${source.turn_id} LIMIT 1`
        if (evidence.length === 0)
          return yield* workError(
            "invalid",
            "Chat evidence must identify a recorded turn in this Space"
          )
      } else if (source.kind === SOURCE_KIND.task) {
        yield* assertCurrentTaskRevision(sql, source.item_id, source.revision)
        if (source.item_id !== rows[0]?.origin_task)
          return yield* workError(
            "invalid",
            "A proposal cites only the Task whose worker is proposing it"
          )
      } else if (source.kind === SOURCE_KIND.space) {
        return yield* workError("invalid", BARE_SPACE)
      }
    }
    yield* assertItemEvidence(sql, {
      proposalId: options.proposalId,
      sources: options.sources
    })
    yield* assertOpenProposalRoom(sql, { spaceId: options.spaceId, proposalId: options.proposalId })
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof WorkStoreError
        ? cause
        : workError(
            "invalid",
            "Inference requires an enabled Space worker and valid observed evidence",
            cause
          )
    )
  )
})

export const assertMainProposalAdmission = Effect.fn("Work.admitMainProposal")(function* (
  sql: SqlClient.SqlClient,
  options: {
    readonly spaceId: string
    readonly runId: string
    readonly snapshot: string
    readonly sources: ReadonlyArray<TaskSourceRecord>
    readonly proposalId: string
  }
) {
  yield* Effect.gen(function* () {
    const rows = yield* sql<{
      readonly session_id: string
      readonly origin_task: string | null
    }>`SELECT run.session_id,
      CASE WHEN json_extract(run.metadata_json, '$.run_context.origin.kind') = 'task'
        THEN json_extract(run.metadata_json, '$.run_context.origin.item_id') END AS origin_task
      FROM chat_runs AS run
      WHERE run.run_id = ${options.runId} AND ${runMayActSql(sql, "run")}
        AND json_extract(run.metadata_json, '$.run_policy.space.space_id') IS NULL
        AND json_extract(run.metadata_json, '$.run_context.origin.kind') IN ('automation', 'task')`
    const run = rows[0]
    if (run === undefined)
      return yield* workError(
        "conflict",
        "Only an Automation or a Task worker with no Space proposes to the Main Space"
      )
    const unanchored = offerAnchorRefusal(options.sources)
    if (unanchored !== undefined) return yield* workError("invalid", unanchored)
    const review = yield* readInferenceReview({ sql, consistent: (read) => read }, options.spaceId)
    if (review.snapshot !== options.snapshot) return yield* workError("conflict", WORK_CHANGED)
    for (const source of options.sources) {
      if (source.kind === SOURCE_KIND.chat) {
        const own = yield* sql`SELECT 1 FROM chat_runs WHERE session_id = ${run.session_id}
          AND session_id = ${source.session_id}
          AND json_extract(metadata_json, '$.turn_id') = ${source.turn_id}
          AND ${source.revision} = ${source.turn_id} LIMIT 1`
        if (own.length === 0)
          return yield* workError(
            "invalid",
            "Chat evidence must be a recorded turn of this run's chat"
          )
      } else if (source.kind === SOURCE_KIND.task) {
        yield* assertCurrentTaskRevision(sql, source.item_id, source.revision)
        if (source.item_id !== run.origin_task)
          return yield* workError(
            "invalid",
            "A proposal cites only the Task whose worker is proposing it"
          )
      } else if (source.kind === SOURCE_KIND.space) {
        return yield* workError("invalid", BARE_SPACE)
      }
    }
    yield* assertItemEvidence(sql, { proposalId: options.proposalId, sources: options.sources })
    yield* assertOpenProposalRoom(sql, { spaceId: options.spaceId, proposalId: options.proposalId })
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof WorkStoreError
        ? cause
        : workError("invalid", "Could not admit the proposal to the Main Space", cause)
    )
  )
})

const assertCitedTurnsFinished = Effect.fn("Work.citedTurnsFinished")(function* (
  sql: SqlClient.SqlClient,
  sources: ReadonlyArray<TaskSourceRecord>
) {
  for (const source of sources) {
    if (source.kind !== SOURCE_KIND.chat) continue
    const runs = yield* sql<{ readonly status: string }>`SELECT run.status
      FROM chat_runs AS run JOIN sessions AS session ON session.session_id = run.session_id
      WHERE run.session_id = ${source.session_id}
        AND json_extract(run.metadata_json, '$.turn_id') = ${source.turn_id}
        AND ${userChatSql("session")} AND session.archived_at IS NULL`
    if (!citedTurnFinished(runs.map((run) => run.status)))
      return yield* workError("conflict", UNFINISHED_TURN)
  }
})
