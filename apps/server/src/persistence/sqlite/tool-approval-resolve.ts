import { sameJson } from "@arden-hq/std/json"
import { TOOL_APPROVAL_ALTERNATIVE } from "@arden-hq/protocol/chat"
import type { ToolApprovalPrompt, ToolResult } from "@arden-hq/loop"
import { isTerminalRunStatus, type RuleSavedIn, RUN_STATUS } from "@arden-hq/protocol/runs"
import { DateTime, Effect, Option, Result, Schema } from "effect"
import type { SqlClient } from "effect/unstable/sql"
import type { SqlError } from "effect/unstable/sql/SqlError"

import { ardenStateRoot, resolveLocalDirectory } from "../../storage/local-paths.js"
import { type JsonObject, JsonObjectSchema } from "../json.js"
import { COMMAND_TOOL } from "../permissions/command-policy.js"
import type { RuleList } from "../permissions/rules.js"
import { spaceFolderGrantOf } from "../permissions/space-folder-approval.js"
import type { SessionLifecycleEventError } from "../sessions/events.js"
import type { ApprovalPresentationDraft } from "../tools/approval-draft.js"
import {
  DeferredToolCalls,
  type DeferredDecision,
  type DeferredDecisionInput,
  type DeferredToolCall
} from "../tools/deferred.js"
import {
  confirmedToolOutcomeResult,
  rejectedToolResult,
  type ResolveToolApprovalInput,
  type ResolveToolApprovalResult,
  type ToolExecutionIdentity,
  ToolExecutionStore,
  ToolExecutionStoreError
} from "../tools/store.js"
import { BROWSER_PERMISSION_TOOL } from "../tools/tool-roles.js"
import type { UnitOfWork } from "../unit-of-work.js"
import { loadPendingDecisionRoutes } from "./decision-route-journal.js"
import type { PersistenceDeps } from "./deps.js"
import { decodeJson, encodeJson } from "./json.js"
import { saveRuleInTransaction } from "./permission-rules.js"
import { approvalPermissionContext } from "./permissions.js"
import { recordCommandResult } from "./relay.js"
import { detachedWorkflowCalls, requireLiveWorkflowOwner } from "./run-cause.js"
import { assertRunTaskBinding, readRunAuthority, RUN_AUTHORITY_STATE } from "./run-context.js"
import { announceRunAskChange, journalAskChange } from "./run-question-read.js"
import { makeSpaceJobSql } from "./space-jobs.js"
import { TASK_WAKER } from "./space-row.js"
import { followUpRecordableStatusList, TOOL_STATUS } from "./status-sets.js"
import { CALL_PLAN, needsReview, readCallPlan, unblockTaskWaitingOnYou } from "./task-next-move.js"
import {
  appendEscalatedApprovalDraft,
  approvalInput,
  approvalPayload,
  approvedEdits,
  cardStanding,
  pendingDecisionDraft,
  saveCardRule
} from "./tool-approvals.js"
import {
  APPROVAL_STATUS,
  type ApprovalRow,
  type ChatRunRow,
  decodePendingConnection,
  decodeResult,
  loadApprovalRow,
  mapToolError,
  PersistedToolResultSchema,
  preserveToolError,
  storedResultJson,
  TOOL_APPROVAL_KIND,
  type ToolCallRow,
  toolError,
  type UpdatedToolRow
} from "./tool-rows.js"

type ApprovalIdentity = Pick<ToolExecutionIdentity, "runId" | "toolCallId">
type ApprovalFolderResolutions = ReadonlyMap<string, Result.Result<string, unknown>>

interface DeferredRow {
  readonly run_id: string
  readonly session_id: string
  readonly tool_call_id: string
  readonly tool_name: string
  readonly arguments_json: string
  readonly changes_state: number
  readonly payload_json: string
  readonly resolution_json: string | null
  readonly status: string
}

const optJsonObj = Schema.decodeUnknownOption(Schema.fromJsonString(JsonObjectSchema))
const optObj = Schema.decodeUnknownOption(JsonObjectSchema)

const ResolveToolApprovalInputSchema = Schema.Struct({
  runId: Schema.NonEmptyString,
  toolCallId: Schema.NonEmptyString,
  approved: Schema.optionalKey(Schema.Boolean),
  feedback: Schema.optionalKey(Schema.String),
  grantStanding: Schema.optionalKey(Schema.Boolean),
  grantList: Schema.optionalKey(Schema.Literals(["space", "global"])),
  attachFolderToSpace: Schema.optionalKey(Schema.Boolean),
  askedAt: Schema.optionalKey(Schema.NonEmptyString),
  commandId: Schema.optionalKey(Schema.NonEmptyString)
})

const rErr = (
  reason: ToolExecutionStoreError["reason"],
  msg: string,
  id: ApprovalIdentity,
  cause?: unknown
) => toolError("resolve", reason, msg, id, cause)

const ASKED_AGAIN = "This card was asked again; answer it as it is now"

const checkSharedDecisionFlags = (
  input: {
    readonly approved: boolean | undefined
    readonly grantStanding: boolean | undefined
    readonly attachFolderToSpace: boolean | undefined
    readonly hasEdits: boolean
    readonly hasAlternative: boolean
  },
  id: ApprovalIdentity
): Effect.Effect<void, ToolExecutionStoreError> => {
  if (input.hasEdits && input.approved !== true)
    return Effect.fail(rErr("invalid", "Edits on the card require approval", id))
  if (
    input.hasAlternative &&
    (input.approved !== true || input.grantStanding === true || input.attachFolderToSpace === true)
  )
    return Effect.fail(
      rErr(
        "invalid",
        "Save as draft is its own answer: it approves the draft and grants nothing",
        id
      )
    )
  return Effect.void
}

const decodeResolution = (raw: string | null, id: ApprovalIdentity) =>
  raw === null
    ? Effect.succeed(null)
    : decodeJson(JsonObjectSchema, raw).pipe(
        Effect.mapError((c) => rErr("corrupt", "Stored tool approval resolution is corrupt", id, c))
      )

const encodeResolution = (payload: JsonObject, id: ApprovalIdentity) =>
  encodeJson(JsonObjectSchema, payload).pipe(
    Effect.mapError((c) => rErr("corrupt", "Tool approval resolution is invalid", id, c))
  )

const markSessionActivity = (
  sql: SqlClient.SqlClient,
  sessionEvents: PersistenceDeps["sessionEvents"],
  sessionId: string,
  at: string
) =>
  sql`UPDATE sessions SET last_activity = ${at} WHERE session_id = ${sessionId}`.pipe(
    Effect.andThen(sessionEvents.appendInTransaction("session_activity", sessionId))
  )

const keepCommandResult = (
  sql: SqlClient.SqlClient,
  decision: ApprovalIdentity & { readonly commandId?: string }
) =>
  decision.commandId === undefined
    ? Effect.void
    : recordCommandResult(sql, {
        cid: decision.commandId,
        kind: "decide",
        state: "done",
        result: { status: "ok" }
      }).pipe(
        Effect.flatMap((kept) =>
          kept.length === 1
            ? Effect.void
            : Effect.fail(
                rErr(
                  "conflict",
                  "The phone already gave up on this answer; the card still waits",
                  decision
                )
              )
        )
      )

const deferredCall = (row: DeferredRow) => {
  const args = Option.getOrUndefined(optJsonObj(row.arguments_json))
  const payload = Option.getOrUndefined(optJsonObj(row.payload_json))
  if (args === undefined || payload === undefined) return undefined
  const data = Option.getOrUndefined(optObj(payload["approval_data"]))
  const savedIn = payload["saved_in"]
  const standing = cardStanding({ granted: savedIn !== undefined, data, savedIn })
  const res =
    row.resolution_json === null
      ? undefined
      : Option.getOrUndefined(optJsonObj(row.resolution_json))
  if (row.resolution_json !== null && res === undefined) return undefined
  const rawEdited = res?.["edited_arguments"]
  const edited = rawEdited === undefined ? undefined : Option.getOrUndefined(optObj(rawEdited))
  if (rawEdited !== undefined && edited === undefined) return undefined
  const alt = res?.["alternative"]
  if (alt !== undefined && alt !== TOOL_APPROVAL_ALTERNATIVE.draft) return undefined
  return {
    runId: row.run_id,
    sessionId: row.session_id,
    toolCallId: row.tool_call_id,
    toolName: row.tool_name,
    arguments: args,
    changesState: row.changes_state === 1,
    data: standing.data,
    ...(standing.grantStanding === undefined ? {} : { grantStanding: standing.grantStanding }),
    ...(edited === undefined ? {} : { edited: { requested: args, arguments: edited } }),
    ...(alt === TOOL_APPROVAL_ALTERNATIVE.draft
      ? { alternative: TOOL_APPROVAL_ALTERNATIVE.draft }
      : {})
  }
}

const keepDeferredCardRule = Effect.fn("PendingApprovals.keepCardRule")(function* (
  sql: SqlClient.SqlClient,
  row: DeferredRow,
  grantList: DeferredDecisionInput["grantList"]
) {
  const id = { runId: row.run_id, toolCallId: row.tool_call_id }
  const payload = Option.getOrUndefined(optJsonObj(row.payload_json))
  if (payload === undefined) return yield* rErr("corrupt", "The deferred card is unreadable", id)
  const saved = yield* saveCardRule(sql, { approval: row, payload, decision: { ...id, grantList } })
  if (saved === null) return row
  const stored = yield* encodeJson(JsonObjectSchema, { ...payload, saved_in: saved }).pipe(
    Effect.mapError((c) => rErr("corrupt", "Deferred card payload is invalid", id, c))
  )
  yield* sql`UPDATE pending_approvals SET payload_json = ${stored}
    WHERE run_id = ${row.run_id} AND tool_call_id = ${row.tool_call_id} AND delivery_mode = 'deferred'`
  return { ...row, payload_json: stored }
})

export const makeDeferredDecisionInTransaction = ({
  sql,
  sessionEvents
}: {
  readonly sql: SqlClient.SqlClient
  readonly sessionEvents: PersistenceDeps["sessionEvents"]
}): ((
  input: DeferredDecisionInput
) => Effect.Effect<
  | { kind: "not_deferred"; call?: never }
  | { kind: "settled"; call?: never }
  | { kind: "approved"; call: DeferredToolCall },
  SqlError | ToolExecutionStoreError | SessionLifecycleEventError,
  UnitOfWork
>) =>
  Effect.fn("PendingApprovals.decideDeferred")(function* (input: DeferredDecisionInput) {
    const id = { runId: input.runId, toolCallId: input.toolCallId }
    const fail = (r: ToolExecutionStoreError["reason"], m: string, c?: unknown) => rErr(r, m, id, c)
    const at = DateTime.formatIso(yield* DateTime.now)
    const [row] = yield* sql<DeferredRow & { readonly requested_at: string }>`
      SELECT run_id, session_id, tool_call_id, tool_name, arguments_json, changes_state,
             payload_json, resolution_json, status, requested_at
      FROM pending_approvals
      WHERE run_id = ${input.runId} AND tool_call_id = ${input.toolCallId}
        AND delivery_mode = 'deferred'`
    if (row === undefined) return { kind: "not_deferred" } satisfies DeferredDecision
    if (input.askedAt !== undefined && input.askedAt !== row.requested_at)
      return yield* fail("conflict", ASKED_AGAIN)
    if (input.approved === undefined)
      return yield* fail(
        "conflict",
        "Choose approve or reject for this deferred card; it is still pending"
      )
    yield* checkSharedDecisionFlags(
      {
        approved: input.approved,
        grantStanding: input.grantStanding,
        attachFolderToSpace: input.attachFolderToSpace,
        hasEdits: input.edits !== undefined,
        hasAlternative: input.alternative !== undefined
      },
      id
    )
    if (
      (input.grantStanding === true &&
        (input.approved !== true || row.tool_name !== COMMAND_TOOL)) ||
      input.attachFolderToSpace === true
    )
      return yield* fail(
        "conflict",
        "This deferred card cannot grant standing or folder access; it is still pending"
      )
    if (input.result.trim().length > 0)
      return yield* fail(
        "conflict",
        "This deferred card cannot deliver feedback to its completed run; it is still pending"
      )
    const editedArguments = yield* approvedEdits(
      { arguments_json: row.arguments_json },
      { kind: TOOL_APPROVAL_KIND.approval, tool_name: row.tool_name },
      { runId: row.run_id, toolCallId: row.tool_call_id, edits: input.edits ?? null }
    )
    if (row.status !== APPROVAL_STATUS.pending) {
      const prev = yield* decodeResolution(row.resolution_json, id)
      const same =
        prev === null
          ? (row.status === APPROVAL_STATUS.rejected) === !input.approved &&
            input.edits === undefined &&
            input.alternative === undefined
          : prev.approved === input.approved &&
            (prev.grant_standing === true) === (input.grantStanding === true) &&
            (prev.grant_list ?? undefined) === input.grantList &&
            sameJson(prev.edited_arguments ?? null, editedArguments) &&
            (prev.alternative ?? null) === (input.alternative?.kind ?? null)
      if (!same)
        return yield* fail(
          "conflict",
          "This card already has a different answer. Open the chat to review it."
        )
      return { kind: "settled" } satisfies DeferredDecision
    }
    if (input.alternative !== undefined && !input.alternative.offeredBy(row.tool_name))
      return yield* fail("invalid", "This call cannot be saved as a draft")
    if (input.approved) {
      yield* assertRunTaskBinding(sql, row.run_id).pipe(
        Effect.mapError((c) =>
          fail("conflict", "This card's Run no longer has authority to execute the call", c)
        )
      )
    }
    const resolutionJson = yield* encodeResolution(
      {
        approved: input.approved,
        feedback: null,
        ...(input.grantStanding === true ? { grant_standing: true } : {}),
        ...(input.grantList === undefined ? {} : { grant_list: input.grantList }),
        ...(editedArguments === null ? {} : { edited_arguments: editedArguments }),
        ...(input.alternative === undefined ? {} : { alternative: input.alternative.kind })
      },
      id
    )
    yield* sql`UPDATE pending_approvals
      SET status = ${input.approved ? "approved" : "rejected"}, resolved_at = ${at},
          resolution_json = ${resolutionJson}
      WHERE run_id = ${row.run_id} AND tool_call_id = ${row.tool_call_id}
        AND delivery_mode = 'deferred' AND status = 'pending'`
    const [taskRow] = yield* sql<{ readonly item_id: string | null }>`
      SELECT json_extract(metadata_json, '$.run_context.task.item_id') AS item_id
      FROM chat_runs WHERE run_id = ${row.run_id} LIMIT 1`
    if (taskRow?.item_id != null) {
      const taskItemId = String(taskRow.item_id)
      const unblocked = yield* unblockTaskWaitingOnYou(
        { sql, sessionEvents },
        taskItemId,
        at,
        input.approved
          ? "Approval received; no longer waiting."
          : "Approval denied; no longer waiting."
      )
      if (unblocked && !input.approved)
        yield* makeSpaceJobSql(sql, sessionEvents)
          .queueTaskWake(taskItemId, at, {
            kind: TASK_WAKER.continuation
          })
          .pipe(
            Effect.mapError((cause) =>
              fail("storage", "Could not queue the Task continuation", cause)
            )
          )
    }
    yield* markSessionActivity(sql, sessionEvents, row.session_id, at)
    if (!input.approved) return { kind: "settled" } satisfies DeferredDecision
    const nextRow = { ...row, resolution_json: resolutionJson }
    const call = deferredCall(
      input.grantStanding === true
        ? yield* keepDeferredCardRule(sql, nextRow, input.grantList)
        : nextRow
    )
    if (call === undefined) return yield* fail("corrupt", "The deferred call is unreadable")
    return { kind: "approved", call } satisfies DeferredDecision
  })

export const makeDeferredToolCalls = ({
  writer,
  sessionEvents,
  chatEvents
}: Pick<
  PersistenceDeps,
  "writer" | "sessionEvents" | "chatEvents"
>): DeferredToolCalls["Service"] => {
  const sql = writer.sql
  const decideInTx = makeDeferredDecisionInTransaction({ sql, sessionEvents })
  const decide: DeferredToolCalls["Service"]["decide"] = (input) =>
    writer
      .transact(
        decideInTx(input).pipe(
          Effect.tap((d) =>
            d.kind === "not_deferred" ? Effect.void : keepCommandResult(sql, input)
          )
        )
      )
      .pipe(
        Effect.mapError(preserveToolError("resolve", input, "Could not decide the deferred card"))
      )

  return DeferredToolCalls.of({
    defer: Effect.fn("PendingApprovals.defer")(function* ({
      call,
      prompt
    }: {
      readonly call: DeferredToolCall
      readonly prompt: ToolApprovalPrompt<ApprovalPresentationDraft>
    }) {
      const id = { runId: call.runId, toolCallId: call.toolCallId }
      const permission =
        call.toolName === COMMAND_TOOL
          ? yield* approvalPermissionContext(sql, {
              runId: call.runId,
              toolName: call.toolName,
              source: undefined,
              data: prompt.data
            }).pipe(Effect.mapError((c) => toolError("pause", "storage", c.message, id, c)))
          : null
      const card = approvalInput(
        call,
        "tool_approval",
        "approval",
        prompt.preview ?? null,
        prompt.preview ?? null,
        prompt,
        permission ?? undefined
      )
      const payload = yield* encodeJson(JsonObjectSchema, approvalPayload(card)).pipe(
        Effect.mapError(mapToolError("pause", "corrupt", "Deferred card payload is invalid", id))
      )
      const args = yield* encodeJson(JsonObjectSchema, call.arguments).pipe(
        Effect.mapError(mapToolError("pause", "corrupt", "Deferred call arguments are invalid", id))
      )
      const at = DateTime.formatIso(yield* DateTime.now)
      const draft = yield* pendingDecisionDraft(card, "pause", at, "deferred")
      return yield* writer
        .transact(
          Effect.gen(function* () {
            if (needsReview(yield* readCallPlan(sql, id))) return CALL_PLAN.needsReview
            const inserted = yield* sql`INSERT INTO pending_approvals (run_id, session_id,
              tool_call_id, delivery_mode, tool_name, action, scope, preview, diff, kind,
              payload_json, arguments_json, changes_state, status, requested_at)
            VALUES (${call.runId}, ${call.sessionId}, ${call.toolCallId}, 'deferred',
              ${call.toolName}, ${card.action}, ${card.scope}, ${card.preview}, ${card.diff ?? null},
              'tool_approval', ${payload}, ${args}, ${call.changesState ? 1 : 0}, 'pending', ${at})
            ON CONFLICT (run_id, tool_call_id) DO NOTHING RETURNING tool_call_id`
            if (inserted.length === 0) return "published" as const
            const routes = yield* loadPendingDecisionRoutes(
              sql,
              "deferred",
              call.runId,
              call.toolCallId
            )
            yield* appendEscalatedApprovalDraft(
              sql,
              chatEvents,
              call.sessionId,
              draft,
              routes,
              true
            )
            yield* journalAskChange(sql, sessionEvents, {
              kind: "approval_opened",
              runId: call.runId,
              sessionId: call.sessionId,
              toolCallId: call.toolCallId,
              toolName: call.toolName
            })
            return "published" as const
          })
        )
        .pipe(
          Effect.mapError(mapToolError("pause", "storage", "Could not keep the deferred card", id))
        )
    }),
    decide,
    approvedUnrun: Effect.fn("PendingApprovals.approvedUnrun")(
      function* () {
        const rows = yield* sql<DeferredRow>`
          SELECT run_id, session_id, tool_call_id, tool_name, arguments_json, changes_state,
                 payload_json, resolution_json, status
          FROM pending_approvals WHERE delivery_mode = 'deferred' AND status = 'approved'
          ORDER BY resolved_at, run_id, tool_call_id`
        return rows.flatMap((row) => deferredCall(row) ?? [])
      },
      Effect.mapError(mapToolError("recover", "storage", "Could not list approved deferred calls"))
    ),
    recordRun: Effect.fn("PendingApprovals.recordRun")(function* (input: {
      readonly runId: string
      readonly toolCallId: string
      readonly result: ToolResult
    }) {
      const id = { runId: input.runId, toolCallId: input.toolCallId }
      const persisted = yield* decodeResult(input.result, "complete", id)
      const result = yield* encodeJson(PersistedToolResultSchema, persisted).pipe(
        Effect.mapError(mapToolError("complete", "corrupt", "The follow-up result is invalid", id))
      )
      yield* writer
        .transact(
          sql`UPDATE pending_approvals SET status = 'ran', result_json = ${result}
            WHERE run_id = ${input.runId} AND tool_call_id = ${input.toolCallId}
              AND delivery_mode = 'deferred' AND status IN ${followUpRecordableStatusList}
              AND result_json IS NULL`
        )
        .pipe(
          Effect.mapError(mapToolError("complete", "storage", "Could not record the follow-up", id))
        )
    })
  })
}

const decodeResolveInput = Effect.fn("PendingApprovals.decodeResolveInput")(function* (
  input: ResolveToolApprovalInput
) {
  const { edits, alternative, ...fields } = input
  const d = yield* Schema.decodeUnknownEffect(ResolveToolApprovalInputSchema)(fields, {
    onExcessProperty: "error"
  }).pipe(Effect.mapError((c) => rErr("invalid", "Invalid tool approval decision", input, c)))
  if (d.approved === undefined)
    return yield* rErr("invalid", "Tool approval decision is required", d)
  if (d.grantStanding === true && !d.approved)
    return yield* rErr("invalid", "A standing permission requires approval", d)
  if (d.grantList !== undefined && d.grantStanding !== true)
    return yield* rErr("invalid", "Where to save names a standing permission", d)
  if (d.attachFolderToSpace === true && !d.approved)
    return yield* rErr("invalid", "Attaching a Local folder requires approval", d)
  if (d.attachFolderToSpace === true && d.grantStanding === true)
    return yield* rErr("invalid", "One approval cannot create two persistent grants", d)
  yield* checkSharedDecisionFlags(
    {
      approved: d.approved,
      grantStanding: d.grantStanding,
      attachFolderToSpace: d.attachFolderToSpace,
      hasEdits: edits !== undefined,
      hasAlternative: alternative !== undefined
    },
    d
  )
  return {
    runId: d.runId,
    toolCallId: d.toolCallId,
    approved: d.approved,
    feedback: d.feedback?.trim() || null,
    grantStanding: d.grantStanding === true,
    grantList: d.grantList,
    attachFolderToSpace: d.attachFolderToSpace === true,
    edits: edits ?? null,
    alternative: alternative ?? null,
    askedAt: d.askedAt,
    ...(d.commandId === undefined ? {} : { commandId: d.commandId })
  }
})

interface ToolApprovalResolveInput {
  readonly decision: Effect.Success<ReturnType<typeof decodeResolveInput>>
  readonly timestamp: string
  readonly approvedFolders: ApprovalFolderResolutions
}

const attachFolderToSpaceInTransaction = Effect.fn("PendingApprovals.attachFolderToSpace")(
  function* (
    sql: SqlClient.SqlClient,
    approval: ApprovalRow,
    payload: JsonObject,
    approvedFolders: ApprovalFolderResolutions,
    id: ApprovalIdentity
  ) {
    const fail = (r: ToolExecutionStoreError["reason"], m: string, c?: unknown) => rErr(r, m, id, c)
    const grant =
      approval.kind === TOOL_APPROVAL_KIND.approval
        ? spaceFolderGrantOf(approval.tool_name, payload["approval_data"])
        : undefined
    if (grant === undefined)
      return yield* fail("blocked", "This approval cannot attach a Local folder to a Space")
    const res = approvedFolders.get(grant.local_folder)
    if (res === undefined)
      return yield* fail(
        "conflict",
        "The approved Local folder changed after approval was requested"
      )
    if (Result.isFailure(res))
      return yield* fail(
        "conflict",
        "The approved Local folder is no longer available",
        res.failure
      )
    if (res.success !== grant.local_folder)
      return yield* fail("conflict", "The approved Local folder now resolves somewhere else")
    const [row] = yield* sql<{ readonly space_id: string }>`
      SELECT space.space_id FROM sessions AS session
      JOIN spaces AS space ON space.space_id = session.space_id
      WHERE session.session_id = ${approval.session_id} AND session.archived_at IS NULL
        AND session.space_id = ${grant.space_id} AND space.archived_at IS NULL LIMIT 1`
    if (row === undefined)
      return yield* fail("conflict", "The Session's Space changed after approval was requested")
    const list: RuleList = { kind: "space", spaceId: row.space_id }
    yield* saveRuleInTransaction(sql, {
      subject: { kind: "path", path: grant.local_folder, access: "change" },
      list,
      decision: "allow",
      source: { kind: "card", runId: id.runId, toolCallId: id.toolCallId }
    }).pipe(
      Effect.asVoid,
      Effect.mapError((c) => fail("blocked", c.message, c))
    )
  }
)

export const makeToolApprovalResolveInTransaction = ({
  sql,
  sessionEvents
}: {
  readonly sql: SqlClient.SqlClient
  readonly sessionEvents: PersistenceDeps["sessionEvents"]
}): ((
  input: ToolApprovalResolveInput
) => Effect.Effect<
  { readonly runId: string; readonly ready: boolean },
  ToolExecutionStoreError | SqlError | SessionLifecycleEventError,
  UnitOfWork
>) =>
  Effect.fn("PendingApprovals.resolveInTransaction")(function* ({
    decision,
    timestamp,
    approvedFolders
  }: ToolApprovalResolveInput) {
    const fail = (r: ToolExecutionStoreError["reason"], m: string, c?: unknown) =>
      rErr(r, m, decision, c)
    const approval = yield* loadApprovalRow(sql, decision.runId, decision.toolCallId, "resolve")
    if (approval === null) return yield* fail("not_found", "Pending tool approval was not found")
    if (decision.askedAt !== undefined && decision.askedAt !== approval.requested_at)
      return yield* fail("conflict", ASKED_AGAIN)
    const [tool] = yield* sql<ToolCallRow>`
      SELECT session_id, tool_name, arguments_json, changes_state, status, result_json
      FROM tool_calls WHERE run_id = ${decision.runId} AND tool_call_id = ${decision.toolCallId}
      LIMIT 1`
    if (tool === undefined) return yield* fail("not_found", "Pending tool execution was not found")
    if (tool.session_id !== approval.session_id || tool.tool_name !== approval.tool_name)
      return yield* fail("corrupt", "Tool approval does not match its execution")
    const editedArguments = yield* approvedEdits(tool, approval, decision)
    if (approval.status !== APPROVAL_STATUS.pending) {
      const prev = yield* decodeResolution(approval.resolution_json, decision)
      if (
        prev?.approved !== decision.approved ||
        (prev.feedback ?? null) !== decision.feedback ||
        (prev.grant_standing === true) !== decision.grantStanding ||
        (prev.grant_list ?? undefined) !== decision.grantList ||
        (prev.attach_folder_to_space === true) !== decision.attachFolderToSpace ||
        !sameJson(prev.edited_arguments ?? null, editedArguments) ||
        (prev.alternative ?? null) !== (decision.alternative?.kind ?? null)
      )
        return yield* fail(
          "conflict",
          "This card already has a different answer. Open the chat to review it."
        )
      const [ready] = yield* sql<{ readonly count: number }>`
        SELECT COUNT(*) AS count FROM pending_approvals
        WHERE run_id = ${decision.runId} AND delivery_mode = 'pause' AND status = 'pending'`
      const [resumable] = yield* sql<{ readonly count: number }>`
        SELECT COUNT(*) AS count FROM chat_runs AS run
        JOIN tool_calls AS tool ON tool.run_id = run.run_id
        WHERE run.run_id = ${decision.runId} AND run.status = 'pending'
          AND tool.tool_call_id = ${decision.toolCallId} AND tool.status = 'ready'`
      return {
        runId: decision.runId,
        ready: ready?.count === 0 && resumable?.count === 1
      } satisfies ResolveToolApprovalResult
    }
    if (
      approval.kind !== TOOL_APPROVAL_KIND.approval &&
      approval.kind !== TOOL_APPROVAL_KIND.outcome
    )
      return yield* fail("corrupt", "Stored tool approval kind is invalid")
    if (approval.kind === TOOL_APPROVAL_KIND.approval) {
      yield* requireLiveWorkflowOwner(sql, decision, "resolve")
      if (decision.approved) {
        const run = yield* readRunAuthority(sql, decision.runId).pipe(
          Effect.mapError((c) => fail("storage", "Could not read the run's authority", c))
        )
        if (run !== undefined && run.authority !== RUN_AUTHORITY_STATE.active)
          return yield* fail(
            "conflict",
            "This card's Task no longer lets its run act; it can only be denied"
          )
      }
    }
    const [runRow] = yield* sql<ChatRunRow>`
      SELECT status FROM chat_runs
      WHERE run_id = ${decision.runId} AND session_id = ${approval.session_id} LIMIT 1`
    const runStatus = runRow?.status
    const terminalOutcome =
      approval.kind === TOOL_APPROVAL_KIND.outcome &&
      runStatus !== undefined &&
      isTerminalRunStatus(runStatus)
    const detached = yield* detachedWorkflowCalls(sql, decision.runId, [decision.toolCallId])
    if (runStatus !== RUN_STATUS.pending && !terminalOutcome && !detached.has(decision.toolCallId))
      return yield* fail("conflict", "Owning chat run is not waiting for a decision")
    const storedApproval = yield* decodeJson(JsonObjectSchema, approval.payload_json).pipe(
      Effect.mapError((c) => fail("corrupt", "Stored tool approval payload is corrupt", c))
    )
    if (
      decision.alternative !== null &&
      (approval.kind !== TOOL_APPROVAL_KIND.approval ||
        !decision.alternative.offeredBy(approval.tool_name))
    )
      return yield* fail("invalid", "This call cannot be saved as a draft")
    yield* decodePendingConnection(approval, "resolve")
    let saved: RuleSavedIn | null = null
    let standingSkipped = false
    if (decision.grantStanding) {
      if (approval.kind !== TOOL_APPROVAL_KIND.approval)
        return yield* fail("invalid", "Outcome verification cannot create a standing permission")
      if (approval.tool_name !== BROWSER_PERMISSION_TOOL) {
        saved = yield* saveCardRule(sql, { approval, payload: storedApproval, decision })
        standingSkipped = saved === null
      }
    }
    let resultJson: string | null = null
    let nextToolStatus: "ready" | "completed"
    if (approval.kind === TOOL_APPROVAL_KIND.approval && decision.approved) {
      if (tool.status !== TOOL_STATUS.paused || tool.result_json !== null)
        return yield* fail("conflict", "Tool execution is not awaiting approval")
      nextToolStatus = "ready"
    } else {
      const expectedStatus =
        approval.kind === TOOL_APPROVAL_KIND.approval ? TOOL_STATUS.paused : TOOL_STATUS.uncertain
      if (tool.status !== expectedStatus)
        return yield* fail("conflict", "Tool execution does not match its pending decision")
      const synthetic =
        approval.kind === TOOL_APPROVAL_KIND.approval
          ? rejectedToolResult(decision, decision.feedback)
          : confirmedToolOutcomeResult(decision, decision.approved, decision.feedback)
      const result = yield* decodeResult(synthetic, "resolve", decision)
      resultJson = yield* storedResultJson(result, undefined).pipe(
        Effect.mapError((c) => fail("corrupt", "Resolved tool result is invalid", c))
      )
      nextToolStatus = "completed"
    }
    if (decision.attachFolderToSpace)
      yield* attachFolderToSpaceInTransaction(
        sql,
        approval,
        storedApproval,
        approvedFolders,
        decision
      )
    const toolUpdated =
      nextToolStatus === TOOL_STATUS.ready
        ? yield* sql<UpdatedToolRow>`
            UPDATE tool_calls SET status = 'ready', result_json = NULL, ended_at = NULL
            WHERE run_id = ${decision.runId} AND tool_call_id = ${decision.toolCallId}
              AND status = 'paused' RETURNING status`
        : yield* sql<UpdatedToolRow>`
            UPDATE tool_calls SET status = 'completed', result_json = ${resultJson}, ended_at = ${timestamp}
            WHERE run_id = ${decision.runId} AND tool_call_id = ${decision.toolCallId}
              AND status = ${approval.kind === TOOL_APPROVAL_KIND.approval ? TOOL_STATUS.paused : TOOL_STATUS.uncertain}
            RETURNING status`
    if (toolUpdated.length !== 1)
      return yield* fail("conflict", "Tool execution changed before resolution")
    const resolutionJson = yield* encodeResolution(
      {
        approved: decision.approved,
        feedback: decision.feedback,
        ...(decision.grantStanding ? { grant_standing: true } : {}),
        ...(decision.grantList === undefined ? {} : { grant_list: decision.grantList }),
        ...(saved === null ? {} : { saved_in: saved }),
        ...(standingSkipped ? { standing_skipped: true } : {}),
        ...(decision.attachFolderToSpace ? { attach_folder_to_space: true } : {}),
        ...(editedArguments === null ? {} : { edited_arguments: editedArguments }),
        ...(decision.alternative === null ? {} : { alternative: decision.alternative.kind })
      },
      decision
    )
    const approvalUpdated = yield* sql<UpdatedToolRow>`
      UPDATE pending_approvals
      SET status = ${decision.approved ? "approved" : "rejected"}, resolved_at = ${timestamp},
          result_feedback = ${decision.feedback}, resolution_json = ${resolutionJson}
      WHERE run_id = ${decision.runId} AND tool_call_id = ${decision.toolCallId}
        AND delivery_mode = 'pause' AND status = 'pending' RETURNING status`
    if (approvalUpdated.length !== 1)
      return yield* fail("conflict", "Tool approval changed before resolution")
    yield* sql`UPDATE chat_runs SET updated_at = ${timestamp}
      WHERE run_id = ${decision.runId} AND status = 'pending'`
    const [siblings] = yield* sql<{ readonly count: number }>`
      SELECT COUNT(*) AS count FROM pending_approvals
      WHERE run_id = ${decision.runId} AND delivery_mode = 'pause' AND status = 'pending'`
    yield* markSessionActivity(sql, sessionEvents, approval.session_id, timestamp)
    yield* announceRunAskChange(sql, sessionEvents, decision.runId)
    return {
      runId: decision.runId,
      ready: (siblings?.count ?? 0) === 0
    } satisfies ResolveToolApprovalResult
  })

export const makeToolApprovalResolve = ({
  writer,
  sessionEvents,
  dataDir
}: Pick<PersistenceDeps, "writer" | "sessionEvents"> & {
  readonly dataDir: string | null
}): ToolExecutionStore["Service"]["resolve"] => {
  const resolveInTx = makeToolApprovalResolveInTransaction({ sql: writer.sql, sessionEvents })
  return Effect.fn("PendingApprovals.resolve")(function* (input: ResolveToolApprovalInput) {
    const decision = yield* decodeResolveInput(input)
    const timestamp = DateTime.formatIso(yield* DateTime.now)
    let approvedFolders: ApprovalFolderResolutions = new Map()
    if (decision.grantStanding || decision.attachFolderToSpace) {
      const approval = yield* loadApprovalRow(
        writer.sql,
        decision.runId,
        decision.toolCallId,
        "resolve"
      )
      if (approval !== null) {
        const payload = yield* decodeJson(JsonObjectSchema, approval.payload_json).pipe(
          Effect.option
        )
        const folder = Option.isSome(payload)
          ? spaceFolderGrantOf(approval.tool_name, payload.value["approval_data"])?.local_folder
          : undefined
        if (folder !== undefined) {
          const stateRoot =
            dataDir === null ? null : yield* Effect.promise(() => ardenStateRoot(dataDir))
          const res = yield* Effect.tryPromise({
            try: () => resolveLocalDirectory(folder, null, stateRoot),
            catch: (cause) => cause
          }).pipe(Effect.result)
          approvedFolders = new Map([[folder, res]])
        }
      }
    }
    return yield* writer
      .transact(
        resolveInTx({ decision, timestamp, approvedFolders }).pipe(
          Effect.tap(() => keepCommandResult(writer.sql, decision))
        )
      )
      .pipe(Effect.mapError(preserveToolError("resolve", decision)))
  })
}
