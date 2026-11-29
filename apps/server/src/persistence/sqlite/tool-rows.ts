import type { ToolResult } from "@arden-hq/loop"
import { COMPUTER_APP, isComputerStep } from "@arden-hq/protocol/computer"
import { Effect, Option, Schema } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { engineOrderedJson } from "@arden-hq/std/json"
import { sha256Hex } from "@arden-hq/std/hash"

import {
  ConnectionRequiredDataSchema,
  isConnectionRequiredData,
  pendingConnectionDecision
} from "../../connections/recovery.js"
import { SPAWN_AGENT_TOOL } from "../tools/tool-roles.js"
import { TOOL_STATUSES, type ToolStatus } from "./status-sets.js"
import {
  TOOL_STORE_FAILURE,
  type ToolExecutionIdentity,
  ToolExecutionStoreError
} from "../tools/store.js"
import { ToolEffectSchema } from "../../execution/tool-effect.js"
import { ToolResultObjects } from "../managed-output/tool-result-objects.js"
import { decodeJson, encodeJson } from "./json.js"
import { isJsonObject, type JsonObject, JsonObjectSchema } from "../json.js"
import {
  type ManagedObjectDescriptor,
  managedObjectRefParts
} from "../managed-output/descriptor.js"

const ContentBlockSchema = Schema.Union([
  Schema.Struct({ type: Schema.Literal("text"), text: Schema.String }),
  Schema.Struct({ type: Schema.Literal("image"), media_type: Schema.String, data: Schema.String }),
  Schema.Struct({ type: Schema.Literal("audio"), media_type: Schema.String, data: Schema.String }),
  Schema.Struct({
    type: Schema.Literal("context"),
    content_type: Schema.String,
    content: Schema.optionalKey(Schema.NullOr(Schema.String)),
    metadata: Schema.optionalKey(Schema.NullOr(Schema.Record(Schema.String, Schema.String)))
  })
])

export const PersistedToolResultSchema = Schema.Struct({
  content: Schema.String,
  preview: Schema.String,
  is_error: Schema.optionalKey(Schema.Boolean),
  retryable: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
  data: Schema.optionalKey(Schema.NullOr(JsonObjectSchema)),
  message_extras: Schema.optionalKey(JsonObjectSchema),
  host: Schema.optionalKey(JsonObjectSchema),
  model_content: Schema.optionalKey(Schema.Array(ContentBlockSchema))
})

export type PersistedToolResult = (typeof PersistedToolResultSchema)["Type"]

export const STORED_RESULT_INLINE_BYTES = 16 * 1024
const CONTENT_HEAD_BYTES = 4 * 1024
const INLINE_FIELD_BYTES = 2 * 1024
const INLINE_DATA_FIELDS: ReadonlySet<string> = new Set([
  "applied_change",
  "attachment_id",
  "automation_ref",
  "change_evidence",
  "comment",
  "decision",
  "exit_code",
  "final_url",
  "finish_check",
  "outcome",
  "proposal",
  "requested_url",
  "source_refs"
])

const StoredResultMarkerSchema = Schema.Struct({
  ref: Schema.String,
  sha256: Schema.String,
  bytes: Schema.Int,
  content_chars: Schema.Int,
  omitted: Schema.Array(Schema.String)
})

const StoredToolResultSchema = Schema.Struct({
  ...PersistedToolResultSchema.fields,
  stored_result: Schema.optionalKey(StoredResultMarkerSchema)
})

type StoredToolResult = (typeof StoredToolResultSchema)["Type"]

export const STORED_TOOL_RESULT_ERROR_TAG = "StoredToolResultError"
export const STORED_TOOL_RESULT_REASON = { corrupt: "corrupt", unavailable: "unavailable" } as const
type StoredToolResultReason =
  (typeof STORED_TOOL_RESULT_REASON)[keyof typeof STORED_TOOL_RESULT_REASON]

export class StoredToolResultError extends Schema.TaggedError<StoredToolResultError>()(
  STORED_TOOL_RESULT_ERROR_TAG,
  {
    reason: Schema.Literals(Object.values(STORED_TOOL_RESULT_REASON)),
    message: Schema.String,
    cause: Schema.optionalKey(Schema.Defect())
  }
) {}

const resultErr = (reason: StoredToolResultReason, message: string, cause?: unknown) =>
  new StoredToolResultError({ reason, message, ...(cause === undefined ? {} : { cause }) })

const resultObject = (result: PersistedToolResult) => {
  const text = engineOrderedJson(withoutChangeEvidence(result))
  return { text, sha256: sha256Hex(text), bytes: Buffer.byteLength(text, "utf8") }
}

export const withoutChangeEvidence = (result: PersistedToolResult): PersistedToolResult => {
  if (result.data == null || !("change_evidence" in result.data)) return result
  const { change_evidence: _evidence, ...data } = result.data
  const { data: _data, ...rest } = result
  return { ...rest, ...(Object.keys(data).length === 0 ? {} : { data }) }
}

export const publishLargeToolResult = Effect.fn("ToolResultStorage.publish")(function* (
  call: { readonly sessionId: string; readonly toolName: string; readonly toolCallId: string },
  result: PersistedToolResult
) {
  const object = resultObject(result)
  if (object.bytes <= STORED_RESULT_INLINE_BYTES) return undefined
  const store = yield* ToolResultObjects
  if (store === undefined) return undefined
  return yield* Effect.tryPromise({
    try: () => store.publish({ ...call, text: object.text }),
    catch: (cause) => resultErr("unavailable", "Could not save the whole tool result", cause)
  })
})

export const storedResultJson = (
  result: PersistedToolResult,
  published: ManagedObjectDescriptor | undefined
): Effect.Effect<string, StoredToolResultError> => {
  const object = published === undefined ? undefined : resultObject(result)
  const stored: StoredToolResult =
    published !== undefined &&
    object?.sha256 === published.sha256 &&
    object.bytes === published.bytes
      ? slimResult(result, published)
      : result
  return encodeJson(StoredToolResultSchema, stored).pipe(
    Effect.mapError((cause) => resultErr("corrupt", "Tool result must be JSON-safe", cause))
  )
}

const fits = (value: unknown): boolean =>
  Buffer.byteLength(JSON.stringify(value), "utf8") <= INLINE_FIELD_BYTES

const head = (text: string, maxBytes: number): string => {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text
  let bytes = 0
  let end = 0
  for (const ch of text) {
    bytes += Buffer.byteLength(ch, "utf8")
    if (bytes > maxBytes) break
    end += ch.length
  }
  return text.slice(0, end)
}

const slimResult = (
  result: PersistedToolResult,
  published: ManagedObjectDescriptor
): StoredToolResult => {
  const data = Object.entries(result.data ?? {})
  const kept = data.filter(([k, v]) => INLINE_DATA_FIELDS.has(k) || fits(v))
  const keptKeys = new Set(kept.map(([k]) => k))
  const extras = result.message_extras
  const keepsExtras = extras !== undefined && fits(extras)
  const omitted = [
    ...data.filter(([k]) => !keptKeys.has(k)).map(([k]) => `data.${k}`),
    ...(extras === undefined || keepsExtras ? [] : ["message_extras"])
  ]
  return {
    content: head(result.content, CONTENT_HEAD_BYTES),
    preview: head(result.preview, CONTENT_HEAD_BYTES),
    ...(result.is_error === undefined ? {} : { is_error: result.is_error }),
    ...(result.retryable === undefined ? {} : { retryable: result.retryable }),
    ...(result.data === undefined
      ? {}
      : { data: result.data === null ? null : Object.fromEntries(kept) }),
    ...(keepsExtras ? { message_extras: extras } : {}),
    ...(result.host === undefined ? {} : { host: result.host }),
    model_content: [],
    stored_result: {
      ref: published.ref,
      sha256: published.sha256,
      bytes: published.bytes,
      content_chars: [...result.content].length,
      omitted
    }
  }
}

const decodeMarker = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ stored_result: StoredResultMarkerSchema }))
)

export const storedResultDigest = (json: string): string | undefined =>
  Option.getOrUndefined(decodeMarker(json))?.stored_result.sha256

export const resultDigest = (result: PersistedToolResult): string => resultObject(result).sha256

export const loadFullResult = Effect.fn("ToolResultStorage.loadFull")(function* (json: string) {
  const stored = yield* decodeJson(StoredToolResultSchema, json).pipe(
    Effect.mapError((c) => resultErr("corrupt", "Stored tool result is corrupt", c))
  )
  const marker = stored.stored_result
  if (marker === undefined) return stored
  const store = yield* ToolResultObjects
  if (store === undefined)
    return yield* resultErr(
      "unavailable",
      "The whole tool result is saved outside the database, which is not open"
    )
  if (managedObjectRefParts(marker.ref)?.digest !== marker.sha256)
    return yield* resultErr(
      "corrupt",
      "Stored tool result names an object that does not match its digest"
    )
  const text = yield* Effect.tryPromise({
    try: () => store.read(marker.ref),
    catch: (c) => resultErr("unavailable", "Could not read the whole tool result", c)
  })
  const decoded = yield* decodeJson(PersistedToolResultSchema, text).pipe(
    Effect.mapError((c) => resultErr("corrupt", "Saved tool result is corrupt", c))
  )
  const full = withTaggedComputerStep(decoded)
  const evidence = stored.data?.["change_evidence"]
  return evidence === undefined
    ? full
    : { ...full, data: { ...full.data, change_evidence: evidence } }
})

const withTaggedComputerStep = (result: PersistedToolResult) => {
  const { data } = result
  const step: unknown = data?.["computer"]
  if (data == null || !isJsonObject(step)) return result
  const app = isJsonObject(step["app"]) ? step["app"] : undefined
  if (app?.["kind"] !== undefined) return result
  const title = step["window"]
  const computer: JsonObject = {
    ...step,
    app:
      app === undefined
        ? { kind: COMPUTER_APP.unidentified }
        : { ...app, kind: COMPUTER_APP.identified },
    window: typeof title === "string" ? { kind: "titled", title } : { kind: "untitled" }
  }
  return isComputerStep(computer) ? { ...result, data: { ...data, computer } } : result
}

export const OMITTING_ROW_SQL = `CASE WHEN json_array_length(result_json, '$.stored_result.omitted') > 0
  THEN result_json END`

export const withWholeDataAndHost = <
  A extends { readonly data?: JsonObject | null; readonly host?: JsonObject }
>(
  projected: A,
  omitting: string | null
): Effect.Effect<A, StoredToolResultError> =>
  omitting === null
    ? Effect.succeed(projected)
    : loadFullResult(omitting).pipe(
        Effect.map((full) => ({
          ...projected,
          ...(full.data === undefined ? {} : { data: full.data }),
          ...(full.host === undefined ? {} : { host: full.host })
        }))
      )

export const fullResultJson = (json: string): Effect.Effect<string, StoredToolResultError> =>
  Option.isNone(decodeMarker(json))
    ? Effect.succeed(json)
    : loadFullResult(json).pipe(Effect.map((full) => JSON.stringify(full)))

export type ToolOperation = ToolExecutionStoreError["operation"]

export const APPROVAL_DELIVERY_MODE = { pause: "pause", deferred: "deferred" } as const
type ApprovalDeliveryMode = (typeof APPROVAL_DELIVERY_MODE)[keyof typeof APPROVAL_DELIVERY_MODE]
export const TOOL_APPROVAL_KIND = { approval: "tool_approval", outcome: "tool_outcome" } as const
export const APPROVAL_STATUS = {
  pending: "pending",
  approved: "approved",
  rejected: "rejected"
} as const
type ApprovalStatus = (typeof APPROVAL_STATUS)[keyof typeof APPROVAL_STATUS]
export type ToolApprovalKind = (typeof TOOL_APPROVAL_KIND)[keyof typeof TOOL_APPROVAL_KIND]

export interface ValidToolExecutionIdentity extends Omit<ToolExecutionIdentity, "arguments"> {
  readonly arguments: JsonObject
}

export interface ToolCallRow {
  readonly session_id: string
  readonly tool_name: string
  readonly arguments_json: string
  readonly changes_state: number
  readonly status: string
  readonly result_json: string | null
}

export interface ChatRunRow {
  readonly status: string
}

export interface ApprovalRow {
  readonly run_id: string
  readonly session_id: string
  readonly tool_call_id: string
  readonly tool_name: string
  readonly action: string
  readonly scope: string
  readonly preview: string | null
  readonly diff: string | null
  readonly status: ApprovalStatus
  readonly requested_at: string
  readonly resolved_at: string | null
  readonly expires_at: string | null
  readonly result_feedback: string | null
  readonly kind: string
  readonly payload_json: string
  readonly resolution_json: string | null
  readonly delivery_mode?: ApprovalDeliveryMode
  readonly source?: "run" | "deferred"
  readonly work_json?: string | null
}

export interface UpdatedToolRow {
  readonly status: string
}

export interface LoadedToolRow {
  readonly row: ToolCallRow
  readonly status: ToolStatus
}

const ToolExecutionIdentitySchema = Schema.Struct({
  runId: Schema.NonEmptyString,
  sessionId: Schema.NonEmptyString,
  toolCallId: Schema.NonEmptyString,
  toolName: Schema.NonEmptyString,
  arguments: JsonObjectSchema,
  changesState: Schema.Boolean,
  effect: Schema.optionalKey(ToolEffectSchema),
  source: Schema.optionalKey(Schema.NonEmptyString)
})

export const argumentsEquivalent = Schema.toEquivalence(JsonObjectSchema)
const rawResultEquivalent = Schema.toEquivalence(PersistedToolResultSchema)

const canonicalResult = (r: PersistedToolResult) => ({
  content: r.content,
  preview: r.preview,
  ...(r.is_error === true ? { is_error: true } : {}),
  ...(r.retryable == null ? {} : { retryable: r.retryable }),
  ...(r.data == null ? {} : { data: r.data }),
  ...(r.message_extras && Object.keys(r.message_extras).length > 0
    ? { message_extras: r.message_extras }
    : {}),
  ...(r.host && Object.keys(r.host).length > 0 ? { host: r.host } : {}),
  ...(r.model_content && r.model_content.length > 0 ? { model_content: r.model_content } : {})
})

export const resultEquivalent = (left: PersistedToolResult, right: PersistedToolResult): boolean =>
  rawResultEquivalent(canonicalResult(left), canonicalResult(right))

export const canonicalToolArguments = (toolName: string, args: JsonObject): JsonObject =>
  toolName === SPAWN_AGENT_TOOL && typeof args.task === "string"
    ? { ...args, task: args.task.trim() }
    : args

export const toolError = (
  operation: ToolOperation,
  reason: ToolExecutionStoreError["reason"],
  message: string,
  identity?: Pick<ToolExecutionIdentity, "runId" | "toolCallId">,
  cause?: unknown
): ToolExecutionStoreError =>
  new ToolExecutionStoreError({
    operation,
    reason,
    message,
    ...(identity === undefined ? {} : { runId: identity.runId, toolCallId: identity.toolCallId }),
    ...(cause === undefined ? {} : { cause })
  })

export const mapToolError =
  (
    operation: ToolOperation,
    reason: ToolExecutionStoreError["reason"],
    message: string,
    identity?: Pick<ToolExecutionIdentity, "runId" | "toolCallId">
  ): ((cause: unknown) => ToolExecutionStoreError) =>
  (cause) =>
    toolError(operation, reason, message, identity, cause)

export const preserveToolError =
  (
    operation: ToolOperation,
    identity?: Pick<ToolExecutionIdentity, "runId" | "toolCallId">,
    message = `Could not ${operation} tool execution`
  ): ((cause: unknown) => ToolExecutionStoreError) =>
  (cause: unknown): ToolExecutionStoreError =>
    cause instanceof ToolExecutionStoreError
      ? cause
      : toolError(operation, "storage", message, identity, cause)

export const decodeIdentity = Effect.fn("SqliteToolExecutionStore.decodeIdentity")(function* (
  identity: ToolExecutionIdentity,
  op: ToolOperation
) {
  return yield* Schema.decodeUnknownEffect(ToolExecutionIdentitySchema)(identity, {
    onExcessProperty: "error"
  }).pipe(Effect.mapError(mapToolError(op, "invalid", "Invalid tool execution identity", identity)))
})

export const decodeResult = Effect.fn("SqliteToolExecutionStore.decodeResult")(function* (
  result: ToolResult,
  op: ToolOperation,
  id: Pick<ToolExecutionIdentity, "runId" | "toolCallId">
) {
  return yield* Schema.decodeUnknownEffect(PersistedToolResultSchema)(result, {
    onExcessProperty: "error"
  }).pipe(Effect.mapError(mapToolError(op, "invalid", "Tool result must be JSON-safe", id)))
})

export const loadRow = Effect.fn("SqliteToolExecutionStore.loadRow")(function* (
  sql: SqlClient.SqlClient,
  id: ValidToolExecutionIdentity,
  op: ToolOperation
) {
  const [row] = yield* sql<ToolCallRow>`
    SELECT session_id, tool_name, arguments_json, changes_state, status, result_json
    FROM tool_calls WHERE run_id = ${id.runId} AND tool_call_id = ${id.toolCallId} LIMIT 1`.pipe(
    Effect.mapError(mapToolError(op, "storage", "Could not read tool execution", id))
  )
  return row ?? null
})

const isToolStatus = (status: string): status is ToolStatus =>
  (TOOL_STATUSES as readonly string[]).includes(status)

export const validateRowIdentity = Effect.fn("SqliteToolExecutionStore.validateRowIdentity")(
  function* (row: ToolCallRow, id: ValidToolExecutionIdentity, op: ToolOperation) {
    if (
      row.session_id !== id.sessionId ||
      row.tool_name !== id.toolName ||
      row.changes_state !== Number(id.changesState)
    )
      return yield* toolError(
        op,
        "conflict",
        "Tool execution identity does not match its durable record",
        id
      )
    const storedArgs = yield* decodeJson(JsonObjectSchema, row.arguments_json).pipe(
      Effect.mapError(mapToolError(op, "corrupt", "Stored tool arguments are corrupt", id))
    )
    if (
      !argumentsEquivalent(
        canonicalToolArguments(id.toolName, storedArgs),
        canonicalToolArguments(id.toolName, id.arguments)
      )
    )
      return yield* toolError(op, "conflict", "Tool arguments do not match the durable record", id)
    if (!isToolStatus(row.status))
      return yield* toolError(op, "corrupt", "Stored tool status is invalid", id)
    return row.status
  }
)

export const decodeStoredResult = Effect.fn("SqliteToolExecutionStore.decodeStoredResult")(
  function* (row: ToolCallRow, id: ValidToolExecutionIdentity, op: ToolOperation) {
    if (row.result_json === null)
      return yield* toolError(op, "corrupt", "Stored tool result is missing", id)
    return yield* loadFullResult(row.result_json).pipe(
      Effect.mapError((cause) =>
        toolError(
          op,
          cause.reason === STORED_TOOL_RESULT_REASON.corrupt
            ? TOOL_STORE_FAILURE.corrupt
            : TOOL_STORE_FAILURE.storage,
          cause.message,
          id,
          cause
        )
      )
    )
  }
)

export const requireRow = Effect.fn("SqliteToolExecutionStore.requireRow")(function* (
  sql: SqlClient.SqlClient,
  id: ValidToolExecutionIdentity,
  op: ToolOperation
) {
  const row = yield* loadRow(sql, id, op)
  if (row === null) return yield* toolError(op, "not_found", "Tool execution was not started", id)
  return { row, status: yield* validateRowIdentity(row, id, op) }
})

export const decodePendingConnection = Effect.fn(
  "SqliteToolExecutionStore.decodePendingConnection"
)(function* (row: ApprovalRow, op: "pending_connections" | "resolve") {
  const id = { runId: row.run_id, toolCallId: row.tool_call_id }
  const payload = yield* decodeJson(JsonObjectSchema, row.payload_json).pipe(
    Effect.mapError(mapToolError(op, "corrupt", "Stored tool approval payload is corrupt", id))
  )
  if (!isConnectionRequiredData(payload.approval_data)) return null
  const data = yield* Schema.decodeUnknownEffect(ConnectionRequiredDataSchema)(
    payload.approval_data,
    { onExcessProperty: "error" }
  ).pipe(
    Effect.mapError(mapToolError(op, "corrupt", "Stored connection recovery data is corrupt", id))
  )
  return pendingConnectionDecision(
    { runId: row.run_id, sessionId: row.session_id, toolCallId: row.tool_call_id },
    data,
    row.source ?? "run"
  )
})

export const loadApprovalRow = Effect.fn("SqliteToolExecutionStore.loadApprovalRow")(function* (
  sql: SqlClient.SqlClient,
  runId: string,
  toolCallId: string,
  op: ToolOperation
) {
  const [row] = yield* sql<ApprovalRow>`
    SELECT run_id, session_id, tool_call_id, tool_name, action, scope,
           preview, diff, status, requested_at, resolved_at, expires_at,
           result_feedback, kind, payload_json, resolution_json
    FROM pending_approvals
    WHERE run_id = ${runId} AND tool_call_id = ${toolCallId} AND delivery_mode = 'pause'
    LIMIT 1`.pipe(
    Effect.mapError(
      mapToolError(op, "storage", "Could not read tool approval", { runId, toolCallId })
    )
  )
  return row ?? null
})
