import type { SqlClient } from "effect/unstable/sql"
import { DateTime, Effect, Option, Schema } from "effect"
import {
  RESOLVED_PROPOSAL_TASK,
  type ResolveTaskProposalTask,
  TASK_PROPOSAL_ACCEPTED_IN,
  TASK_PROPOSAL_DECISION,
  TASK_PROPOSAL_PLACEMENT,
  TASK_PROPOSAL_RETIREMENT_SOURCE,
  TASK_PROPOSAL_START_SPACE,
  TASK_PROPOSAL_STATUS,
  type TaskProposalFields,
  type TaskProposalRetirement,
  type TaskProposalRetirementEvidence,
  type TaskProposalScope,
  type TaskProposalState
} from "@arden-hq/protocol/proposals"
import {
  ResolveTaskProposalInputSchema,
  TaskProposalSchema
} from "@arden-hq/protocol/effect/proposals"
import { SIGNAL_SOURCE } from "@arden-hq/protocol/signals"
import { SOURCE_KIND, SPACE_TASK_CAPTURE_BASIS } from "@arden-hq/protocol/spaces/work"
import { SpaceTaskCaptureInputSchema } from "@arden-hq/protocol/effect/spaces/work"

import type { SessionLifecycleEvents } from "../sessions/events.js"
import type { Writer } from "./deps.js"
import { RECORDED_HISTORY_ERROR_TAG } from "../history.js"
import { RunContextSchema } from "../runs/stored-context.js"
import { TaskProposalConflictError } from "../proposals/conflict.js"
import {
  assertInferenceAdmission,
  assertMainProposalAdmission,
  canonicalizeSources,
  decided,
  evidenceKey,
  expireOverdueOffers,
  failure,
  normalized,
  proposalHash,
  type ProposalRow,
  putOfferOff,
  restartOfferWait,
  sourceIdentity,
  TASK_PROPOSAL_ID_PREFIX
} from "./work-inference.js"
import { captureMutationVersions } from "./mutation-links.js"
import { decodeJson } from "./json.js"
import { decodeKeyedTaskDraftEffect } from "../work/task-input.js"
import { githubItemUrl } from "../connections/item-url.js"
import { isOrdinaryChat } from "./work-items.js"
import { mainSpaceId } from "./space-row.js"
import { makeWorkCaptureSql } from "./work-capture.js"
import { makeWorkEvents } from "./task-next-move.js"
import { preserveOrMap } from "./store-helpers.js"
import { publicSource, publicTask } from "../work/public.js"
import { readRecordedHistory } from "./recorded-history.js"
import { refusedProposalStatusList } from "./status-sets.js"
import { storedOfferStands } from "./permission-rules.js"
import {
  type ProposeSpaceTaskInput,
  type TaskProposalSettlementAuthority,
  type TaskProposalStore,
  TaskProposalStoreError
} from "../proposals/store.js"
import {
  type RetirementSourceRecord,
  RetirementSourceRecordSchema,
  TaskRecordSchema,
  type TaskSourceRecord,
  TaskSourceRecordSchema
} from "../work/task-record.js"
import { userChatSql } from "./chat-ownership.js"

const conflict = (kind: TaskProposalConflictError["kind"], message: string) =>
  new TaskProposalConflictError({ kind, message })

const preserveProposal = (message: string) =>
  preserveOrMap(
    (e): e is TaskProposalStoreError => e instanceof TaskProposalStoreError,
    (cause) => failure("storage", message, cause)
  )

const makeTaskProposalStart = ({
  sql,
  work
}: {
  readonly sql: SqlClient.SqlClient
  readonly work: ReturnType<typeof makeWorkCaptureSql>
}) => {
  const createFromProposal = Effect.fn("TaskProposal.createFromProposal")(function* (
    row: ProposalRow,
    spaceId: string,
    sources: ReadonlyArray<TaskSourceRecord>
  ) {
    for (const source of sources) {
      if (source.kind !== SOURCE_KIND.connection_item) continue
      const stored = yield* sql`SELECT 1 FROM connection_items WHERE item_id = ${source.item_id}`
      if (stored.length === 0) return yield* conflict("source_unavailable", "That item expired")
    }
    return yield* work.createInTransaction({
      scope: { kind: "space", spaceId },
      input: { key: row.stable_key, text: row.text, body: row.body, owner: row.owner },
      actor: "user",
      taskSources: sources,
      capture: yield* decodeJson(SpaceTaskCaptureInputSchema, row.capture_json),
      settledInference: true,
      reuseExisting: true
    })
  })

  const startOnSpace = Effect.fn("TaskProposal.startOnSpace")(function* (
    row: ProposalRow,
    spaceId: string,
    picked: string | undefined,
    authority: TaskProposalSettlementAuthority
  ) {
    if (picked !== undefined && picked !== spaceId)
      return yield* failure("invalid", "A Space's proposal starts on that Space")
    const spaces =
      yield* sql`SELECT 1 FROM spaces WHERE space_id = ${spaceId} AND archived_at IS NULL`
    if (spaces.length === 0)
      return yield* conflict("space_unavailable", "This Space is no longer available")
    const authoringSources = yield* sql`SELECT 1 FROM sessions AS session
      JOIN chat_runs AS run ON run.session_id = session.session_id
      WHERE session.session_id = ${row.source_session_id} AND session.space_id = ${spaceId}
        AND session.archived_at IS NULL AND run.run_id = ${row.source_run_id}
        AND json_extract(run.metadata_json, '$.turn_id') = ${row.source_turn_id} LIMIT 1`
    if (authoringSources.length === 0)
      return yield* conflict(
        "source_unavailable",
        "The Task proposal source is no longer available"
      )
    const sources = yield* decodeJson(Schema.Array(TaskSourceRecordSchema), row.sources_json)
    for (const source of sources) {
      if (source.kind === SOURCE_KIND.chat) {
        const available = yield* sql`SELECT 1 FROM sessions AS session
          JOIN chat_runs AS run ON run.session_id = session.session_id
          WHERE session.space_id = ${spaceId} AND session.session_id = ${source.session_id}
            AND ${userChatSql("session")} AND session.archived_at IS NULL
            AND json_extract(run.metadata_json, '$.turn_id') = ${source.turn_id}
            AND ${source.revision} = ${source.turn_id} LIMIT 1`
        if (available.length === 0)
          return yield* conflict(
            "source_unavailable",
            "Task proposal evidence is no longer available"
          )
      } else if (
        source.kind === SOURCE_KIND.memory &&
        !authority.memory.some(
          (c) => c.page_ref === source.page_ref && c.revision === source.revision
        )
      ) {
        return yield* conflict(
          "source_changed",
          "Task proposal Memory evidence changed or left this Space"
        )
      }
    }
    return yield* createFromProposal(row, spaceId, sources)
  })

  return {
    startOnSpace,
    authoredWithoutSpace: (row: ProposalRow) =>
      sql`SELECT 1 FROM chat_runs WHERE run_id = ${row.source_run_id}
        AND json_extract(metadata_json, '$.run_policy.space.space_id') IS NULL`.pipe(
        Effect.map((rows) => rows.length > 0)
      ),
    startWithoutSpace: Effect.fn("TaskProposal.startWithoutSpace")(function* (
      row: ProposalRow,
      spaceId: string
    ) {
      const spaces =
        yield* sql`SELECT 1 FROM spaces WHERE space_id = ${spaceId} AND archived_at IS NULL`
      if (spaces.length === 0) return yield* conflict("space_unavailable", "That Space is archived")
      const sources = yield* decodeJson(Schema.Array(TaskSourceRecordSchema), row.sources_json)
      return yield* createFromProposal(row, spaceId, sources)
    })
  }
}

const StoredRetirementSchema = Schema.Struct({
  reason: Schema.String,
  sources: Schema.optionalKey(Schema.Array(RetirementSourceRecordSchema))
})

const NO_RETIREMENT: TaskProposalRetirement = { reason: "", evidence: [] }

interface Names {
  readonly chats: ReadonlyMap<string, string | null>
  readonly tasks: ReadonlyMap<string, string>
  readonly items: ReadonlyMap<string, { readonly title: string; readonly url: string | null }>
}

const namesOf = Effect.fn("TaskProposal.retirementNames")(function* (
  sql: SqlClient.SqlClient,
  sources: ReadonlyArray<RetirementSourceRecord>
) {
  const ids = (pick: (s: RetirementSourceRecord) => string | undefined) => [
    ...new Set(sources.flatMap((s) => pick(s) ?? []))
  ]
  const sessionIds = ids((s) =>
    s.kind === TASK_PROPOSAL_RETIREMENT_SOURCE.chat ||
    s.kind === TASK_PROPOSAL_RETIREMENT_SOURCE.chat_action
      ? s.session_id
      : undefined
  )
  const taskIds = ids((s) =>
    s.kind === TASK_PROPOSAL_RETIREMENT_SOURCE.task ? s.item_id : undefined
  )
  const itemIds = ids((s) =>
    s.kind === TASK_PROPOSAL_RETIREMENT_SOURCE.connection_item ? s.item_id : undefined
  )
  const sessions =
    sessionIds.length === 0
      ? []
      : yield* sql<{ readonly session_id: string; readonly name: string | null }>`
          SELECT session_id, name FROM sessions WHERE session_id IN ${sql.in(sessionIds)}`
  const tasks =
    taskIds.length === 0
      ? []
      : yield* sql<{ readonly item_id: string; readonly text: string }>`
          SELECT item_id, text FROM space_tasks WHERE item_id IN ${sql.in(taskIds)}`
  const items =
    itemIds.length === 0
      ? []
      : yield* sql<{
          readonly item_id: string
          readonly title: string
          readonly source: string
          readonly thread_key: string
        }>`SELECT item_id, title, source, thread_key FROM connection_items
            WHERE item_id IN ${sql.in(itemIds)}`
  return {
    chats: new Map(sessions.map((r) => [r.session_id, r.name?.trim() || null])),
    tasks: new Map(tasks.map((r) => [r.item_id, r.text])),
    items: new Map(
      items.map((r) => [
        r.item_id,
        {
          title: r.title,
          url: r.source === SIGNAL_SOURCE.github ? (githubItemUrl(r.thread_key) ?? null) : null
        }
      ])
    )
  }
})

const evidenceOf = (source: RetirementSourceRecord, names: Names) => {
  switch (source.kind) {
    case TASK_PROPOSAL_RETIREMENT_SOURCE.chat:
    case TASK_PROPOSAL_RETIREMENT_SOURCE.chat_action: {
      const label = names.chats.get(source.session_id)
      return label === undefined
        ? undefined
        : {
            kind: "chat" as const,
            session_id: source.session_id,
            turn:
              source.turn_id === null
                ? { kind: "whole_chat" as const }
                : { kind: "turn" as const, turn_id: source.turn_id },
            label:
              label === null
                ? { kind: "unnamed" as const }
                : { kind: "named" as const, name: label }
          }
    }
    case TASK_PROPOSAL_RETIREMENT_SOURCE.memory:
      return { kind: "memory" as const, page_ref: source.page_ref }
    case TASK_PROPOSAL_RETIREMENT_SOURCE.task: {
      const label = names.tasks.get(source.item_id)
      return label === undefined
        ? undefined
        : { kind: "task" as const, item_id: source.item_id, label }
    }
    case TASK_PROPOSAL_RETIREMENT_SOURCE.connection_item: {
      const item = names.items.get(source.item_id)
      return item === undefined
        ? undefined
        : {
            kind: "connection_item" as const,
            item_id: source.item_id,
            label: item.title,
            link:
              item.url === null
                ? { kind: "unlinked" as const }
                : { kind: "linked" as const, url: item.url }
          }
    }
    case TASK_PROPOSAL_RETIREMENT_SOURCE.space:
      return undefined
  }
}

const projectRetirements = Effect.fn("TaskProposal.projectRetirements")(function* (
  sql: SqlClient.SqlClient,
  rows: ReadonlyArray<{ readonly proposal_id: string; readonly retirement_json: string | null }>
) {
  const stored = new Map<string, typeof StoredRetirementSchema.Type | undefined>()
  for (const row of rows) {
    if (row.retirement_json === null) continue
    stored.set(
      row.proposal_id,
      Option.getOrUndefined(
        yield* Effect.option(decodeJson(StoredRetirementSchema, row.retirement_json))
      )
    )
  }
  const names = yield* namesOf(
    sql,
    [...stored.values()].flatMap((r) => r?.sources ?? [])
  ).pipe(
    Effect.orElseSucceed((): Names => ({ chats: new Map(), tasks: new Map(), items: new Map() }))
  )
  const result = new Map<string, TaskProposalRetirement>()
  for (const [proposalId, receipt] of stored) {
    if (receipt === undefined) {
      result.set(proposalId, NO_RETIREMENT)
      continue
    }
    const evidence = new Map<string, TaskProposalRetirementEvidence>()
    for (const source of receipt.sources ?? []) {
      const found = evidenceOf(source, names)
      if (found !== undefined) evidence.set(JSON.stringify(found), found)
    }
    result.set(proposalId, { reason: receipt.reason, evidence: [...evidence.values()] })
  }
  return result
})

const SignalSnapshotSchema = Schema.Struct({
  source: Schema.NonEmptyString,
  title: Schema.String,
  from: Schema.NullOr(Schema.String)
})

const settled =
  (status: "rejected" | "expired") =>
  (row: ProposalRow): TaskProposalState | undefined =>
    row.settled_at === null ? undefined : { status, settled_at: row.settled_at }

const STATE_OF: {
  readonly [Status in ProposalRow["status"]]: (
    row: ProposalRow,
    retirement: TaskProposalRetirement | undefined
  ) => TaskProposalState | undefined
} = {
  held: () => ({ status: "held" }),
  offered: (row) => ({
    status: "offered",
    put_off:
      row.put_off_until === null
        ? { kind: "in_view" }
        : { kind: "put_off", until: row.put_off_until }
  }),
  accepted: (row) =>
    row.settled_at === null
      ? undefined
      : {
          status: "accepted",
          settled_at: row.settled_at,
          task: row.item_id === null ? { kind: "gone" } : { kind: "kept", item_id: row.item_id }
        },
  rejected: settled("rejected"),
  expired: settled("expired"),
  retired: (row, retirement) =>
    row.settled_at === null
      ? undefined
      : { status: "retired", settled_at: row.settled_at, retirement: retirement ?? NO_RETIREMENT }
}

const proposalFieldsOf = (
  row: ProposalRow,
  parts: Pick<TaskProposalFields, "capture" | "signal"> & {
    readonly sources: ReadonlyArray<TaskSourceRecord>
  }
) => {
  const placement =
    row.space_id !== null ? ({ kind: "space", space_id: row.space_id } as const) : undefined
  const placed =
    placement ??
    (row.chat_session_id !== null
      ? ({ kind: "chat", session_id: row.chat_session_id } as const)
      : undefined)
  if (placed === undefined) return undefined
  return {
    proposal_id: row.proposal_id,
    placement: placed,
    stable_key: row.stable_key,
    text: row.text,
    body: row.body === null ? { kind: "plain" } : { kind: "detailed", text: row.body },
    owner: row.owner,
    ...parts,
    sources: parts.sources.map(publicSource),
    origin:
      row.source_run_id === null ||
      row.source_session_id === null ||
      row.source_turn_id === null ||
      row.source_tool_call_id === null
        ? { kind: "router" }
        : {
            kind: "run",
            run_id: row.source_run_id,
            session_id: row.source_session_id,
            turn_id: row.source_turn_id,
            tool_call_id: row.source_tool_call_id
          },
    revision: row.revision,
    created_at: row.created_at,
    updated_at: row.updated_at
  }
}

const UNSTARTED: Extract<
  ResolveTaskProposalTask,
  { readonly kind: typeof RESOLVED_PROPOSAL_TASK.unstarted }
> = { kind: RESOLVED_PROPOSAL_TASK.unstarted }

export const makeTaskProposalStore = (options: {
  readonly reader: SqlClient.SqlClient
  readonly writer: Writer
  readonly sessionEvents: SessionLifecycleEvents["Service"]
}): TaskProposalStore["Service"] => {
  const { writer, sessionEvents } = options
  const sql = writer.sql
  const work = makeWorkCaptureSql({ writer, sessionEvents, ...makeWorkEvents(sql, sessionEvents) })
  const corrupt = (cause: unknown) => failure("storage", "Stored Task proposal is corrupt", cause)

  const project = Effect.fn("TaskProposal.project")(
    function* (row: ProposalRow, known?: ReadonlyMap<string, TaskProposalRetirement>) {
      const capture = yield* decodeJson(SpaceTaskCaptureInputSchema, row.capture_json)
      const sources = yield* decodeJson(Schema.Array(TaskSourceRecordSchema), row.sources_json)
      const signal =
        row.signal_json === null
          ? undefined
          : yield* decodeJson(SignalSnapshotSchema, row.signal_json)
      const retirement =
        row.retirement_json === null
          ? undefined
          : (known ?? (yield* projectRetirements(sql, [row]))).get(row.proposal_id)
      const fields = proposalFieldsOf(row, {
        capture,
        sources,
        signal:
          signal === undefined
            ? { kind: "unsignalled" as const }
            : {
                kind: "signal" as const,
                source: signal.source,
                title: signal.title,
                from:
                  signal.from === null
                    ? { kind: "unnamed" as const }
                    : { kind: "named" as const, name: signal.from }
              }
      })
      const state = STATE_OF[row.status](row, retirement)
      if (fields === undefined || state === undefined) return yield* corrupt(row.proposal_id)
      return yield* Schema.decodeUnknownEffect(TaskProposalSchema)({ ...fields, ...state })
    },
    Effect.mapError(preserveProposal("Stored Task proposal is corrupt"))
  )

  const read = Effect.fn("TaskProposal.read")(function* (proposalId: string) {
    const [row] =
      yield* sql<ProposalRow>`SELECT * FROM task_proposals WHERE proposal_id = ${proposalId}`
    if (row === undefined) return yield* failure("not_found", "Task proposal not found")
    return row
  })

  const { startOnSpace, authoredWithoutSpace, startWithoutSpace } = makeTaskProposalStart({
    sql,
    work
  })

  return {
    list: Effect.fn("TaskProposal.list")(
      function* (scope: TaskProposalScope) {
        const rows =
          scope.place === TASK_PROPOSAL_PLACEMENT.space
            ? yield* sql<ProposalRow>`SELECT * FROM task_proposals
                WHERE place = 'space' AND space_id = ${scope.spaceId}
                ORDER BY updated_at DESC, proposal_id`
            : yield* sql<ProposalRow>`SELECT * FROM task_proposals
                WHERE place = 'chat' AND chat_session_id = ${scope.sessionId}
                ORDER BY updated_at DESC, proposal_id`
        const retirements = yield* projectRetirements(sql, rows)
        return { proposals: yield* Effect.forEach(rows, (row) => project(row, retirements)) }
      },
      Effect.mapError(preserveProposal("Could not list Task proposals"))
    ),
    get: Effect.fn("TaskProposal.get")(
      function* (proposalId) {
        const [row] =
          yield* sql<ProposalRow>`SELECT * FROM task_proposals WHERE proposal_id = ${proposalId}`
        return row === undefined ? undefined : yield* project(row)
      },
      Effect.mapError(preserveProposal("Could not read Task proposal"))
    ),
    propose: Effect.fn("TaskProposal.propose")(
      function* (request: ProposeSpaceTaskInput) {
        const input = yield* decodeKeyedTaskDraftEffect(request.input).pipe(
          Effect.mapError((cause) => failure("invalid", "Invalid proposed Task", cause))
        )
        const taskCapture = yield* Schema.decodeUnknownEffect(SpaceTaskCaptureInputSchema)(
          request.capture,
          { onExcessProperty: "error" }
        ).pipe(
          Effect.mapError((cause) => failure("invalid", "Invalid proposed Task capture", cause))
        )
        if (taskCapture.basis !== SPACE_TASK_CAPTURE_BASIS.inferred)
          return yield* failure("invalid", "Task proposals require inferred capture")
        const decodedSources = yield* Schema.decodeUnknownEffect(
          Schema.Array(TaskSourceRecordSchema)
        )(request.sources, { onExcessProperty: "error" }).pipe(
          Effect.mapError((cause) => failure("invalid", "Invalid proposed Task evidence", cause))
        )
        if (decodedSources.length === 0)
          return yield* failure("invalid", "Task proposals require source evidence")
        const sources = yield* canonicalizeSources(decodedSources)
        const spaceId = request.spaceId ?? (yield* mainSpaceId(sql))
        const dedupeKey = proposalHash([spaceId, input.key, normalized(sources, sourceIdentity)])
        const proposalId = `${TASK_PROPOSAL_ID_PREFIX}${dedupeKey}`
        const evidenceRevisionKey = evidenceKey(sources)
        const owner = input.owner ?? "worker"
        const candidateHash = proposalHash({
          stable_key: input.key,
          text: input.text,
          body: input.body ?? null,
          owner,
          capture: taskCapture,
          sources
        })
        const now = DateTime.formatIso(yield* DateTime.now)

        return yield* writer.transact(
          Effect.gen(function* () {
            const recordVersions = yield* captureMutationVersions(sql, {
              domain: "proposal",
              id: proposalId,
              identity: { runId: request.runId, toolCallId: request.toolCallId }
            })
            const [existing] = yield* sql<
              ProposalRow & { readonly retired_evidence_key: string | null }
            >`SELECT *, json_extract(retirement_json, '$.evidence_revision_key') AS retired_evidence_key
              FROM task_proposals
              WHERE proposal_id = ${proposalId}
                OR (place = 'space' AND space_id = ${spaceId}
                  AND stable_key = ${input.key} AND status IN ${refusedProposalStatusList})
              ORDER BY status IN ${refusedProposalStatusList} DESC, settled_at DESC LIMIT 1`
            if (
              existing !== undefined &&
              storedOfferStands(existing, { evidenceKey: evidenceRevisionKey, candidateHash })
            )
              return yield* project(existing)
            const admission = {
              spaceId: request.spaceId ?? spaceId,
              runId: request.runId,
              snapshot: request.inferenceSnapshot,
              sources,
              proposalId
            }
            yield* (
              request.spaceId === undefined
                ? assertMainProposalAdmission(sql, admission)
                : assertInferenceAdmission(sql, admission)
            ).pipe(Effect.mapError((error) => failure(error.reason, error.message, error)))
            const [run] = yield* sql<{
              readonly session_id: string
              readonly turn_id: string | null
              readonly context_json: string
            }>`SELECT session_id, json_extract(metadata_json, '$.turn_id') AS turn_id,
                json_extract(metadata_json, '$.run_context') AS context_json
              FROM chat_runs WHERE run_id = ${request.runId}`
            if (run === undefined || run.session_id !== request.sessionId || run.turn_id === null)
              return yield* failure(
                "invalid",
                "Task proposal source identity is not the active Run"
              )
            const context = yield* decodeJson(RunContextSchema, run.context_json)
            const capturePolicy = {
              origin: context.origin.kind,
              task_item_id: context.task?.item_id ?? null,
              task_generation: context.task?.generation ?? null
            }
            const [signal] = yield* sql<{ readonly signal: string }>`SELECT json_object(
                'source', item.source, 'account', item.account, 'thread_key', item.thread_key,
                'title', item.title, 'from', item.sender) AS signal
              FROM json_each(${JSON.stringify(sources)}) AS cited
              JOIN connection_items AS item ON item.item_id = json_extract(cited.value, '$.item_id')
              WHERE json_extract(cited.value, '$.kind') = 'connection_item'
              ORDER BY cited.key LIMIT 1`
            yield* sql`INSERT INTO task_proposals (
              proposal_id, place, space_id, dedupe_key, stable_key, text, body, owner,
              capture_json, sources_json, signal_json, evidence_revision_key, candidate_hash,
              source_run_id, source_session_id, source_turn_id, source_tool_call_id,
              capture_policy_json, revision, seq, status, item_id, settlement_client_id,
              settlement_decision, settlement_task_json, created_at, updated_at, settled_at
            ) VALUES (
              ${proposalId}, 'space', ${spaceId}, ${dedupeKey}, ${input.key}, ${input.text},
              ${input.body ?? null}, ${owner}, ${JSON.stringify(taskCapture)},
              ${JSON.stringify(sources)}, ${signal?.signal ?? null}, ${evidenceRevisionKey},
              ${candidateHash}, ${request.runId}, ${request.sessionId}, ${run.turn_id},
              ${request.toolCallId}, ${JSON.stringify(capturePolicy)},
              ${existing === undefined ? 0 : existing.revision + 1},
              (SELECT COALESCE(MAX(seq), 0) + 1 FROM task_proposals), 'offered', NULL, NULL, NULL,
              NULL, ${existing?.created_at ?? now}, ${now}, NULL
            ) ON CONFLICT(proposal_id) DO UPDATE SET
              stable_key = excluded.stable_key, text = excluded.text, body = excluded.body,
              owner = excluded.owner, capture_json = excluded.capture_json,
              sources_json = excluded.sources_json, signal_json = excluded.signal_json,
              evidence_revision_key = excluded.evidence_revision_key,
              candidate_hash = excluded.candidate_hash, source_run_id = excluded.source_run_id,
              source_session_id = excluded.source_session_id, source_turn_id = excluded.source_turn_id,
              source_tool_call_id = excluded.source_tool_call_id,
              capture_policy_json = excluded.capture_policy_json, revision = excluded.revision,
              status = 'offered', item_id = NULL, settlement_client_id = NULL,
              settlement_decision = NULL, settlement_task_json = NULL,
              updated_at = excluded.updated_at, settled_at = NULL, retirement_json = NULL, ${restartOfferWait}`
            const proposal = yield* project(yield* read(proposalId))
            yield* recordVersions
            return proposal
          })
        )
      },
      Effect.mapError(preserveProposal("Could not record Task proposal"))
    ),
    memoryScope: Effect.fn("TaskProposal.memoryScope")(
      function* (proposalId) {
        const row = yield* read(proposalId)
        return row.space_id === null || (yield* authoredWithoutSpace(row))
          ? undefined
          : row.space_id
      },
      Effect.mapError(preserveProposal("Could not read Task proposal"))
    ),
    resolve: Effect.fn("TaskProposal.resolve")(
      function* (proposalId, request, authority) {
        const input = yield* Schema.decodeUnknownEffect(ResolveTaskProposalInputSchema)(request, {
          onExcessProperty: "error"
        }).pipe(
          Effect.mapError((cause) => failure("invalid", "Invalid Task proposal decision", cause))
        )
        const at = yield* DateTime.now
        const now = DateTime.formatIso(at)
        return yield* writer.transact(
          Effect.gen(function* () {
            const row = yield* read(proposalId)
            if (row.status === TASK_PROPOSAL_STATUS.retired)
              return yield* conflict(
                "settled",
                "This proposal was retired after its evidence was reviewed"
              )
            if (row.status === TASK_PROPOSAL_STATUS.expired)
              return yield* conflict("settled", "This offer expired unanswered")
            if (decided(row.status)) {
              if (
                row.settlement_client_id !== input.client_id ||
                row.settlement_decision !== input.decision
              )
                return yield* conflict(
                  "settled",
                  "This Task proposal was already resolved differently"
                )
              const proposal = yield* project(row)
              if (row.settlement_task_json === null) return { proposal, task: UNSTARTED }
              const saved = yield* decodeJson(
                Schema.Record(Schema.String, Schema.Json),
                row.settlement_task_json
              )
              const receipt = yield* Schema.decodeUnknownEffect(TaskRecordSchema)({
                history_revision: null,
                ...saved
              })
              return { proposal, task: { kind: "started" as const, task: publicTask(receipt) } }
            }
            if (row.status === TASK_PROPOSAL_STATUS.held)
              return yield* conflict("not_offered", "This suggestion is not open yet")
            if (row.revision !== input.expected_revision)
              return yield* conflict(
                "proposal_changed",
                "This Task proposal changed; review it again"
              )
            if (input.decision === TASK_PROPOSAL_DECISION.later) {
              yield* putOfferOff(sql, proposalId, at)
              return { proposal: yield* project(yield* read(proposalId)), task: UNSTARTED }
            }
            if (input.decision === TASK_PROPOSAL_DECISION.reject) {
              yield* sql`UPDATE task_proposals SET status = 'rejected',
                settlement_client_id = ${input.client_id}, settlement_decision = 'reject',
                updated_at = ${now}, settled_at = ${now}
                WHERE proposal_id = ${proposalId} AND status = 'offered'`
              return { proposal: yield* project(yield* read(proposalId)), task: UNSTARTED }
            }
            if (row.space_id === null)
              return yield* failure("invalid", "A chat's suggestions cannot be started yet")
            const picked =
              input.space.kind === TASK_PROPOSAL_START_SPACE.chosen
                ? input.space.space_id
                : undefined
            const task = (yield* authoredWithoutSpace(row))
              ? yield* startWithoutSpace(row, picked ?? row.space_id)
              : yield* startOnSpace(row, row.space_id, picked, authority)
            const acceptedIn =
              input.accepted_in.kind === TASK_PROPOSAL_ACCEPTED_IN.chat
                ? input.accepted_in.session_id
                : undefined
            if (acceptedIn !== undefined && (yield* isOrdinaryChat(sql, acceptedIn)))
              yield* sql`UPDATE space_tasks SET home_session_id = ${acceptedIn}
                WHERE item_id = ${task.item_id} AND space_id IS NOT NULL`
            yield* sql`UPDATE task_proposals SET status = 'accepted', item_id = ${task.item_id},
              settlement_client_id = ${input.client_id}, settlement_decision = 'accept',
              settlement_task_json = ${JSON.stringify(task)}, updated_at = ${now}, settled_at = ${now}
              WHERE proposal_id = ${proposalId} AND status = 'offered'`
            return {
              proposal: yield* project(yield* read(proposalId)),
              task: { kind: "started" as const, task: publicTask(task) }
            }
          })
        )
      },
      Effect.mapError((cause) =>
        cause instanceof TaskProposalStoreError || cause instanceof TaskProposalConflictError
          ? cause
          : failure("storage", "Could not resolve Task proposal", cause)
      )
    ),
    expireOffers: Effect.fn("TaskProposal.expireOffers")(
      function* () {
        const now = yield* DateTime.now
        return yield* writer.transact(
          expireOverdueOffers(sql, now).pipe(Effect.map((expired) => expired.length))
        )
      },
      Effect.mapError((cause) => failure("storage", "Could not expire Task proposals", cause))
    ),
    history: (input) =>
      writer
        .snapshot(readRecordedHistory(options.reader, "proposal", input))
        .pipe(
          Effect.mapError((cause) =>
            failure(
              cause._tag === RECORDED_HISTORY_ERROR_TAG ? cause.reason : "storage",
              cause.message,
              cause
            )
          )
        )
  }
}
