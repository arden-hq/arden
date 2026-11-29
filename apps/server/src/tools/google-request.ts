import { type PauseRequested, type ToolExecutionError } from "@arden-hq/loop"
import {
  GOOGLE_SERVICE_ID,
  type GoogleAccount,
  type GoogleServiceId
} from "@arden-hq/protocol/google"
import { Effect, Option, Schema } from "effect"

import type { CallEffects } from "../execution/tool-effect.js"
import {
  GOOGLE_API_ERROR_REASON,
  GOOGLE_CONNECTION_REASON,
  GOOGLE_DIAGNOSTIC,
  type GoogleConnectionError
} from "../google/errors.js"
import { GOOGLE_SERVICE_NAMES, googleConnectionPause } from "../google/recovery.js"
import type { ServerToolMetadataInput } from "./define.js"
import { decodeOpaque } from "../lib/opaque-ref.js"
import type { GoogleToolConnections } from "./google-accounts.js"
import { toolOutcomeError, toolRefusal } from "./tool-failure.js"
import { opt, readToolMeta, runEffect, writeToolMeta } from "./tool-kit.js"

export const MAX_FOUND_SOURCES = 50
export const optS = opt(Schema.String)
export const optB = opt(Schema.Boolean)

export const decodeGooglePageRef = <S extends Schema.Top & { readonly DecodingServices: never }>(
  schema: S,
  value: string | undefined,
  invalidMessage: string,
  matches: (decoded: S["Type"]) => boolean
): S["Type"] | undefined => {
  if (value === undefined) return undefined
  const decoded = Option.getOrUndefined(decodeOpaque(schema, value))
  if (decoded === undefined || !matches(decoded))
    throw toolRefusal(invalidMessage, "Invalid page reference")
  return decoded
}

const SERVICE_PERMISSION: Readonly<Record<GoogleServiceId, string>> = {
  gmail: "email",
  calendar: "calendar",
  google_drive: "google_drive"
}

export const googleReadMeta = (
  service: GoogleServiceId,
  display_name: string,
  approval_preview: string,
  extra?: Partial<ServerToolMetadataInput>
): ServerToolMetadataInput =>
  readToolMeta({
    display_name,
    approval_preview,
    source: service,
    policy_scope: "external",
    permissions: [SERVICE_PERMISSION[service]],
    ...extra
  })

export const googleWriteMeta = (
  service: GoogleServiceId,
  display_name: string,
  approval_preview: string,
  extra: Partial<ServerToolMetadataInput> & {
    readonly destructive: boolean
    readonly effect?: ServerToolMetadataInput["effect"]
  }
): ServerToolMetadataInput =>
  writeToolMeta({
    display_name,
    approval_preview,
    source: service,
    effect: extra.effect ?? "external",
    default_approval: "ask",
    policy_scope: "external",
    permissions: [SERVICE_PERMISSION[service]],
    idempotent: false,
    ...extra
  })

export const jsonInit = (
  method: string,
  body: unknown,
  headers?: Readonly<Record<string, string>>
): RequestInit => ({
  method,
  headers: { "content-type": "application/json", ...headers },
  body: JSON.stringify(body)
})

export const urlWith = (
  base: string | URL,
  params: Readonly<Record<string, string | ReadonlyArray<string> | undefined>>
): string => {
  const url = base instanceof URL ? new URL(base.href) : new URL(base)
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined) continue
    if (Array.isArray(value)) {
      for (const item of value) url.searchParams.append(key, item)
    } else {
      url.searchParams.set(key, value as string)
    }
  }
  return url.href
}

export type GoogleClientCall = (
  url: string,
  accountRef: string | undefined,
  signal: AbortSignal,
  options?: {
    readonly init?: RequestInit
    readonly effects?: CallEffects
    readonly response?: { readonly kind: "binary"; readonly maxBytes: number }
  }
) => Promise<{ readonly account: GoogleAccount; readonly value: unknown }>

export const makeGoogleClient =
  (google: GoogleToolConnections, service: GoogleServiceId): GoogleClientCall =>
  (url, accountRef, signal, options) =>
    googleCall({ google, service, url, accountRef, signal, ...options })

export const googleCall = async ({
  google,
  service,
  url,
  init = {},
  accountRef,
  signal,
  effects,
  response
}: {
  readonly google: GoogleToolConnections
  readonly service: GoogleServiceId
  readonly url: string
  readonly init?: RequestInit
  readonly accountRef: string | undefined
  readonly signal: AbortSignal
  readonly effects?: CallEffects
  readonly response?: { readonly kind: "binary"; readonly maxBytes: number }
}): Promise<{ readonly account: GoogleAccount; readonly value: unknown }> =>
  runEffect(
    google
      .request({
        service,
        url,
        init: { ...init, signal },
        accountRef,
        ...(response === undefined ? {} : { response })
      })
      .pipe(
        Effect.tap(() => Effect.sync(() => effects?.applied())),
        Effect.tapError((error) => Effect.sync(() => recordGoogleAnswer(effects, error))),
        Effect.mapError((error) => googleToolFailure(error, service, accountRef))
      ),
    signal
  )

export const recordGoogleAnswer = (
  effects: CallEffects | undefined,
  error: GoogleConnectionError
): void => {
  if (effects === undefined) return
  const provider = error.reason === GOOGLE_CONNECTION_REASON.provider
  if (provider && error.diagnostic.kind === GOOGLE_DIAGNOSTIC.http) return effects.failed()
  if (
    (provider && error.diagnostic.kind === GOOGLE_DIAGNOSTIC.transport) ||
    error.reason === GOOGLE_CONNECTION_REASON.invalidResponse
  ) {
    return effects.sent()
  }
}

export const decodeGoogle = <S extends Schema.ConstraintDecoder<unknown>>(
  schema: S,
  { service, label }: { readonly service: GoogleServiceId; readonly label: string }
): ((value: unknown) => S["Type"]) => {
  const decode = Schema.decodeUnknownOption(schema)
  const names = GOOGLE_SERVICE_NAMES[service]
  return (value) =>
    Option.getOrThrowWith(decode(value), () =>
      toolRefusal(
        `${names.label} returned an invalid ${label}.`,
        `Invalid ${names.failure} response`
      )
    )
}

export const googleToolFailure = (
  error: GoogleConnectionError,
  service: GoogleServiceId,
  accountRef: string | undefined
): ToolExecutionError | PauseRequested => {
  if (
    service === GOOGLE_SERVICE_ID.calendar &&
    error.diagnostic.kind === GOOGLE_DIAGNOSTIC.http &&
    error.diagnostic.status === 412
  ) {
    return toolRefusal(
      "This Calendar event changed before the update reached Google. Read the event and request approval again; the update was not applied.",
      "Calendar event changed"
    )
  }
  const pause = googleConnectionPause(error, service, accountRef)
  if (pause !== undefined) return pause
  const names = GOOGLE_SERVICE_NAMES[service]
  const failure = (preview: string, retryable = false): ToolExecutionError =>
    toolOutcomeError(error.message, preview, retryable)
  switch (error.reason) {
    case GOOGLE_CONNECTION_REASON.authRequired:
    case GOOGLE_CONNECTION_REASON.notConfigured:
      return failure(`Connect ${names.label}`)
    case GOOGLE_CONNECTION_REASON.accessDenied:
      return failure("Account access denied")
    case GOOGLE_CONNECTION_REASON.notFound:
      return failure(`Choose a ${names.account} account`)
    case GOOGLE_CONNECTION_REASON.provider:
      switch (error.diagnostic.kind) {
        case GOOGLE_DIAGNOSTIC.local:
          return failure(`${names.failure} unavailable`, true)
        case GOOGLE_DIAGNOSTIC.transport:
          return failure(`${names.failure} network unavailable`, error.diagnostic.retryable)
        case GOOGLE_DIAGNOSTIC.http:
          switch (error.diagnostic.reason) {
            case GOOGLE_API_ERROR_REASON.rateLimit:
              return failure(`${names.failure} rate limited`, error.diagnostic.retryable)
            case GOOGLE_API_ERROR_REASON.provider:
              return failure(`${names.failure} temporarily unavailable`, error.diagnostic.retryable)
            case GOOGLE_API_ERROR_REASON.auth:
            case GOOGLE_API_ERROR_REASON.request:
              return failure(`${names.failure} request rejected`)
          }
      }
    case GOOGLE_CONNECTION_REASON.invalidResponse:
      return failure(`Invalid ${names.failure} response`)
    case GOOGLE_CONNECTION_REASON.storage:
      return failure(`${names.account} credentials unavailable`, true)
  }
}
