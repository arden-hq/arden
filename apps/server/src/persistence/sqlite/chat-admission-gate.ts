import type { ChatProjectionEvent } from "@arden-hq/protocol"
import type { SqlClient } from "effect/unstable/sql"
import { ApprovalModeSchema } from "@arden-hq/protocol/effect/permissions"
import { CHAT_RECEIPT_STATUS, UPDATE_WEIGHT } from "@arden-hq/protocol/chat"
import { ChatReceiptStatusSchema } from "@arden-hq/protocol/effect/chat"
import { DateTime, Effect, Schema } from "effect"
import { ROLE } from "@arden-hq/std/message-vocabulary"

import type { ChatRules } from "../chat/rules.js"
import type { IntelligenceSettingsStore, LimitSettingsStore } from "../settings/store.js"
import type { ModelCatalog } from "../../models/catalog.js"
import type { PersistenceDeps } from "./deps.js"
import { AutomationId } from "../automations/model.js"
import {
  CHAT_CONFLICT_KIND,
  CHAT_WRITE_STORED,
  type ChatConflictKind,
  ChatWriteConflictError,
  type ChatWriteReceiveInput,
  type ChatWriteReceiveResult,
  REQUEST_HASH_VERSION
} from "../chat/store.js"
import { HandlerItemRefSchema } from "../automations/handler-item.js"
import { JsonObjectSchema } from "../json.js"
import {
  RUN_DELIVERY_KIND,
  type RunDeliveryPayload,
  RunDeliveryPayloadSchema
} from "../deliveries/model.js"
import { STORE_REASON } from "../errors.js"
import { TOOL_PERSISTENCE_FAILED } from "../tools/store.js"
import { WorkStoreError } from "../work/store.js"
import { activeRunStatusList, stoppedRunSql } from "./status-sets.js"
import { assertAutomationLease } from "./automation-enqueue.js"
import { captureRunTask } from "./run-context.js"
import { claimQueued, loadRun } from "./chat-queue.js"
import { decodeJson, decodeJsonWith, encodeJsonWith } from "./json.js"
import { keyMessageJson, loadLiveSession, schedulingForSession } from "./chat-transcript.js"
import { liftChat, mapFailure, validateInput, writeError } from "./session-rows.js"
import { markOnboarding, onboardingRefusal } from "./session-lifecycle.js"
import { reactionWakeIsLive } from "./message-reactions.js"
import { readDefaultApprovalMode } from "./permission-rules.js"
import { type StoredMessageEnvelope, StoredMessageEnvelopeSchema } from "../transcript/model.js"
import {
  arrivalBody,
  arrivalIdentitySql,
  arrivalText,
  awaitsSiblingAgents,
  steersRun,
  threadDeliveryOwner,
  turnDeliveryKindSql,
  workError
} from "./work-records.js"
import { workflowDeliveryClientId } from "../chat/workflow-delivery.js"

interface ReceiptRow {
  readonly request_hash: string
  readonly request_hash_version: number
  readonly run_id: string | null
  readonly status: string
  readonly message_json: string | null
}

const workflowDeliveryEnvelopeIdentity = (message: StoredMessageEnvelope) => {
  if (message.role !== ROLE.interaction) return null
  const value = message.workflow_delivery
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null
  const fields = value as Readonly<Record<string, unknown>>
  const workflowRef = fields["workflow_ref"]
  const attempt = fields["attempt"]
  if (
    typeof workflowRef !== "string" ||
    workflowRef.trim().length === 0 ||
    typeof attempt !== "number" ||
    !Number.isSafeInteger(attempt) ||
    attempt < 1
  )
    return null
  return { workflowRef, attempt }
}

const loadReceipt = Effect.fn("SqliteChatWriteStore.loadReceipt")(function* (
  sql: SqlClient.SqlClient,
  sessionId: string,
  clientId: string,
  requestHash: string,
  incomingMessage: StoredMessageEnvelope
) {
  const receipt = (yield* sql<ReceiptRow>`
    SELECT request_hash, request_hash_version, run_id, status, ${keyMessageJson(sql, "receipt")} AS message_json
    FROM chat_idempotency_keys AS receipt
    WHERE session_id = ${sessionId} AND client_id = ${clientId} LIMIT 1`)[0]
  if (receipt === undefined) return null
  if (
    receipt.request_hash_version === REQUEST_HASH_VERSION &&
    receipt.request_hash !== requestHash
  ) {
    const identity = workflowDeliveryEnvelopeIdentity(incomingMessage)
    const expectedClientId = identity === null ? null : workflowDeliveryClientId(identity)
    const existing =
      receipt.message_json === null
        ? null
        : yield* decodeJsonWith(StoredMessageEnvelopeSchema, receipt.message_json, (cause) =>
            writeError("start", "corrupt", "Stored Chat idempotency message is corrupt", {
              sessionId,
              cause
            })
          )
    const existingIdentity = existing === null ? null : workflowDeliveryEnvelopeIdentity(existing)
    const sameDelivery =
      identity !== null &&
      existingIdentity !== null &&
      clientId === expectedClientId &&
      existingIdentity.workflowRef === identity.workflowRef &&
      existingIdentity.attempt === identity.attempt
    if (!sameDelivery) {
      return yield* new ChatWriteConflictError({
        sessionId,
        clientId,
        message: "The client id was already used for a different request",
        kind: CHAT_CONFLICT_KIND.permanent
      })
    }
  }
  const runId = receipt.run_id
  if ((runId === null && receipt.status !== CHAT_RECEIPT_STATUS.accepted) || runId === "")
    return yield* writeError("start", "corrupt", "Idempotency receipt has no run id", { sessionId })
  const status = yield* Schema.decodeUnknownEffect(ChatReceiptStatusSchema)(receipt.status).pipe(
    Effect.mapError((cause) =>
      writeError("start", "corrupt", "Idempotency receipt status is invalid", {
        sessionId,
        ...(runId === null ? {} : { runId }),
        cause
      })
    )
  )
  return { ...receipt, run_id: runId, status }
})

const chatAdmissionInputSchema = Schema.Struct({
  wake: Schema.optionalKey(Schema.Boolean),
  approvalReply: Schema.optionalKey(
    Schema.Struct({
      runId: Schema.NonEmptyString,
      toolId: Schema.NonEmptyString,
      askedAt: Schema.NonEmptyString
    })
  ),
  deliveryId: Schema.optionalKey(Schema.NonEmptyString),
  admittedWith: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
  sessionId: Schema.NonEmptyString,
  clientId: Schema.NonEmptyString,
  requestHash: Schema.NonEmptyString,
  assistantMessageId: Schema.NonEmptyString,
  message: StoredMessageEnvelopeSchema,
  approvalMode: Schema.optionalKey(ApprovalModeSchema),
  outputSchema: Schema.optionalKey(JsonObjectSchema),
  modelId: Schema.optionalKey(Schema.NonEmptyString),
  modelRole: Schema.optionalKey(Schema.Literals(["background", "helper", "aside"] as const)),
  announce: Schema.optionalKey(Schema.Literal(true)),
  automation: Schema.optionalKey(
    Schema.Struct({
      attemptId: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
      automationId: AutomationId,
      name: Schema.NonEmptyString
    })
  ),
  automationPrompt: Schema.optionalKey(Schema.NonEmptyString),
  automationContextMode: Schema.optionalKey(
    Schema.Literals(["fresh", "continue", "fork"] as const)
  ),
  handlerItem: Schema.optionalKey(HandlerItemRefSchema),
  automationLease: Schema.optionalKey(
    Schema.Struct({ id: Schema.NonEmptyString, token: Schema.NonEmptyString })
  ),
  continuesTask: Schema.optionalKey(
    Schema.Struct({
      itemId: Schema.NonEmptyString,
      afterRunId: Schema.optionalKey(Schema.NonEmptyString)
    })
  ),
  reactionWake: Schema.optionalKey(
    Schema.Struct({ messageId: Schema.NonEmptyString, wakeKey: Schema.NonEmptyString })
  ),
  fromQueue: Schema.optionalKey(Schema.Literal(true)),
  opensOnboarding: Schema.optionalKey(Schema.Literal(true)),
  capture: Schema.optionalKey(
    Schema.Struct({
      via: Schema.Literals(["screenshot", "quick", "phone"] as const),
      note: Schema.String,
      screenshot: Schema.Boolean
    })
  )
}).check(
  Schema.makeFilter((input) => {
    const issues: Array<Schema.FilterIssue> = []
    const check = (cond: boolean, path: ReadonlyArray<PropertyKey>, issue: string) => {
      if (cond) issues.push({ path, issue })
    }
    const hasAuto = input.automation !== undefined
    const hasAutomationContext = hasAuto && input.automationPrompt !== undefined
    check(
      input.continuesTask !== undefined && (hasAuto || input.deliveryId !== undefined),
      ["continuesTask"],
      "is a turn of its own"
    )
    check(input.handlerItem !== undefined && !hasAuto, ["handlerItem"], "requires an Automation")
    check(
      input.modelId !== undefined && input.modelRole !== undefined,
      ["modelId"],
      "cannot be combined with modelRole"
    )
    check(
      input.message.role !== ROLE.user && input.message.role !== ROLE.interaction,
      ["message", "role"],
      "must be a user or interaction message"
    )
    check(
      hasAuto && input.message.role !== ROLE.interaction,
      ["message", "role"],
      "an Automation's prompt is an interaction"
    )
    check(
      input.message.message_id !== input.clientId,
      ["message", "message_id"],
      "must equal clientId"
    )
    check(
      input.message.client_id !== input.clientId,
      ["message", "client_id"],
      "must equal clientId"
    )
    const autoPaired = "must be present exactly when Automation identity is present"
    check(hasAuto !== (input.automationLease !== undefined), ["automationLease"], autoPaired)
    check(hasAuto !== (input.automationPrompt !== undefined), ["automationPrompt"], autoPaired)
    check(
      hasAuto !== (input.automationContextMode !== undefined),
      ["automationContextMode"],
      autoPaired
    )
    check(
      hasAutomationContext && input.message.automation === undefined,
      ["message", "automation"],
      "is required for an Automation"
    )
    check(
      !hasAutomationContext && input.message.automation !== undefined,
      ["message", "automation"],
      "requires Automation context"
    )
    return issues
  })
)

export const transcriptChanged = { type: "transcript_changed" } satisfies ChatProjectionEvent

type DeliveryTarget =
  | { readonly kind: "session"; readonly sessionId: string }
  | { readonly kind: "run"; readonly runId: string }

export interface AdmissionDeps {
  readonly sql: PersistenceDeps["writer"]["sql"]
  readonly chatEvents: PersistenceDeps["chatEvents"]
  readonly sessionEvents: PersistenceDeps["sessionEvents"]
  readonly catalog: ModelCatalog["Service"]
  readonly intelligence: IntelligenceSettingsStore["Service"]
  readonly limits: LimitSettingsStore["Service"]
  readonly rules: ChatRules["Service"]
}

export const admissionContext = Effect.fn("SqliteChatWriteStore.admissionContext")(function* (
  deps: AdmissionDeps,
  input: ChatWriteReceiveInput
) {
  const { sql, sessionEvents, catalog } = deps
  const valid = yield* validateInput(chatAdmissionInputSchema, input, "start")
  const conflict = (message: string, kind?: ChatConflictKind) =>
    new ChatWriteConflictError({
      sessionId: valid.sessionId,
      clientId: valid.clientId,
      message,
      ...(kind === undefined ? {} : { kind })
    })
  const capture = valid.capture
  const journalCapture =
    capture === undefined
      ? Effect.void
      : sessionEvents.appendEventInTransaction({
          type: "capture_arrived",
          session_id: valid.sessionId,
          client_id: valid.clientId,
          via: capture.via,
          note: capture.note,
          screenshot: capture.screenshot,
          produced_by: null,
          chain_depth: 0
        })
  const automationRun =
    valid.automation === undefined ||
    valid.automationPrompt === undefined ||
    valid.automationContextMode === undefined
      ? undefined
      : {
          ...valid.automation,
          prompt: valid.automationPrompt,
          contextMode: valid.automationContextMode
        }
  const { runtime, approvalMode } = yield* Effect.gen(function* () {
    const priorReceipt = yield* loadReceipt(
      sql,
      valid.sessionId,
      valid.clientId,
      valid.requestHash,
      valid.message
    )
    const runtime = priorReceipt === null ? yield* catalog.runtime() : null
    const approvalMode = valid.approvalMode ?? (yield* readDefaultApprovalMode(sql))
    return { runtime, approvalMode }
  }).pipe(Effect.mapError(mapFailure("start", { sessionId: valid.sessionId })))
  const runMetadata = yield* encodeJsonWith(
    JsonObjectSchema,
    {
      turn_id: valid.message.message_id,
      ...(valid.outputSchema === undefined ? {} : { output_schema: valid.outputSchema }),
      ...(automationRun === undefined
        ? {}
        : {
            automation: {
              task_id: automationRun.automationId,
              name: automationRun.name,
              prompt: automationRun.prompt,
              context_mode: automationRun.contextMode
            }
          })
    },
    (cause) =>
      writeError("start", "invalid", "Chat run metadata cannot be encoded", {
        sessionId: valid.sessionId,
        cause
      })
  )
  return { valid, conflict, journalCapture, automationRun, runtime, approvalMode, runMetadata }
})

export type AdmissionContext = Effect.Success<ReturnType<typeof admissionContext>>

const readDeliveryForAdmission = Effect.fn(function* (options: {
  readonly sql: SqlClient.SqlClient
  readonly deliveryId: string
  readonly sessionId: string
  readonly admittedWith: ReadonlyArray<string>
  readonly content: unknown
}) {
  return yield* Effect.gen(function* () {
    const { sql } = options
    const content = arrivalText(options.content)
    const row = (yield* sql<{
      readonly payload: string
      readonly body: string
      readonly created_at: string
    }>`SELECT payload, body, created_at FROM automation_deliveries
      WHERE delivery_id = ${options.deliveryId} AND status = 'pending' AND payload IS NOT NULL
        AND ${turnDeliveryKindSql(sql, sql`payload`)}`)[0]
    if (!row) return yield* workError("conflict", "Arrival is no longer pending")
    const payload = yield* decodeJson(RunDeliveryPayloadSchema, row.payload)
    if (payload.sessionId !== options.sessionId || arrivalBody(row.body, payload) !== content)
      return yield* workError("invalid", "Arrival destination or content changed")
    if (payload.kind === RUN_DELIVERY_KIND.thread) yield* threadDeliveryOwner(sql, payload)
    if (payload.kind !== RUN_DELIVERY_KIND.update && payload.timeout === true) {
      const stopped = yield* sql`SELECT 1 FROM chat_runs WHERE run_id = ${payload.runIds[0]}
        AND ${stoppedRunSql()}`
      if (stopped.length > 0) return yield* workError("conflict", "The asking run was stopped")
    }
    if (payload.kind === RUN_DELIVERY_KIND.answer && payload.context.task) {
      const current = yield* captureRunTask({ sql, itemId: payload.context.task.item_id })
      if (current?.generation !== payload.context.task.generation)
        return yield* workError("conflict", "The question's Task attempt no longer has authority")
    }
    const active = yield* sql`SELECT 1 FROM chat_runs WHERE session_id = ${options.sessionId}
      AND status IN ${activeRunStatusList}
      AND (status = 'pending' OR NOT (${steersRun(sql, row.payload, sql`chat_runs.run_id`)}))
      ${
        options.admittedWith.length === 0
          ? sql``
          : sql`AND (client_id IS NULL OR client_id NOT IN ${sql.in(options.admittedWith)})`
      } LIMIT 1`
    if (active.length > 0)
      return yield* workError("conflict", "Arrival waits for the current Chat turn")
    const now = DateTime.formatIso(yield* DateTime.now)
    const siblings =
      yield* sql`SELECT 1 WHERE ${awaitsSiblingAgents(sql, row.payload, row.created_at, now)}`
    if (siblings.length > 0)
      return yield* workError("conflict", "Arrival waits for the other agents to report")
    const approvals = yield* sql`SELECT 1 FROM pending_approvals
      WHERE session_id = ${options.sessionId} AND delivery_mode = 'pause'
        AND status = 'pending' LIMIT 1`
    if (approvals.length > 0)
      return yield* workError("conflict", "Arrival waits for the pending approval")
    return payload
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof WorkStoreError
        ? cause
        : workError("storage", "Could not inspect arrival authority", cause)
    )
  )
})

const liftOwedUpdate = (
  sql: SqlClient.SqlClient,
  sessionEvents: Parameters<typeof liftChat>[1],
  delivery: RunDeliveryPayload | undefined,
  at: string
) =>
  delivery?.kind === RUN_DELIVERY_KIND.update && delivery.update.weight === UPDATE_WEIGHT.owed
    ? liftChat(sql, sessionEvents, { sessionId: delivery.sessionId, at })
    : Effect.void

export const admissionGate = Effect.fn("SqliteChatWriteStore.admissionGate")(function* (
  input: AdmissionContext & AdmissionDeps
) {
  const { valid, conflict, runtime, sql, sessionEvents, intelligence, limits } = input
  const controls = yield* intelligence.settings()
  const automationTokenLimit =
    valid.automation === undefined
      ? undefined
      : yield* limits.automationTokenCap(valid.automation.automationId)
  const now = yield* DateTime.now
  const timestamp = DateTime.formatIso(now)
  const settleDelivery = (target: DeliveryTarget) => {
    if (valid.deliveryId === undefined || valid.clientId !== `arrival:${valid.deliveryId}`)
      return Effect.void
    const chatOrRun = target.kind === "run" ? target.runId : target.sessionId
    return sql`UPDATE automation_deliveries SET status = 'delivered', delivered_at = ${timestamp},
      destinations = ${JSON.stringify([`chat:${chatOrRun}`])}
      WHERE delivery_id = ${valid.deliveryId} AND status = 'pending'
        AND ${arrivalIdentitySql(sql, valid.sessionId, valid.message["content"])}`
  }
  const session = yield* loadLiveSession(sql, valid.sessionId)
  const preparing = yield* sql<{ readonly child_session_id: string }>`
    SELECT child_session_id FROM session_fork_requests
    WHERE child_session_id = ${valid.sessionId} AND state = 'preparing'`
  if (preparing.length !== 0) {
    return yield* conflict(
      "The chat fork is still preparing its files. Retry the fork before sending."
    )
  }
  if (valid.automation && valid.automationLease) {
    yield* assertAutomationLease(sql, {
      lease: valid.automationLease,
      ...valid.automation,
      sessionId: valid.sessionId
    }).pipe(
      Effect.mapError((cause) =>
        cause instanceof WorkStoreError ? conflict(cause.message) : cause
      )
    )
  }
  const claimed = yield* claimQueued(sql, {
    sessionId: valid.sessionId,
    clientId: valid.clientId,
    headOnly: valid.fromQueue === true
  })
  const scheduling = yield* schedulingForSession(
    sql,
    session.session_id,
    session.session_type,
    controls.maxConcurrentAgents,
    "start"
  )
  const receipt = yield* loadReceipt(
    sql,
    valid.sessionId,
    valid.clientId,
    valid.requestHash,
    valid.message
  )
  if (receipt === null && valid.fromQueue === true && !claimed)
    return yield* conflict("The queued message is no longer at the head", "queue_changed")
  if (receipt !== null) {
    if (receipt.run_id === null) {
      yield* settleDelivery({ kind: "session", sessionId: valid.sessionId })
      return { done: { _tag: CHAT_WRITE_STORED.stored } satisfies ChatWriteReceiveResult }
    }
    const existingRun = yield* loadRun(sql, receipt.run_id, "start")
    if (existingRun.session_id !== valid.sessionId) {
      return yield* writeError("start", "corrupt", "Idempotency receipt points to another run", {
        sessionId: valid.sessionId,
        runId: receipt.run_id
      })
    }
    yield* settleDelivery({ kind: "run", runId: receipt.run_id })
    return {
      done: {
        _tag: "Existing",
        runId: receipt.run_id,
        status: receipt.status
      } satisfies ChatWriteReceiveResult
    }
  }
  if (runtime === null) {
    return yield* conflict(
      "The saved request expired before it could be replayed",
      CHAT_CONFLICT_KIND.permanent
    )
  }
  if (
    valid.reactionWake !== undefined &&
    !(yield* reactionWakeIsLive(sql, valid.sessionId, valid.reactionWake))
  )
    return yield* conflict("The reaction changed before Arden saw it", CHAT_CONFLICT_KIND.permanent)
  if (valid.opensOnboarding === true) {
    const refusal = yield* onboardingRefusal(sql, valid.sessionId)
    if (refusal !== undefined) return yield* conflict(refusal)
    yield* markOnboarding(sql, valid.sessionId, timestamp)
  }
  const arrivalConflict = (cause: { readonly message: string }) =>
    conflict(
      cause.message,
      cause instanceof WorkStoreError && cause.reason === STORE_REASON.invalid
        ? CHAT_CONFLICT_KIND.permanent
        : undefined
    )
  const delivery =
    valid.deliveryId === undefined
      ? undefined
      : yield* readDeliveryForAdmission({
          sql,
          deliveryId: valid.deliveryId,
          sessionId: valid.sessionId,
          admittedWith: valid.admittedWith ?? [],
          content: valid.message["content"]
        }).pipe(Effect.mapError(arrivalConflict))
  yield* liftOwedUpdate(sql, sessionEvents, delivery, timestamp)
  const blockedRuns = yield* sql<{ readonly run_id: string }>`
    SELECT run_id FROM chat_runs
    WHERE session_id = ${valid.sessionId} AND status = 'error'
      AND error_code = ${TOOL_PERSISTENCE_FAILED} LIMIT 1`
  if (blockedRuns.length > 0)
    return yield* conflict("A tool persistence failure must be resolved before Chat can continue")
  return {
    values: {
      runtime,
      automationTokenLimit,
      now,
      timestamp,
      settleDelivery,
      session,
      scheduling,
      arrivalConflict,
      delivery
    }
  }
})

export type GateValues = Extract<
  Effect.Success<ReturnType<typeof admissionGate>>,
  { readonly values: unknown }
>["values"]
