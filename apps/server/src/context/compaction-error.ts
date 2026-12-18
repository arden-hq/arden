import { Schema } from "effect"
import type { ContextCompactionStoreError } from "../persistence/compaction/store.js"
import { STORE_REASON } from "../persistence/errors.js"
import type { ChatEventStoreError } from "../persistence/events/store.js"
import type { ModelStoreError } from "../persistence/models/store.js"

export const CONTEXT_COMPACTION_FAILURE = {
  invalid: "invalid",
  notFound: "not_found",
  conflict: "conflict",
  unavailable: "unavailable",
  provider: "provider",
  storage: "storage"
} as const

export type CompactionOperation = "manual" | "automatic" | "idle"

export class ContextCompactionError extends Schema.TaggedError<ContextCompactionError>()(
  "ContextCompactionError",
  {
    operation: Schema.Literals(["manual", "automatic", "idle"]),
    reason: Schema.Literals(Object.values(CONTEXT_COMPACTION_FAILURE)),
    message: Schema.String,
    sessionId: Schema.optionalKey(Schema.NonEmptyString),
    runId: Schema.optionalKey(Schema.NonEmptyString),
    cause: Schema.optionalKey(Schema.Defect())
  }
) {}

export const compactionError = (
  operation: CompactionOperation,
  reason: ContextCompactionError["reason"],
  message: string,
  input?: { readonly sessionId?: string; readonly runId?: string; readonly cause?: unknown }
): ContextCompactionError =>
  new ContextCompactionError({
    operation,
    reason,
    message,
    ...(input?.sessionId === undefined ? {} : { sessionId: input.sessionId }),
    ...(input?.runId === undefined ? {} : { runId: input.runId }),
    ...(input?.cause === undefined ? {} : { cause: input.cause })
  })

export const mapCompactionError = (
  operation: CompactionOperation,
  sessionId: string | undefined,
  runId: string | undefined,
  cause: ContextCompactionStoreError | ModelStoreError | ChatEventStoreError
): ContextCompactionError => {
  let reason: ContextCompactionError["reason"] = "storage"
  if (cause._tag === "ContextCompactionStoreError") {
    reason = cause.reason === STORE_REASON.corrupt ? STORE_REASON.storage : cause.reason
  } else if (cause._tag === "ModelStoreError") {
    reason =
      cause.reason === STORE_REASON.unavailable || cause.reason === STORE_REASON.storage
        ? cause.reason
        : STORE_REASON.invalid
  }
  return compactionError(operation, reason, cause.message, {
    ...(cause._tag === "ContextCompactionStoreError"
      ? {
          ...(cause.sessionId === undefined ? {} : { sessionId: cause.sessionId }),
          ...(cause.runId === undefined ? {} : { runId: cause.runId })
        }
      : {
          ...(sessionId === undefined ? {} : { sessionId }),
          ...(runId === undefined ? {} : { runId })
        }),
    cause
  })
}
