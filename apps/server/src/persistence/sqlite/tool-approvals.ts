import {
  APPROVAL_ASKED,
  APPROVAL_ASKER,
  GRANT_LIST,
  type StandingRuleList,
  TOOL_APPROVAL_ALTERNATIVE
} from "@arden-hq/protocol/chat"
import { ApprovalPresentationSchema } from "@arden-hq/protocol/effect/chat"
import { DateTime, Effect, Predicate, Schema } from "effect"
import { PERMISSION_RULE_SUBJECT } from "@arden-hq/protocol/permissions"
import { SqlClient } from "effect/unstable/sql"
import { type ChatProjectionEvent, SERVER_EVENT_TYPE } from "@arden-hq/protocol"

import type { EventDraft } from "../events/model.js"
import type { PersistenceDeps } from "./deps.js"
import type { SessionLifecycleEvents } from "../sessions/events.js"
import {
  APPROVAL_EDIT_OUTCOME,
  type ApprovalEditsInput,
  type ResolveToolApprovalInput,
  TOOL_STORE_FAILURE,
  type ToolApprovalPrompt,
  type ToolExecutionIdentity,
  type ToolExecutionStore,
  ToolExecutionStoreError
} from "../tools/store.js"
import {
  APPROVAL_STATUS,
  argumentsEquivalent,
  decodeIdentity,
  loadApprovalRow,
  mapToolError,
  preserveToolError,
  requireRow,
  TOOL_APPROVAL_KIND,
  type ToolApprovalKind,
  type ToolCallRow,
  toolError,
  type UpdatedToolRow,
  type ValidToolExecutionIdentity
} from "./tool-rows.js"
import { ChatEventStore } from "../events/store.js"
import { activeRunStatusList, TOOL_STATUS } from "./status-sets.js"
import { approvalCard, approvalDiff, approvalPreview, workOf } from "./run-authority.js"
import { buildApprovalActions } from "../tools/approval-actions.js"
import {
  connectionNeededEvent,
  ConnectionRequiredDataSchema,
  isConnectionRequiredData,
  pendingConnectionDecision
} from "../../connections/recovery.js"
import { decodeJson, encodeJson } from "./json.js"
import { descendantCalls, detachedWorkflowCalls } from "./run-cause.js"
import { grantFolderOf } from "../permissions/grant-folder.js"
import { journalAskChange } from "./run-question-read.js"
import { parseMcpSource } from "../../mcp/naming.js"
import { spaceFolderGrantOf } from "../permissions/space-folder-approval.js"
import { toldKey, UnitOfWork } from "../unit-of-work.js"
import {
  type ApprovalPermissionContext,
  cardRuleList,
  cardRuleSubjects,
  connectorUpdatedAt,
  grantCardRulesInTransaction,
  runRuleList,
  savedIn
} from "./permissions.js"
import {
  type ApprovalPresentationDraft,
  cleanApprovalDraft,
  draftPayload,
  wireApprovalPresentation
} from "../tools/approval-draft.js"
import { DELIVERY_OUTBOX, notifyDeliveryAfterCommit } from "../../runtime/delivery-scheduler.js"
import { type DecisionRouteRef, loadPendingDecisionRoutes } from "./decision-route-journal.js"
import { type JsonObject, JsonObjectSchema } from "../json.js"

export interface PendingToolApprovalInput {
  readonly runId: string
  readonly sessionId: string
  readonly toolCallId: string
  readonly toolName: string
  readonly kind: ToolApprovalKind
  readonly action: string
  readonly scope: string
  readonly preview: string | null
  readonly diff?: string | null
  readonly presentation?: ApprovalPresentationDraft
  readonly description: string | null
  readonly data?: JsonObject
  readonly permissionContext?: ApprovalPermissionContext
}

const ToolApprovalPromptSchema = Schema.Struct({
  reason: Schema.NonEmptyString,
  detail: Schema.optionalKey(Schema.String),
  preview: Schema.optionalKey(Schema.String),
  diff: Schema.optionalKey(Schema.String),
  data: Schema.optionalKey(JsonObjectSchema)
})

const isWirePresentation = Schema.is(ApprovalPresentationSchema)

export const decodePrompt = Effect.fn("SqliteToolExecutionStore.decodePrompt")(function* (
  prompt: ToolApprovalPrompt,
  identity: ToolExecutionIdentity
) {
  const presentation =
    prompt.presentation === undefined ? undefined : cleanApprovalDraft(prompt.presentation)
  if (
    prompt.presentation !== undefined &&
    (presentation === undefined || !isWirePresentation(wireApprovalPresentation(presentation)))
  )
    return yield* toolError("pause", "invalid", "Invalid tool approval presentation", identity)
  const { presentation: _authored, ...rest } = prompt
  const decoded = yield* Schema.decodeUnknownEffect(ToolApprovalPromptSchema)(rest, {
    onExcessProperty: "error"
  }).pipe(
    Effect.mapError(mapToolError("pause", "invalid", "Invalid tool approval prompt", identity))
  )
  return presentation === undefined ? decoded : { ...decoded, presentation }
})

const canAttachFolderToSpace = (input: PendingToolApprovalInput): boolean =>
  spaceFolderGrantOf(input.toolName, input.data) !== undefined

export const cardStanding = (input: {
  readonly granted: boolean
  readonly data: JsonObject | undefined
  readonly savedIn: JsonObject[string] | undefined
}): { readonly grantStanding?: true; readonly data?: JsonObject } => ({
  ...(input.granted ? { grantStanding: true } : {}),
  ...(input.data === undefined && input.savedIn === undefined
    ? {}
    : {
        data: { ...input.data, ...(input.savedIn === undefined ? {} : { saved_in: input.savedIn }) }
      })
})

export const approvalPayload = (input: PendingToolApprovalInput): JsonObject => {
  const ctx = input.permissionContext
  return {
    ...(input.description === null ? {} : { description: input.description }),
    ...(input.presentation === undefined ? {} : { presentation: draftPayload(input.presentation) }),
    ...(input.data === undefined ? {} : { approval_data: input.data }),
    ...(canAttachFolderToSpace(input) ? { can_attach_folder_to_space: true } : {}),
    ...(ctx === undefined
      ? {}
      : {
          grant_principal: ctx.principal,
          rule_places: ctx.places,
          ...(ctx.mcp === null
            ? {}
            : { tool_source: ctx.mcp.source, mcp_updated_at: ctx.mcp.serverUpdatedAt })
        })
  }
}

export const pendingDecisionDraft = Effect.fn("SqliteToolExecutionStore.pendingDecisionDraft")(
  function* (
    input: PendingToolApprovalInput,
    operation: "pause" | "uncertain" | "recover",
    askedAt: string,
    sourceKind: "run" | "deferred" = "run"
  ) {
    const decisionRoute = {
      source_kind: sourceKind,
      source_session_id: input.sessionId,
      basis: "source_v1" as const
    }
    if (isConnectionRequiredData(input.data)) {
      const data = yield* Schema.decodeUnknownEffect(ConnectionRequiredDataSchema)(input.data, {
        onExcessProperty: "error"
      }).pipe(
        Effect.mapError(
          mapToolError(operation, "corrupt", "Connection recovery data is invalid", input)
        )
      )
      return {
        event: connectionNeededEvent(
          pendingConnectionDecision(input, data, sourceKind),
          decisionRoute
        ),
        runId: input.runId
      }
    }
    const presentation =
      input.presentation === undefined ? undefined : wireApprovalPresentation(input.presentation)
    const rulePlaces = input.permissionContext?.places ?? []
    const attachFolder = canAttachFolderToSpace(input)
    return {
      event: {
        type: "approval_needed",
        tool_id: input.toolCallId,
        asked: { kind: APPROVAL_ASKED.recorded, at: askedAt },
        name: input.toolName,
        preview: approvalPreview(input.preview),
        diff: approvalDiff(input.diff ?? null),
        card: approvalCard(presentation),
        run_id: input.runId,
        session_id: input.sessionId,
        decision_route: decisionRoute,
        action: input.action,
        rule_places: rulePlaces,
        can_attach_folder_to_space: attachFolder,
        grant_folder: grantFolderOf(input.toolName, input.data),
        asker: { kind: APPROVAL_ASKER.chat },
        actions: buildApprovalActions({
          toolName: input.toolName,
          action: input.action,
          kind: input.kind,
          source: sourceKind,
          preview: input.preview,
          diff: input.diff ?? null,
          presentation,
          rulePlaces,
          canAttachFolderToSpace: attachFolder
        })
      } satisfies ChatProjectionEvent,
      runId: input.runId
    }
  }
)

export const approvedEdits = Effect.fn("SqliteToolExecutionStore.approvedEdits")(function* (
  tool: Pick<ToolCallRow, "arguments_json">,
  approval: { readonly kind: string; readonly tool_name: string },
  decision: {
    readonly runId: string
    readonly toolCallId: string
    readonly edits: ApprovalEditsInput | null
  }
) {
  if (decision.edits === null) return null
  if (approval.kind !== TOOL_APPROVAL_KIND.approval)
    return yield* toolError("resolve", "invalid", "Only a tool approval takes edits", decision)
  const requested = yield* decodeJson(JsonObjectSchema, tool.arguments_json).pipe(
    Effect.mapError(
      mapToolError("resolve", "corrupt", "Stored tool arguments are corrupt", decision)
    )
  )
  const outcome = decision.edits.apply({
    toolName: approval.tool_name,
    requested,
    patch: decision.edits.patch
  })
  switch (outcome._tag) {
    case APPROVAL_EDIT_OUTCOME.Edited:
      return outcome.arguments
    case APPROVAL_EDIT_OUTCOME.Unchanged:
      return null
    case APPROVAL_EDIT_OUTCOME.Refused:
      return yield* toolError("resolve", "invalid", outcome.reason, decision)
  }
})

type Decision = Pick<ResolveToolApprovalInput, "runId" | "toolCallId">

const HOLDER_CHANGED =
  "The permission holder or MCP connection changed after approval was requested"

export const saveCardRule = Effect.fn("SqliteToolExecutionStore.saveCardRule")(function* (
  sql: SqlClient.SqlClient,
  input: {
    readonly approval: {
      readonly run_id: string
      readonly tool_call_id: string
      readonly tool_name: string
    }
    readonly payload: JsonObject
    readonly decision: Decision & { readonly grantList: StandingRuleList | undefined }
  }
) {
  const { approval, payload, decision } = input
  if (payload.grant_principal === undefined) return null
  const onErr = (cause: {
    readonly reason: string
    readonly message: string
  }): ToolExecutionStoreError =>
    toolError(
      "resolve",
      cause.reason === TOOL_STORE_FAILURE.invalid
        ? TOOL_STORE_FAILURE.invalid
        : TOOL_STORE_FAILURE.storage,
      cause.message,
      decision,
      cause
    )
  const serverName = Predicate.isString(payload.tool_source)
    ? parseMcpSource(payload.tool_source)?.serverName
    : undefined
  const subjects = cardRuleSubjects({
    toolName: approval.tool_name,
    serverName,
    data: payload.approval_data
  })
  if (subjects === undefined)
    return yield* toolError(
      "resolve",
      "blocked",
      "This approval cannot create a standing permission",
      decision
    )
  if (
    decision.grantList === GRANT_LIST.global &&
    subjects.every((s) => s.kind === PERMISSION_RULE_SUBJECT.vaultKey)
  )
    return yield* toolError(
      "resolve",
      "blocked",
      "A key's Always allow holds in this Space only",
      decision
    )
  const now = yield* runRuleList(sql, approval.run_id).pipe(Effect.mapError(onErr))
  const list = cardRuleList({ asked: payload.grant_principal, now, picked: decision.grantList })
  if (list === undefined) return yield* toolError("resolve", "conflict", HOLDER_CHANGED, decision)
  if (serverName !== undefined) {
    const updatedAt = yield* connectorUpdatedAt(sql, serverName).pipe(Effect.mapError(onErr))
    if (updatedAt === undefined || updatedAt !== payload.mcp_updated_at)
      return yield* toolError("resolve", "conflict", HOLDER_CHANGED, decision)
  }
  const wrote = yield* grantCardRulesInTransaction(sql, {
    subjects,
    list,
    source: { kind: "card", runId: approval.run_id, toolCallId: approval.tool_call_id }
  }).pipe(Effect.mapError(onErr))
  return wrote ? yield* savedIn(sql, list).pipe(Effect.mapError(onErr)) : null
})

export const makeToolCoordinatorSuspend = ({
  writer
}: Pick<PersistenceDeps, "writer">): ToolExecutionStore["Service"]["suspend"] =>
  Effect.fn("SqliteToolExecutionStore.suspend")(function* (input, nestedToolCallId) {
    const id = yield* decodeIdentity(input, "pause")
    const sql = writer.sql
    const nested = id.changesState
      ? []
      : yield* sql`SELECT 1 AS present
          WHERE ${nestedToolCallId} IN ${descendantCalls(sql, id.runId, id.toolCallId)}`.pipe(
          Effect.mapError(preserveToolError("pause", id))
        )
    if (nested.length === 0)
      return yield* toolError(
        "pause",
        "invalid",
        "Only a coordinator can suspend on its nested call",
        id
      )
    yield* writer
      .transactInteractive(
        Effect.gen(function* () {
          const row = yield* requireRow(sql, id, "pause")
          if (row.status !== TOOL_STATUS.running && row.status !== TOOL_STATUS.ready)
            return yield* toolError("pause", "conflict", "The coordinator is no longer running", id)
          const pending = yield* sql<{ readonly present: number }>`
            SELECT 1 AS present FROM pending_approvals
            WHERE run_id = ${id.runId} AND tool_call_id = ${nestedToolCallId}
              AND delivery_mode = 'pause' AND status = 'pending' LIMIT 1`
          if (pending.length !== 1)
            return yield* toolError("pause", "conflict", "The nested decision is not pending", id)
          yield* sql`UPDATE tool_calls SET status = 'ready', ended_at = NULL
            WHERE run_id = ${id.runId} AND tool_call_id = ${id.toolCallId} AND status = 'running'`
        })
      )
      .pipe(Effect.mapError(preserveToolError("pause", id)))
  })

const resumeToolCoordinator = Effect.fn("SqliteToolExecutionStore.resumeCoordinator")(function* (
  sql: SqlClient.SqlClient,
  id: ValidToolExecutionIdentity
) {
  if (id.changesState)
    return yield* toolError(
      "begin",
      "corrupt",
      "A state-changing call has no approval decision",
      id
    )
  const [decisions] = yield* sql<{ readonly total: number; readonly pending: number }>`
    SELECT COUNT(*) AS total,
      COALESCE(SUM(CASE WHEN delivery_mode = 'pause' AND status = 'pending' THEN 1 ELSE 0 END), 0) AS pending
    FROM pending_approvals
    WHERE run_id = ${id.runId}
      AND tool_call_id IN ${descendantCalls(sql, id.runId, id.toolCallId)}`
  if (decisions?.total === 0 || decisions?.pending !== 0)
    return yield* toolError(
      "begin",
      "conflict",
      "The coordinator's nested decisions are unresolved",
      id
    )
  const updated = yield* sql<UpdatedToolRow>`UPDATE tool_calls SET status = 'running'
    WHERE run_id = ${id.runId} AND tool_call_id = ${id.toolCallId} AND status = 'ready' RETURNING status`
  if (updated.length !== 1)
    return yield* toolError("begin", "conflict", "The coordinator changed before resume", id)
})

const DEFAULT_TASK_APPROVAL_TIMEOUT_SECONDS = 180

const approvalExpiresAt = Effect.fn("SqliteToolExecutionStore.approvalExpiresAt")(function* (
  sql: SqlClient.SqlClient,
  input: Pick<PendingToolApprovalInput, "runId" | "kind">,
  requestedAt: string
) {
  if (input.kind !== TOOL_APPROVAL_KIND.approval) return null
  const [taskRun] = yield* sql<{ readonly present: number }>`
    SELECT 1 AS present FROM chat_runs
    WHERE run_id = ${input.runId}
      AND json_extract(metadata_json, '$.run_context.task.item_id') IS NOT NULL
    LIMIT 1`
  if (taskRun === undefined) return null
  const requested = yield* Schema.decodeUnknownEffect(Schema.DateTimeUtcFromString)(requestedAt)
  return DateTime.formatIso(
    DateTime.add(requested, {
      seconds: DEFAULT_TASK_APPROVAL_TIMEOUT_SECONDS
    })
  )
})

export const ensurePendingToolApprovalInTransaction = Effect.fn(
  "SqliteToolExecutionStore.ensurePendingToolApprovalInTransaction"
)(function* (
  sql: SqlClient.SqlClient,
  sessionEvents: Pick<
    SessionLifecycleEvents["Service"],
    "appendEventInTransaction" | "appendInTransaction"
  >,
  input: PendingToolApprovalInput,
  requestedAt: string,
  op: "pause" | "uncertain" | "recover"
) {
  const err = (r: ToolExecutionStoreError["reason"], m: string) => mapToolError(op, r, m, input)
  const announce = (at: string) =>
    pendingDecisionDraft(input, op, at).pipe(
      Effect.tap(() =>
        journalAskChange(sql, sessionEvents, {
          kind: "approval_opened",
          runId: input.runId,
          sessionId: input.sessionId,
          toolCallId: input.toolCallId,
          toolName: input.toolName
        }).pipe(Effect.mapError(err("storage", "Could not journal the waiting decision")))
      )
    )
  const payload = approvalPayload(input)
  const payloadJson = yield* encodeJson(JsonObjectSchema, payload).pipe(
    Effect.mapError(err("corrupt", "Tool approval payload is invalid"))
  )
  const existing = yield* loadApprovalRow(sql, input.runId, input.toolCallId, op)
  const expiresAt = yield* approvalExpiresAt(sql, input, requestedAt).pipe(
    Effect.mapError(err("storage", "Could not compute approval timeout"))
  )
  if (existing !== null) {
    if (
      existing.kind === TOOL_APPROVAL_KIND.approval &&
      existing.status === APPROVAL_STATUS.approved &&
      existing.session_id === input.sessionId &&
      existing.tool_name === input.toolName
    ) {
      const [asking] = yield* sql<{ readonly requested_at: string }>`
        UPDATE pending_approvals
        SET action = ${input.action}, scope = ${input.scope}, preview = ${input.preview},
            diff = ${input.diff ?? null}, status = 'pending',
            requested_at = CASE WHEN ${requestedAt} > requested_at THEN ${requestedAt}
              ELSE strftime('%Y-%m-%dT%H:%M:%fZ', requested_at, '+0.001 seconds') END,
            resolved_at = NULL, expires_at = ${expiresAt}, result_feedback = NULL,
            kind = ${input.kind}, payload_json = ${payloadJson}, resolution_json = NULL
        WHERE run_id = ${input.runId} AND tool_call_id = ${input.toolCallId}
          AND delivery_mode = 'pause' AND kind = 'tool_approval' AND status = 'approved'
        RETURNING requested_at`.pipe(
        Effect.mapError(err("storage", "Could not record the next tool decision"))
      )
      if (asking === undefined)
        return yield* toolError(op, "storage", "Could not record the next tool decision", input)
      if (expiresAt !== null) yield* notifyDeliveryAfterCommit(DELIVERY_OUTBOX.revokedRuns)
      return yield* announce(asking.requested_at)
    }
    const storedPayload = yield* decodeJson(JsonObjectSchema, existing.payload_json).pipe(
      Effect.mapError(err("corrupt", "Stored tool approval payload is corrupt"))
    )
    const sameFields =
      existing.run_id === input.runId &&
      existing.session_id === input.sessionId &&
      existing.tool_call_id === input.toolCallId &&
      existing.tool_name === input.toolName &&
      existing.action === input.action &&
      existing.scope === input.scope &&
      existing.preview === input.preview &&
      existing.diff === (input.diff ?? null) &&
      existing.status === APPROVAL_STATUS.pending &&
      existing.resolved_at === null &&
      existing.result_feedback === null &&
      existing.kind === input.kind &&
      existing.resolution_json === null &&
      argumentsEquivalent(storedPayload, payload)
    if (!sameFields)
      return yield* toolError(
        op,
        "conflict",
        "Tool approval already has different durable state",
        input
      )
    return null
  }
  yield* sql`
    INSERT INTO pending_approvals (
      run_id, session_id, tool_call_id, delivery_mode, tool_name, action, scope,
      preview, diff, status, requested_at, resolved_at, expires_at,
      result_feedback, kind, payload_json, resolution_json
    ) VALUES (
      ${input.runId}, ${input.sessionId}, ${input.toolCallId}, 'pause', ${input.toolName},
      ${input.action}, ${input.scope}, ${input.preview}, ${input.diff ?? null}, 'pending',
      ${requestedAt}, NULL, ${expiresAt}, NULL, ${input.kind}, ${payloadJson}, NULL
    )`.pipe(Effect.mapError(err("storage", "Could not record pending tool approval")))
  if (expiresAt !== null) yield* notifyDeliveryAfterCommit(DELIVERY_OUTBOX.revokedRuns)
  return yield* announce(requestedAt)
})

export const approvalInput = (
  identity: ValidToolExecutionIdentity,
  kind: ToolApprovalKind,
  action: string,
  preview: string | null,
  description: string | null,
  prompt?: Pick<ToolApprovalPrompt, "diff" | "presentation" | "data">,
  permissionContext?: ApprovalPermissionContext
): PendingToolApprovalInput => ({
  runId: identity.runId,
  sessionId: identity.sessionId,
  toolCallId: identity.toolCallId,
  toolName: identity.toolName,
  kind,
  action,
  scope: identity.changesState ? "state_change" : "read_only",
  preview,
  description,
  ...(prompt?.diff === undefined ? {} : { diff: prompt.diff }),
  ...(prompt?.presentation === undefined ? {} : { presentation: prompt.presentation }),
  ...(prompt?.data === undefined ? {} : { data: prompt.data }),
  ...(permissionContext === undefined ? {} : { permissionContext })
})

export const setRunPending = Effect.fn("SqliteToolExecutionStore.setRunPending")(function* (
  sql: SqlClient.SqlClient,
  id: Pick<ToolExecutionIdentity, "runId" | "toolCallId">,
  timestamp: string,
  op: "pause" | "uncertain"
) {
  const err = (m: string) => mapToolError(op, "storage", m, id)
  const detached = yield* detachedWorkflowCalls(sql, id.runId, [id.toolCallId]).pipe(
    Effect.mapError(err("Could not read the detached script owner"))
  )
  if (detached.has(id.toolCallId)) return
  const updated = yield* sql<UpdatedToolRow>`
    UPDATE chat_runs SET status = 'pending', updated_at = ${timestamp}
    WHERE run_id = ${id.runId} AND status IN ${activeRunStatusList} RETURNING status`.pipe(
    Effect.mapError(err("Could not pause the owning chat run"))
  )
  if (updated.length !== 1)
    return yield* toolError(op, "conflict", "Owning chat run is not active", id)
})

export const appendApprovalDraft = Effect.fn("SqliteToolExecutionStore.appendApprovalDraft")(
  function* (
    sql: SqlClient.SqlClient,
    chatEvents: ChatEventStore["Service"],
    sessionId: string,
    id: Pick<ToolExecutionIdentity, "runId" | "toolCallId">,
    op: "pause" | "uncertain",
    draft: EventDraft | null
  ) {
    if (draft === null) return null
    const err = (m: string) => mapToolError(op, "storage", m, id)
    const detached = yield* detachedWorkflowCalls(sql, id.runId, [id.toolCallId]).pipe(
      Effect.mapError(err("Could not read the approval's script owner"))
    )
    const committed = yield* chatEvents
      .appendInTransaction({
        sessionId,
        events: [detached.has(id.toolCallId) ? { ...draft, admission: "detached" } : draft]
      })
      .pipe(Effect.mapError(err("Could not append tool approval event")))
    yield* chatEvents
      .setCheckpointInTransaction(sessionId, committed.headSequence)
      .pipe(Effect.mapError(err("Could not advance the tool approval checkpoint")))
    yield* sql`UPDATE chat_runs SET last_seq = ${committed.headSequence} WHERE run_id = ${id.runId}`.pipe(
      Effect.mapError(err("Could not advance the owning run event sequence"))
    )
    return committed
  }
)

export const appendEscalatedApprovalDraft = Effect.fn(
  "SqliteToolExecutionStore.appendEscalatedApprovalDraft"
)(
  function* (
    sql: SqlClient.SqlClient,
    chatEvents: ChatEventStore["Service"],
    sourceSessionId: string,
    draft: EventDraft,
    capturedRoutes?: ReadonlyArray<DecisionRouteRef>,
    includeSource = false
  ) {
    if (
      !("tool_id" in draft.event) ||
      typeof draft.event.tool_id !== "string" ||
      typeof draft.runId !== "string"
    )
      return yield* toolError("pause", "invalid", "Escalated decision has no source identity")
    const routes =
      capturedRoutes ??
      (yield* loadPendingDecisionRoutes(sql, "run", draft.runId, draft.event.tool_id))
    yield* (yield* UnitOfWork).markTold(toldKey.card(draft.runId, draft.event.tool_id))
    const recipients = includeSource
      ? routes
      : routes.filter((route) => route.viewer_session_id !== sourceSessionId)
    const work =
      draft.event.type === SERVER_EVENT_TYPE.approvalNeeded
        ? workOf(
            (yield* sql<{ readonly work_json: string | null }>`
              SELECT COALESCE(json_extract(metadata_json, '$.run_context.belongs_to'),
                json_extract(metadata_json, '$.run_context.origin')) AS work_json
              FROM chat_runs WHERE run_id = ${draft.runId}`)[0]?.work_json ?? null
          )
        : null
    yield* Effect.forEach(
      recipients,
      Effect.fn("SqliteToolExecutionStore.escalateApproval")(function* (recipient) {
        const committed = yield* chatEvents.appendInTransaction({
          sessionId: recipient.viewer_session_id,
          events: [
            {
              ...draft,
              event: {
                ...draft.event,
                decision_route: {
                  source_kind: recipient.source_kind,
                  source_session_id: sourceSessionId,
                  basis: recipient.basis
                },
                ...(work === null || recipient.viewer_session_id === sourceSessionId
                  ? {}
                  : { asker: { kind: APPROVAL_ASKER.work, work } })
              },
              admission: "detached"
            }
          ]
        })
        yield* chatEvents.setCheckpointInTransaction(
          recipient.viewer_session_id,
          committed.headSequence
        )
      }),
      { discard: true }
    )
  },
  Effect.mapError(preserveToolError("pause"))
)

export const resumeApprovedTool = Effect.fn("SqliteToolExecutionStore.resumeApprovedTool")(
  function* (sql: SqlClient.SqlClient, id: ValidToolExecutionIdentity) {
    const fail = (r: ToolExecutionStoreError["reason"], m: string, c?: unknown) =>
      toolError("begin", r, m, id, c)
    const approval = yield* loadApprovalRow(sql, id.runId, id.toolCallId, "begin")
    if (approval === null) {
      yield* resumeToolCoordinator(sql, id).pipe(
        Effect.mapError(preserveToolError("begin", id, "Could not resume the coordinator"))
      )
      return undefined
    }
    if (
      approval.session_id !== id.sessionId ||
      approval.tool_name !== id.toolName ||
      approval.kind !== TOOL_APPROVAL_KIND.approval ||
      approval.status !== APPROVAL_STATUS.approved ||
      approval.resolved_at === null ||
      approval.resolution_json === null
    )
      return yield* fail("corrupt", "Approved tool execution has no approval decision")
    const updated = yield* sql<UpdatedToolRow>`
      UPDATE tool_calls SET status = 'running'
      WHERE run_id = ${id.runId} AND tool_call_id = ${id.toolCallId}
        AND status = 'ready' RETURNING status`.pipe(
      Effect.mapError((c) => fail("storage", "Could not resume approved tool execution", c))
    )
    if (updated.length !== 1)
      return yield* fail("conflict", "Approved tool execution changed before resume")
    const payload = yield* decodeJson(JsonObjectSchema, approval.payload_json).pipe(
      Effect.mapError((c) => fail("corrupt", "Stored tool approval payload is corrupt", c))
    )
    const approvalData = payload.approval_data
    if (
      approvalData !== undefined &&
      (typeof approvalData !== "object" || approvalData === null || Array.isArray(approvalData))
    )
      return yield* fail("corrupt", "Stored tool approval data is invalid")
    if (isConnectionRequiredData(approvalData)) return undefined
    const resolution = yield* decodeJson(JsonObjectSchema, approval.resolution_json).pipe(
      Effect.mapError((c) => fail("corrupt", "Stored tool approval resolution is corrupt", c))
    )
    const edited =
      resolution.edited_arguments === undefined
        ? undefined
        : yield* Schema.decodeUnknownEffect(
            Schema.Struct({ requested: JsonObjectSchema, arguments: JsonObjectSchema })
          )({ requested: id.arguments, arguments: resolution.edited_arguments }).pipe(
            Effect.mapError((c) => fail("corrupt", "Stored edited arguments are invalid", c))
          )
    if (
      resolution.alternative !== undefined &&
      resolution.alternative !== TOOL_APPROVAL_ALTERNATIVE.draft
    )
      return yield* fail("corrupt", "Stored approval alternative is invalid")
    return {
      approved: true as const,
      feedback: approval.result_feedback,
      ...cardStanding({
        granted: resolution.grant_standing === true && resolution.standing_skipped !== true,
        data: approvalData as JsonObject | undefined,
        savedIn: resolution.saved_in
      }),
      ...(edited === undefined ? {} : { edited }),
      ...(resolution.alternative === TOOL_APPROVAL_ALTERNATIVE.draft
        ? { alternative: TOOL_APPROVAL_ALTERNATIVE.draft }
        : {})
    }
  }
)
