import { Effect, Predicate, Schema } from "effect"
import { HttpServerResponse } from "effect/unstable/http"
import {
  STRUCTURED_COMPLETION_FAILURE,
  type StructuredCompletionError
} from "../models/structured-completion.js"
import { SpaceStoreError } from "../persistence/spaces/store.js"
import { STORE_REASON, type StoreReason } from "../persistence/errors.js"
import { SessionStoreError } from "../persistence/sessions/store.js"
import { ModelStoreError } from "../persistence/models/store.js"
import { WIKI_ERROR_REASON, type WikiError } from "../wiki/errors.js"

const STORE_REASONS: ReadonlySet<string> = new Set(Object.values(STORE_REASON))

export const isStoreReason = (value: unknown): value is StoreReason =>
  Predicate.isString(value) && STORE_REASONS.has(value)

export class HttpReplyError extends Schema.Error<HttpReplyError>("HttpReplyError")({
  status: Schema.Number,
  body: Schema.optionalKey(Schema.Unknown),
  cause: Schema.optionalKey(Schema.Unknown)
}) {}

export const httpError = (status: number, body?: unknown): HttpReplyError =>
  body === undefined ? new HttpReplyError({ status }) : new HttpReplyError({ status, body })

export const internalError = (cause: unknown): HttpReplyError =>
  new HttpReplyError({ status: 500, cause })

export const badRequest = (): HttpReplyError => httpError(400)
export const forbidden = (): HttpReplyError => httpError(403)
export const notFound = (): HttpReplyError => httpError(404)
export const conflict = (body?: unknown): HttpReplyError => httpError(409, body)
export const unprocessable = (body?: unknown): HttpReplyError => httpError(422, body)
export const serviceUnavailable = (body?: unknown): HttpReplyError => httpError(503, body)

export class StoreConflict extends Schema.Error<StoreConflict>("StoreConflict")({
  detail: Schema.optionalKey(Schema.String)
}) {}

export class StoreInvalid extends Schema.Error<StoreInvalid>("StoreInvalid")({
  detail: Schema.optionalKey(Schema.String)
}) {}

export class OutputSchemaRejected extends Schema.Error<OutputSchemaRejected>(
  "OutputSchemaRejected"
)({ detail: Schema.String }) {}

export class CompletionUnavailable extends Schema.Error<CompletionUnavailable>(
  "CompletionUnavailable"
)({ detail: Schema.String }) {}

export class CompletionInvalidOutput extends Schema.Error<CompletionInvalidOutput>(
  "CompletionInvalidOutput"
)({ detail: Schema.String }) {}

export interface StoreReasonHttp {
  readonly invalid: StoreInvalid
  readonly not_found: HttpReplyError
  readonly conflict: StoreConflict
  readonly corrupt: HttpReplyError
  readonly unavailable: HttpReplyError
  readonly storage: HttpReplyError
}

const statuses: {
  readonly [R in StoreReason]: (detail: string | undefined, source: unknown) => StoreReasonHttp[R]
} = {
  invalid: (detail) => new StoreInvalid(detail === undefined ? {} : { detail }),
  not_found: () => notFound(),
  conflict: (detail) => new StoreConflict(detail === undefined ? {} : { detail }),
  corrupt: (_detail, source) => internalError(source),
  unavailable: () => serviceUnavailable(),
  storage: (_detail, source) => internalError(source)
}

export const storeErrorToHttp = <R extends StoreReason>(error: {
  readonly reason: R
  readonly message: string
}): StoreReasonHttp[R] =>
  statuses[error.reason](ownerWorded(error) ? error.message : undefined, error)

const ownerWorded = (error: object): boolean =>
  error instanceof SessionStoreError ||
  error instanceof SpaceStoreError ||
  error instanceof ModelStoreError

interface StoreFailure<R extends StoreReason = StoreReason> {
  readonly reason: R
  readonly message?: string | undefined
  readonly operation?: string | undefined
  readonly cause?: unknown
}

const SERVER_SIDE_REASONS: ReadonlySet<StoreReason> = new Set([
  STORE_REASON.corrupt,
  STORE_REASON.storage,
  STORE_REASON.unavailable
])

export const logStoreFailure = (error: StoreFailure): Effect.Effect<void> =>
  SERVER_SIDE_REASONS.has(error.reason)
    ? Effect.logError("Store failure answered 5xx").pipe(
        Effect.annotateLogs({
          reason: error.reason,
          operation: error.operation ?? "unknown",
          message: error.message ?? "",
          cause: causeKind(error.cause)
        })
      )
    : Effect.void

export const failInternal = (error: unknown): Effect.Effect<never, HttpReplyError> =>
  Effect.fail(internalError(error))

const causeKind = (cause: unknown): string => {
  if (!Predicate.isObject(cause)) return cause === undefined ? "none" : typeof cause
  if (Predicate.hasProperty(cause, "_tag") && Predicate.isString(cause._tag)) return cause._tag
  return cause instanceof Error ? cause.name : "object"
}

export const wikiErrorToHttp = (
  error: WikiError
):
  | StoreConflict
  | HttpReplyError
  | StoreReasonHttp[Exclude<
      WikiError["reason"],
      typeof WIKI_ERROR_REASON.blocked | typeof WIKI_ERROR_REASON.closed
    >] => {
  if (error.reason === WIKI_ERROR_REASON.closed) return serviceUnavailable()
  return statuses[
    error.reason === WIKI_ERROR_REASON.blocked ? STORE_REASON.conflict : error.reason
  ](error.message, error)
}

export const orNotFound = <A>(value: A | null | undefined): Effect.Effect<A, HttpReplyError> =>
  value === null || value === undefined ? Effect.fail(notFound()) : Effect.succeed(value)

export const completionErrorToHttp = (
  error: StructuredCompletionError
): CompletionUnavailable | CompletionInvalidOutput => {
  switch (error.reason) {
    case STRUCTURED_COMPLETION_FAILURE.unavailable:
    case STRUCTURED_COMPLETION_FAILURE.provider:
      return new CompletionUnavailable({ detail: error.message })
    case STRUCTURED_COMPLETION_FAILURE.invalid_output:
      return new CompletionInvalidOutput({ detail: error.message })
  }
}

const jsonStatus = (status: number, body: unknown): HttpServerResponse.HttpServerResponse =>
  HttpServerResponse.jsonUnsafe(body, { status })

export const failureToResponse = (error: unknown): HttpServerResponse.HttpServerResponse | null => {
  if (HttpServerResponse.isHttpServerResponse(error)) return error
  if (error instanceof HttpReplyError) {
    return error.body === undefined
      ? HttpServerResponse.empty({ status: error.status })
      : jsonStatus(error.status, error.body)
  }
  if (error instanceof StoreConflict) {
    return jsonStatus(409, error.detail === undefined ? {} : { detail: error.detail })
  }
  if (error instanceof StoreInvalid) {
    return jsonStatus(422, error.detail === undefined ? {} : { detail: error.detail })
  }
  if (error instanceof OutputSchemaRejected) return jsonStatus(422, { detail: error.detail })
  if (error instanceof CompletionUnavailable) return jsonStatus(503, { detail: error.detail })
  if (error instanceof CompletionInvalidOutput) return jsonStatus(502, { detail: error.detail })
  return null
}
