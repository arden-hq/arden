import type { SqlClient } from "effect/unstable/sql"
import type { SqlError } from "effect/unstable/sql/SqlError"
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
import type { UnitOfWork } from "../unit-of-work.js"
import type { WorkStoreError } from "../work/store.js"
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
import { decodeJson, type JsonColumnError } from "./json.js"
import { decodeKeyedTaskDraftEffect } from "../work/task-input.js"
import { githubItemUrl } from "../connections/item-url.js"
import { isOrdinaryChat } from "./work-items.js"
import { mainSpaceId } from "./space-row.js"
import { makeWorkCaptureSql } from "./work-capture.js"
import { makeWorkEvents } from "./task-next-move.js"
import { publicSource, publicTask } from "../work/public.js"
import { readRecordedHistory } from "./recorded-history.js"
import { refusedProposalStatusList } from "./status-sets.js"
import { storedOfferStands } from "./permission-rules.js"
import {
  type ProposeSpaceTaskInput,
  type TaskProposalSettlementAuthority,
  TaskProposalStore,
  TaskProposalStoreError
} from "../proposals/store.js"
import {
  type RetirementSourceRecord,
  RetirementSourceRecordSchema,
  type TaskRecord,
  TaskRecordSchema,
  type TaskSourceRecord,
  TaskSourceRecordSchema
} from "../work/task-record.js"
import { userChatSql } from "./chat-ownership.js"

type ProposalStartError =
  | WorkStoreError
  | SqlError
  | TaskProposalStoreError
  | TaskProposalConflictError
  | JsonColumnError

interface TaskProposalStart {
  readonly startOnSpace: (
    row: ProposalRow,
    spaceId: string,
    picked: string | undefined,
    authority: TaskProposalSettlementAuthority
  ) => Effect.Effect<TaskRecord, ProposalStartError, UnitOfWork>
  readonly authoredWithoutSpace: (row: ProposalRow) => Effect.Effect<boolean, SqlError>
  readonly startWithoutSpace: (
    row: ProposalRow,
    spaceId: string
  ) => Effect.Effect<TaskRecord, Exclude<ProposalStartError, TaskProposalStoreError>, UnitOfWork>
}

const makeTaskProposalStart = ({
  sql,
  work
}: {
  readonly sql: SqlClient.SqlClient
  readonly work: ReturnType<typeof makeWorkCaptureSql>
}): TaskProposalStart => {
  const assertItemsStored = Effect.fn("TaskProposal.assertItemsStored")(function* (
    sources: ReadonlyArray<typeof TaskSourceRecordSchema.Type>
  ) {
    for (const source of sources) {
      if (source.kind !== SOURCE_KIND.connection_item) continue
      const stored = yield* sql`SELECT 1 FROM connection_items WHERE item_id = ${source.item_id}`
      if (stored.length === 0)
        return yield* new TaskProposalConflictError({
          kind: "source_unavailable",
          message: "That item expired"
        })
    }
  })

  const validateStoredSources = Effect.fn("TaskProposal.validateSources")(function* (
    spaceId: string,
    sources: ReadonlyArray<typeof TaskSourceRecordSchema.Type>,
    authority: TaskProposalSettlementAuthority
  ) {
    for (const source of sources) {
      if (source.kind === SOURCE_KIND.chat) {
        const available = yield* sql`SELECT 1 FROM sessions AS session
          JOIN chat_runs AS run ON run.session_id = session.session_id
          WHERE session.space_id = ${spaceId} AND session.session_id = ${source.session_id}
            AND ${userChatSql("session")}
            AND session.archived_at IS NULL
            AND json_extract(run.metadata_json, '$.turn_id') = ${source.turn_id}
            AND ${source.revision} = ${source.turn_id}
          LIMIT 1`
        if (available.length === 0) {
          return yield* new TaskProposalConflictError({
            kind: "source_unavailable",
            message: "Task proposal evidence is no longer available"
          })
        }
      } else if (
        source.kind === SOURCE_KIND.memory &&
        !authority.memory.some(
          (candidate) =>
            candidate.page_ref === source.page_ref && candidate.revision === source.revision
        )
      ) {
        return yield* new TaskProposalConflictError({
          kind: "source_changed",
          message: "Task proposal Memory evidence changed or left this Space"
        })
      }
    }
  })

  const startOnSpace = Effect.fn("TaskProposal.startOnSpace")(function* (
    row: ProposalRow,
    spaceId: string,
    picked: string | undefined,
    authority: TaskProposalSettlementAuthority
  ) {
    if (picked !== undefined && picked !== spaceId)
      return yield* failure("invalid", "A Space's proposal starts on that Space")
    const spaces = yield* sql`SELECT 1 FROM spaces
      WHERE space_id = ${spaceId} AND archived_at IS NULL`
    if (spaces.length === 0) {
      return yield* new TaskProposalConflictError({
        kind: "space_unavailable",
        message: "This Space is no longer available"
      })
    }
    const authoringSources = yield* sql`SELECT 1
      FROM sessions AS session
      JOIN chat_runs AS run ON run.session_id = session.session_id
      WHERE session.session_id = ${row.source_session_id}
        AND session.space_id = ${spaceId}
        AND session.archived_at IS NULL
        AND run.run_id = ${row.source_run_id}
        AND json_extract(run.metadata_json, '$.turn_id') = ${row.source_turn_id}
      LIMIT 1`
    if (authoringSources.length === 0) {
      return yield* new TaskProposalConflictError({
        kind: "source_unavailable",
        message: "The Task proposal source is no longer available"
      })
    }
    const sources = yield* decodeJson(Schema.Array(TaskSourceRecordSchema), row.sources_json)
    yield* assertItemsStored(sources)
    yield* validateStoredSources(spaceId, sources, authority)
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

  const authoredWithoutSpace = (row: ProposalRow) =>
    sql`SELECT 1 FROM chat_runs WHERE run_id = ${row.source_run_id}
      AND json_extract(metadata_json, '$.run_policy.space.space_id') IS NULL`.pipe(
      Effect.map((rows) => rows.length > 0)
    )

  const startWithoutSpace = Effect.fn("TaskProposal.startWithoutSpace")(function* (
    row: ProposalRow,
    spaceId: string
  ) {
    const spaces =
      yield* sql`SELECT 1 FROM spaces WHERE space_id = ${spaceId} AND archived_at IS NULL`
    if (spaces.length === 0) {
      return yield* new TaskProposalConflictError({
        kind: "space_unavailable",
        message: "That Space is archived"
      })
    }
    const sources = yield* decodeJson(Schema.Array(TaskSourceRecordSchema), row.sources_json)
    yield* assertItemsStored(sources)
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
  return { startOnSpace, authoredWithoutSpace, startWithoutSpace }
}

const StoredRetirementSchema = Schema.Struct({
  reason: Schema.String,
  sources: Schema.optionalKey(Schema.Array(RetirementSourceRecordSchema))
})

type StoredSource = RetirementSourceRecord

const proposalRetirementViewNO_RETIREMENT: TaskProposalRetirement = { reason: "", evidence: [] }

interface Names {
  readonly chats: ReadonlyMap<string, string | null>
  readonly tasks: ReadonlyMap<string, string>
  readonly items: ReadonlyMap<string, { readonly title: string; readonly url: string | null }>
}

const projectRetirements = Effect.fn("TaskProposal.projectRetirements")(function* (
  sql: SqlClient.SqlClient,
  rows: ReadonlyArray<{ readonly proposal_id: string; readonly retirement_json: string | null }>
) {
  const stored = new Map<string, typeof StoredRetirementSchema.Type | undefined>()
  for (const row of rows) {
    if (row.retirement_json === null) continue
    const decoded = yield* Effect.option(decodeJson(StoredRetirementSchema, row.retirement_json))
    stored.set(row.proposal_id, Option.getOrUndefined(decoded))
  }
  const sources = [...stored.values()].flatMap((receipt) => receipt?.sources ?? [])
  const names = yield* namesOf(sql, sources).pipe(
    Effect.orElseSucceed((): Names => ({ chats: new Map(), tasks: new Map(), items: new Map() }))
  )
  const result = new Map<string, TaskProposalRetirement>()
  for (const [proposalId, receipt] of stored) {
    if (receipt === undefined) {
      result.set(proposalId, proposalRetirementViewNO_RETIREMENT)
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

const namesOf = Effect.fn("TaskProposal.retirementNames")(function* (
  sql: SqlClient.SqlClient,
  sources: ReadonlyArray<StoredSource>
) {
  const ids = (pick: (source: StoredSource) => string | undefined) => [
    ...new Set(sources.flatMap((source) => pick(source) ?? []))
  ]
  const sessionIds = ids((source) =>
    source.kind === TASK_PROPOSAL_RETIREMENT_SOURCE.chat ||
    source.kind === TASK_PROPOSAL_RETIREMENT_SOURCE.chat_action
      ? source.session_id
      : undefined
  )
  const taskIds = ids((source) =>
    source.kind === TASK_PROPOSAL_RETIREMENT_SOURCE.task ? source.item_id : undefined
  )
  const itemIds = ids((source) =>
    source.kind === TASK_PROPOSAL_RETIREMENT_SOURCE.connection_item ? source.item_id : undefined
  )
  const sessions =
    sessionIds.length === 0
      ? []
      : yield* sql<{
          readonly session_id: string
          readonly name: string | null
        }>`SELECT session_id, name FROM sessions WHERE session_id IN ${sql.in(sessionIds)}`
  const tasks =
    taskIds.length === 0
      ? []
      : yield* sql<{
          readonly item_id: string
          readonly text: string
        }>`SELECT item_id, text FROM space_tasks WHERE item_id IN ${sql.in(taskIds)}`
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
    chats: new Map(sessions.map((row) => [row.session_id, row.name?.trim() || null])),
    tasks: new Map(tasks.map((row) => [row.item_id, row.text])),
    items: new Map(
      items.map((row) => [
        row.item_id,
        {
          title: row.title,
          url: row.source === SIGNAL_SOURCE.github ? (githubItemUrl(row.thread_key) ?? null) : null
        }
      ])
    )
  }
})

const evidenceOf = (source: StoredSource, names: Names) => {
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

const SignalSnapshotSchema = Schema.Struct({
  source: Schema.NonEmptyString,
  title: Schema.String,
  from: Schema.NullOr(Schema.String)
})

const NO_RETIREMENT: TaskProposalRetirement = { reason: "", evidence: [] }

const signalOf = (snapshot: typeof SignalSnapshotSchema.Type | undefined) =>
  snapshot === undefined
    ? { kind: "unsignalled" as const }
    : {
        kind: "signal" as const,
        source: snapshot.source,
        title: snapshot.title,
        from:
          snapshot.from === null
            ? { kind: "unnamed" as const }
            : { kind: "named" as const, name: snapshot.from }
      }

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
      : {
          status: "retired",
          settled_at: row.settled_at,
          retirement: retirement ?? NO_RETIREMENT
        }
}

const proposalStateOf = (row: ProposalRow, retirement: TaskProposalRetirement | undefined) =>
  STATE_OF[row.status](row, retirement)

const placementOf = (row: ProposalRow) => {
  if (row.space_id !== null) return { kind: "space", space_id: row.space_id }
  if (row.chat_session_id !== null) return { kind: "chat", session_id: row.chat_session_id }
  return undefined
}

const proposalFieldsOf = (
  row: ProposalRow,
  parts: Pick<TaskProposalFields, "capture" | "signal"> & {
    readonly sources: ReadonlyArray<TaskSourceRecord>
  }
) => {
  const placement = placementOf(row)
  if (placement === undefined) return undefined
  return {
    proposal_id: row.proposal_id,
    placement,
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
  const work = makeWorkCaptureSql({
    writer,
    sessionEvents,
    ...makeWorkEvents(sql, sessionEvents)
  })

  const corrupt = (cause: unknown) => failure("storage", "Stored Task proposal is corrupt", cause)

  const project = Effect.fn("TaskProposal.project")(function* (
    row: ProposalRow,
    known?: ReadonlyMap<string, TaskProposalRetirement>
  ) {
    const capture = yield* decodeJson(SpaceTaskCaptureInputSchema, row.capture_json).pipe(
      Effect.mapError(corrupt)
    )
    const sources = yield* decodeJson(Schema.Array(TaskSourceRecordSchema), row.sources_json).pipe(
      Effect.mapError(corrupt)
    )
    const signal =
      row.signal_json === null
        ? undefined
        : yield* decodeJson(SignalSnapshotSchema, row.signal_json).pipe(Effect.mapError(corrupt))
    const retirement =
      row.retirement_json === null
        ? undefined
        : (known ?? (yield* projectRetirements(sql, [row]))).get(row.proposal_id)
    const fields = proposalFieldsOf(row, { capture, sources, signal: signalOf(signal) })
    const state = proposalStateOf(row, retirement)
    if (fields === undefined || state === undefined) return yield* corrupt(row.proposal_id)
    return yield* Schema.decodeUnknownEffect(TaskProposalSchema)({ ...fields, ...state }).pipe(
      Effect.mapError(corrupt)
    )
  })

  const read = Effect.fn("TaskProposal.read")(function* (proposalId: string) {
    const rows = yield* sql<ProposalRow>`SELECT * FROM task_proposals
      WHERE proposal_id = ${proposalId}`.pipe(
      Effect.mapError((cause) => failure("storage", "Could not read Task proposal", cause))
    )
    const row = rows[0]
    if (row === undefined) return yield* failure("not_found", "Task proposal not found")
    return row
  })

  const listed = (scope: TaskProposalScope) => {
    switch (scope.place) {
      case TASK_PROPOSAL_PLACEMENT.space:
        return sql<ProposalRow>`SELECT * FROM task_proposals
          WHERE place = 'space' AND space_id = ${scope.spaceId}
          ORDER BY updated_at DESC, proposal_id`
      case TASK_PROPOSAL_PLACEMENT.chat:
        return sql<ProposalRow>`SELECT * FROM task_proposals
          WHERE place = 'chat' AND chat_session_id = ${scope.sessionId}
          ORDER BY updated_at DESC, proposal_id`
    }
  }

  const list: TaskProposalStore["Service"]["list"] = Effect.fn("TaskProposal.list")(
    function* (scope) {
      const rows = yield* listed(scope)
      const retirements = yield* projectRetirements(sql, rows)
      return { proposals: yield* Effect.forEach(rows, (row) => project(row, retirements)) }
    },
    Effect.mapError((cause) =>
      cause instanceof TaskProposalStoreError
        ? cause
        : failure("storage", "Could not list Task proposals", cause)
    )
  )

  const get: TaskProposalStore["Service"]["get"] = Effect.fn("TaskProposal.get")(
    function* (proposalId) {
      const rows = yield* sql<ProposalRow>`SELECT * FROM task_proposals
        WHERE proposal_id = ${proposalId}`
      return rows[0] === undefined ? undefined : yield* project(rows[0])
    },
    Effect.mapError((cause) =>
      cause instanceof TaskProposalStoreError
        ? cause
        : failure("storage", "Could not read Task proposal", cause)
    )
  )

  const propose: TaskProposalStore["Service"]["propose"] = Effect.fn("TaskProposal.propose")(
    function* (request: ProposeSpaceTaskInput) {
      const input = yield* decodeKeyedTaskDraftEffect(request.input).pipe(
        Effect.mapError((cause) => failure("invalid", "Invalid proposed Task", cause))
      )
      const taskCapture = yield* Schema.decodeUnknownEffect(SpaceTaskCaptureInputSchema)(
        request.capture,
        { onExcessProperty: "error" }
      ).pipe(Effect.mapError((cause) => failure("invalid", "Invalid proposed Task capture", cause)))
      if (taskCapture.basis !== SPACE_TASK_CAPTURE_BASIS.inferred) {
        return yield* failure("invalid", "Task proposals require inferred capture")
      }
      const decodedSources = yield* Schema.decodeUnknownEffect(
        Schema.Array(TaskSourceRecordSchema)
      )(request.sources, { onExcessProperty: "error" }).pipe(
        Effect.mapError((cause) => failure("invalid", "Invalid proposed Task evidence", cause))
      )
      if (decodedSources.length === 0) {
        return yield* failure("invalid", "Task proposals require source evidence")
      }
      const sources = yield* canonicalizeSources(decodedSources)
      const identities = normalized(sources, sourceIdentity)
      const spaceId = request.spaceId ?? (yield* mainSpaceId(sql))
      const dedupeKey = proposalHash([spaceId, input.key, identities])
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
          const existingRows = yield* sql<
            ProposalRow & { readonly retired_evidence_key: string | null }
          >`SELECT *,
            json_extract(retirement_json, '$.evidence_revision_key') AS retired_evidence_key FROM task_proposals
          WHERE proposal_id = ${proposalId}
            OR (place = 'space' AND space_id = ${spaceId}
              AND stable_key = ${input.key} AND status IN ${refusedProposalStatusList})
          ORDER BY status IN ${refusedProposalStatusList} DESC, settled_at DESC LIMIT 1`
          const existing = existingRows[0]
          if (
            existing !== undefined &&
            storedOfferStands(existing, { evidenceKey: evidenceRevisionKey, candidateHash })
          )
            return yield* project(existing)
          yield* (
            request.spaceId === undefined
              ? assertMainProposalAdmission(sql, {
                  spaceId,
                  runId: request.runId,
                  snapshot: request.inferenceSnapshot,
                  sources,
                  proposalId
                })
              : assertInferenceAdmission(sql, {
                  spaceId: request.spaceId,
                  runId: request.runId,
                  snapshot: request.inferenceSnapshot,
                  sources,
                  proposalId
                })
          ).pipe(Effect.mapError((error) => failure(error.reason, error.message, error)))
          const runRows = yield* sql<{
            readonly session_id: string
            readonly turn_id: string | null
            readonly context_json: string
          }>`SELECT session_id,
          json_extract(metadata_json, '$.turn_id') AS turn_id,
          json_extract(metadata_json, '$.run_context') AS context_json
          FROM chat_runs WHERE run_id = ${request.runId}`
          const run = runRows[0]
          if (run === undefined || run.session_id !== request.sessionId || run.turn_id === null) {
            return yield* failure("invalid", "Task proposal source identity is not the active Run")
          }
          const context = yield* decodeJson(RunContextSchema, run.context_json).pipe(
            Effect.mapError((cause) =>
              failure("storage", "Task proposal Run context is corrupt", cause)
            )
          )
          const capturePolicy = {
            origin: context.origin.kind,
            task_item_id: context.task?.item_id ?? null,
            task_generation: context.task?.generation ?? null
          }
          const revision = existing === undefined ? 0 : existing.revision + 1
          const createdAt = existing?.created_at ?? now
          const signals = yield* sql<{ readonly signal: string }>`SELECT json_object(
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
          ${JSON.stringify(sources)}, ${signals[0]?.signal ?? null}, ${evidenceRevisionKey},
          ${candidateHash}, ${request.runId}, ${request.sessionId}, ${run.turn_id},
          ${request.toolCallId}, ${JSON.stringify(capturePolicy)}, ${revision},
          (SELECT COALESCE(MAX(seq), 0) + 1 FROM task_proposals), 'offered', NULL, NULL, NULL,
          NULL, ${createdAt}, ${now}, NULL
        ) ON CONFLICT(proposal_id) DO UPDATE SET
          stable_key = excluded.stable_key,
          text = excluded.text,
          body = excluded.body,
          owner = excluded.owner,
          capture_json = excluded.capture_json,
          sources_json = excluded.sources_json,
          signal_json = excluded.signal_json,
          evidence_revision_key = excluded.evidence_revision_key,
          candidate_hash = excluded.candidate_hash,
          source_run_id = excluded.source_run_id,
          source_session_id = excluded.source_session_id,
          source_turn_id = excluded.source_turn_id,
          source_tool_call_id = excluded.source_tool_call_id,
          capture_policy_json = excluded.capture_policy_json,
          revision = excluded.revision,
          status = 'offered',
          item_id = NULL,
          settlement_client_id = NULL,
          settlement_decision = NULL,
          settlement_task_json = NULL,
          updated_at = excluded.updated_at,
          settled_at = NULL, retirement_json = NULL, ${restartOfferWait}`
          const row = yield* read(proposalId)
          const proposal = yield* project(row)
          yield* recordVersions
          return proposal
        })
      )
    },
    Effect.mapError((cause) =>
      cause instanceof TaskProposalStoreError
        ? cause
        : failure("storage", "Could not record Task proposal", cause)
    )
  )

  const { startOnSpace, authoredWithoutSpace, startWithoutSpace } = makeTaskProposalStart({
    sql,
    work
  })
  const memoryScope: TaskProposalStore["Service"]["memoryScope"] = Effect.fn(
    "TaskProposal.memoryScope"
  )(
    function* (proposalId) {
      const row = yield* read(proposalId)
      if (row.space_id === null || (yield* authoredWithoutSpace(row))) return undefined
      return row.space_id
    },
    Effect.mapError((cause) =>
      cause instanceof TaskProposalStoreError
        ? cause
        : failure("storage", "Could not read Task proposal", cause)
    )
  )

  const resolve: TaskProposalStore["Service"]["resolve"] = Effect.fn("TaskProposal.resolve")(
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
            return yield* new TaskProposalConflictError({
              kind: "settled",
              message: "This proposal was retired after its evidence was reviewed"
            })
          if (row.status === TASK_PROPOSAL_STATUS.expired)
            return yield* new TaskProposalConflictError({
              kind: "settled",
              message: "This offer expired unanswered"
            })
          if (decided(row.status)) {
            if (
              row.settlement_client_id !== input.client_id ||
              row.settlement_decision !== input.decision
            ) {
              return yield* new TaskProposalConflictError({
                kind: "settled",
                message: "This Task proposal was already resolved differently"
              })
            }
            const proposal = yield* project(row)
            if (row.settlement_task_json === null) return { proposal, task: UNSTARTED }
            const receipt = yield* decodeJson(
              Schema.Record(Schema.String, Schema.Json),
              row.settlement_task_json
            )
              .pipe(
                Effect.flatMap((saved) =>
                  Schema.decodeUnknownEffect(TaskRecordSchema)({
                    history_revision: null,
                    ...saved
                  })
                )
              )
              .pipe(
                Effect.mapError((cause) =>
                  failure("storage", "Accepted Task proposal receipt is corrupt", cause)
                )
              )
            return { proposal, task: { kind: "started" as const, task: publicTask(receipt) } }
          }
          if (row.status === TASK_PROPOSAL_STATUS.held)
            return yield* new TaskProposalConflictError({
              kind: "not_offered",
              message: "This suggestion is not open yet"
            })
          if (row.revision !== input.expected_revision) {
            return yield* new TaskProposalConflictError({
              kind: "proposal_changed",
              message: "This Task proposal changed; review it again"
            })
          }
          if (input.decision === TASK_PROPOSAL_DECISION.later) {
            yield* putOfferOff(sql, proposalId, at)
            const proposal = yield* read(proposalId).pipe(Effect.flatMap(project))
            return { proposal, task: UNSTARTED }
          }
          if (input.decision === TASK_PROPOSAL_DECISION.reject) {
            yield* sql`UPDATE task_proposals SET
            status = 'rejected', settlement_client_id = ${input.client_id},
            settlement_decision = 'reject', updated_at = ${now}, settled_at = ${now}
            WHERE proposal_id = ${proposalId} AND status = 'offered'`
            const proposal = yield* read(proposalId).pipe(Effect.flatMap(project))
            return { proposal, task: UNSTARTED }
          }
          if (row.space_id === null)
            return yield* failure("invalid", "A chat's suggestions cannot be started yet")
          const picked =
            input.space.kind === TASK_PROPOSAL_START_SPACE.chosen ? input.space.space_id : undefined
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
          yield* sql`UPDATE task_proposals SET
          status = 'accepted', item_id = ${task.item_id},
          settlement_client_id = ${input.client_id}, settlement_decision = 'accept',
          settlement_task_json = ${JSON.stringify(task)},
          updated_at = ${now}, settled_at = ${now}
          WHERE proposal_id = ${proposalId} AND status = 'offered'`
          const proposal = yield* read(proposalId).pipe(Effect.flatMap(project))
          return { proposal, task: { kind: "started" as const, task: publicTask(task) } }
        })
      )
    },
    Effect.mapError((cause) =>
      cause instanceof TaskProposalStoreError || cause instanceof TaskProposalConflictError
        ? cause
        : failure("storage", "Could not resolve Task proposal", cause)
    )
  )

  const expireOffers: TaskProposalStore["Service"]["expireOffers"] = Effect.fn(
    "TaskProposal.expireOffers"
  )(
    function* () {
      const now = yield* DateTime.now
      return yield* writer.transact(
        Effect.gen(function* () {
          const expired = yield* expireOverdueOffers(sql, now)
          return expired.length
        })
      )
    },
    Effect.mapError((cause) => failure("storage", "Could not expire Task proposals", cause))
  )
  return {
    list,
    get,
    propose,
    expireOffers,
    resolve,
    memoryScope,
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
