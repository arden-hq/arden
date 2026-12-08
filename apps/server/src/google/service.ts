import { parseJsonBody } from "@arden-hq/protocol/common"
import {
  accountReadyFor,
  GOOGLE_AUTHORIZATION_STATUS,
  GOOGLE_GRANTS,
  sameGoogleClient,
  type GoogleAccount,
  type GoogleAccountListResponse,
  type GoogleClientConfigured,
  type GoogleDisconnectReceipt,
  type GoogleGrant,
  type GoogleOAuthClient,
  type GoogleOAuthStartResponse,
  type GoogleServiceId
} from "@arden-hq/protocol/google"
import { formatBytes } from "@arden-hq/std/count"
import {
  backoffDelayMs,
  parseRetryAfter,
  retryAfterHints,
  retryableStatus
} from "@arden-hq/std/retry"
import { sleep } from "@arden-hq/std/sleep"
import { Context, Effect, Layer, Option, Schema } from "effect"

import type { CredentialVault } from "../credentials/vault.js"
import { currentMillis } from "../runtime/clock.js"
import { createGoogleClientConfiguration } from "./client-configuration.js"
import {
  GOOGLE_API_ERROR_REASON,
  GOOGLE_CONNECTION_REASON,
  googleAuthorizationError,
  GoogleConnectionError,
  googleError,
  wrapGoogleError,
  type GoogleConnectionDiagnostic
} from "./errors.js"
import {
  DEFAULT_GOOGLE_ENDPOINTS,
  GOOGLE_SCOPES,
  makeGoogleAccountStore,
  makeGoogleOAuth,
  publicAccount,
  publicAccounts,
  verifyGoogleUser,
  type GoogleEndpoints
} from "./oauth.js"

export type { GoogleOAuthClient } from "@arden-hq/protocol/google"

interface GoogleAccountAccess {
  readonly allowedAccountIds: () => Promise<ReadonlyArray<string> | null>
}
interface GoogleApiRequest {
  readonly service: GoogleServiceId
  readonly url: string
  readonly init?: RequestInit | undefined
  readonly accountRef?: string | undefined
  readonly access?: GoogleAccountAccess | undefined
  readonly response?: { readonly kind: "binary"; readonly maxBytes: number }
}
export interface GoogleServiceOptions {
  readonly vault?: CredentialVault | undefined
  readonly oauthClient?: GoogleOAuthClient | undefined
  readonly endpoints?: Partial<GoogleEndpoints>
  readonly now?: () => number
  readonly random?: () => number
  readonly retrySleep?: (delayMs: number, signal: AbortSignal | undefined) => Promise<void>
}
export interface GoogleConnectionsShape {
  readonly cancelOAuth: () => Effect.Effect<{ readonly status: "cancelled" }, GoogleConnectionError>
  readonly prepareClientReplacement: (disconnectAccounts: boolean) => Effect.Effect<
    | { readonly status: "ready" }
    | {
        readonly status: "blocked"
        readonly reason: "accounts_connected" | "authorization_pending"
      },
    GoogleConnectionError
  >
  readonly configureClient: (
    client: GoogleOAuthClient
  ) => Effect.Effect<GoogleClientConfigured, GoogleConnectionError>
  readonly list: () => Effect.Effect<GoogleAccountListResponse, GoogleConnectionError>
  readonly accounts: () => ReadonlyArray<GoogleAccount>
  readonly startOAuth: (
    service: GoogleServiceId
  ) => Effect.Effect<GoogleOAuthStartResponse, GoogleConnectionError>
  readonly startGrantOAuth: (
    grant: GoogleGrant,
    accountId: string
  ) => Effect.Effect<GoogleOAuthStartResponse, GoogleConnectionError>
  readonly disconnect: (
    service: GoogleServiceId,
    accountId: string
  ) => Effect.Effect<GoogleDisconnectReceipt, GoogleConnectionError>
  readonly accessToken: (input: {
    readonly service: GoogleServiceId
    readonly accountRef?: string
    readonly forceRefresh?: boolean
  }) => Effect.Effect<
    { readonly account: GoogleAccount; readonly token: string },
    GoogleConnectionError
  >
  readonly verify: (
    service: GoogleServiceId,
    accountRef?: string
  ) => Effect.Effect<GoogleAccount, GoogleConnectionError>
  readonly request: (
    request: GoogleApiRequest
  ) => Effect.Effect<
    { readonly account: GoogleAccount; readonly value: unknown },
    GoogleConnectionError
  >
  readonly onConnected?: (listener: (service: GoogleServiceId) => void) => () => void
  readonly close: () => Promise<void>
}

const ACCESS_TOKEN_SKEW_MS = 60_000
const DEFAULT_GOOGLE_REQUEST_TIMEOUT_MS = 15_000
const GOOGLE_API_MAX_ATTEMPTS = 3
const GOOGLE_RETRY_MAX_DELAY_MS = 5_000
const BACKOFF = { initialMs: 250, maxMs: GOOGLE_RETRY_MAX_DELAY_MS, jitter: 0.25 }
const RETRY_SAFE_METHODS = new Set(["GET", "HEAD"])
const RATE_LIMIT_REASONS = new Set([
  "dailyLimitExceeded",
  "quotaExceeded",
  "rateLimitExceeded",
  "sharingRateLimitExceeded",
  "userRateLimitExceeded"
])
const RETRYABLE_RATE_LIMIT_REASONS = new Set([
  "rateLimitExceeded",
  "sharingRateLimitExceeded",
  "userRateLimitExceeded"
])
const decodeApiErrorResponse = Schema.decodeUnknownOption(
  Schema.Struct({
    error: Schema.Struct({
      errors: Schema.optionalKey(Schema.Array(Schema.Struct({ reason: Schema.String })))
    })
  })
)

type HttpDiagnostic = Extract<GoogleConnectionDiagnostic, { readonly kind: "http" }>

const googleApiDiagnostic = (
  response: Response,
  value: unknown,
  now: number,
  safeToRetry: boolean
): HttpDiagnostic => {
  const reasons =
    Option.getOrUndefined(decodeApiErrorResponse(value))?.error.errors?.map((e) => e.reason) ?? []
  const retryableRateLimit =
    response.status === 403 && reasons.some((r) => RETRYABLE_RATE_LIMIT_REASONS.has(r))
  let reason: HttpDiagnostic["reason"] = response.status >= 500 ? "provider" : "request"
  if (response.status === 429) reason = "rate_limit"
  else if (response.status === 401) reason = "auth"
  else if (response.status === 403)
    reason = reasons.some((r) => RATE_LIMIT_REASONS.has(r)) ? "rate_limit" : "auth"
  return {
    kind: "http",
    status: response.status,
    reason,
    retryAfterMs: parseRetryAfter(retryAfterHints(response.headers), now),
    retryable: safeToRetry && (retryableStatus(response.status) || retryableRateLimit)
  }
}

const googleApiErrorMessage = ({ reason, status, retryAfterMs }: HttpDiagnostic): string => {
  const retry = retryAfterMs === undefined ? "" : ` Retry after ${retryAfterMs} ms.`
  switch (reason) {
    case "auth":
      return `Google authorization does not permit this operation (HTTP ${status}).`
    case "rate_limit":
      return `Google API rate limit exceeded (HTTP ${status}).${retry}`
    case "provider":
      return `Google API is temporarily unavailable (HTTP ${status}).${retry}`
    case "request":
      return `Google API rejected the request (HTTP ${status}).`
  }
}

const googleBinaryResponse = async (response: Response, maxBytes: number): Promise<Uint8Array> => {
  const tooLarge = () => new Error(`The Google file exceeds ${formatBytes(maxBytes)}.`)
  const declared = Number(response.headers.get("content-length"))
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel()
    throw tooLarge()
  }
  if (response.body === null) return new Uint8Array()
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let length = 0
  try {
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) break
      length += chunk.value.byteLength
      if (length > maxBytes) {
        await reader.cancel()
        throw tooLarge()
      }
      chunks.push(chunk.value)
    }
  } finally {
    reader.releaseLock()
  }
  return new Uint8Array(Buffer.concat(chunks, length))
}

export class GoogleConnections extends Context.Service<GoogleConnections, GoogleConnectionsShape>()(
  "@arden-hq/server/google/GoogleConnections"
) {}

const makeGoogleConnections = (options: GoogleServiceOptions): GoogleConnectionsShape => {
  const clientConfiguration = createGoogleClientConfiguration({
    vault: options.vault,
    seed: options.oauthClient
  })
  const fetcher = globalThis.fetch
  const endpoints: GoogleEndpoints = { ...DEFAULT_GOOGLE_ENDPOINTS, ...options.endpoints }
  const now = options.now ?? currentMillis
  const random = options.random ?? Math.random
  const retrySleep =
    options.retrySleep ?? ((ms: number, signal: AbortSignal | undefined) => sleep(ms, signal))
  const store = makeGoogleAccountStore(options.vault)
  const connectedListeners = new Set<(service: GoogleServiceId) => void>()
  const oauth = makeGoogleOAuth({
    store,
    clientConfiguration,
    fetcher,
    endpoints,
    now,
    onConnected: (service) => {
      for (const listener of connectedListeners) {
        try {
          listener(service)
        } catch {}
      }
    }
  })

  const accessToken = async ({
    service,
    accountRef,
    forceRefresh = false,
    access
  }: {
    readonly service: GoogleServiceId
    readonly accountRef?: string | undefined
    readonly forceRefresh?: boolean
    readonly access?: GoogleAccountAccess | undefined
  }): Promise<{ readonly account: GoogleAccount; readonly token: string }> => {
    const state = await store.serial(store.read)
    const allowedIds = access === undefined ? null : await access.allowedAccountIds()
    const permitted = state.accounts.filter((account) => {
      const matches =
        accountRef === undefined ||
        account.id === accountRef ||
        account.email.toLowerCase() === accountRef.toLowerCase()
      return matches && (allowedIds === null || allowedIds.includes(account.id))
    })
    if (allowedIds !== null && permitted.length === 0)
      throw googleError(
        "access_denied",
        "This Run does not have access to that Google account and service"
      )
    const candidates = permitted.filter((account) => accountReadyFor(account, service))
    if (candidates.length === 0)
      throw googleError("auth_required", `No ${service} account is connected`)
    if (candidates.length > 1)
      throw googleError(
        "not_found",
        `Choose an account: ${candidates.map((item) => item.email).join(", ")}`
      )
    const account = candidates[0]
    if (account === undefined) throw googleError("auth_required", "Google account is unavailable")
    const authorization = account.authorizations.find((item) => item.service === service)
    if (authorization === undefined)
      throw googleError("auth_required", `No ${service} account is connected`)
    const active =
      forceRefresh || authorization.token.expiresAt <= now() + ACCESS_TOKEN_SKEW_MS
        ? await oauth.refresh(account, authorization)
        : authorization
    return { account: publicAccount(account), token: active.token.accessToken }
  }

  const apiRequest = async ({
    service,
    url,
    init = {},
    accountRef,
    access,
    response: responseMode
  }: GoogleApiRequest): Promise<{ readonly account: GoogleAccount; readonly value: unknown }> => {
    const signal = init.signal ?? undefined
    const safeToRetry = RETRY_SAFE_METHODS.has((init.method ?? "GET").toUpperCase())
    const waitForRetry = (attempt: number, retryAfterMs: number | undefined) =>
      retrySleep(retryAfterMs ?? backoffDelayMs(BACKOFF, attempt, random()), signal)

    const execute = async (
      forceRefresh: boolean,
      attempt: number
    ): Promise<{ readonly account: GoogleAccount; readonly value: unknown }> => {
      const credential = await accessToken({ service, accountRef, forceRefresh, access })
      const allowedIds = access === undefined ? null : await access.allowedAccountIds()
      if (allowedIds !== null && !allowedIds.includes(credential.account.id))
        throw googleError(
          "access_denied",
          "This Run no longer has access to that Google account and service"
        )
      let response: Response
      try {
        const headers = new Headers(init.headers)
        headers.set("authorization", `Bearer ${credential.token}`)
        const timeout = AbortSignal.timeout(DEFAULT_GOOGLE_REQUEST_TIMEOUT_MS)
        const attemptSignal = signal === undefined ? timeout : AbortSignal.any([signal, timeout])
        response = await fetcher(url, { ...init, headers, signal: attemptSignal })
      } catch (cause) {
        if (signal?.aborted === true) throw cause
        const error = googleError("provider", "Google API could not be reached.", {
          cause,
          diagnostic: { kind: "transport", retryable: safeToRetry }
        })
        if (!safeToRetry || attempt >= GOOGLE_API_MAX_ATTEMPTS) throw error
        await waitForRetry(attempt, undefined)
        return execute(forceRefresh, attempt + 1)
      }
      if (response.status === 401 && !forceRefresh) return execute(true, attempt)
      let value: unknown = null
      if (response.status !== 204) {
        try {
          value =
            response.ok && responseMode?.kind === "binary"
              ? await googleBinaryResponse(response, responseMode.maxBytes)
              : await parseJsonBody(response)
        } catch (cause) {
          if (signal?.aborted === true) throw cause
          if (response.ok) {
            throw googleError(
              "invalid_response",
              responseMode?.kind === "binary" && cause instanceof Error
                ? cause.message
                : "Google API returned invalid data",
              {
                cause,
                diagnostic: {
                  kind: "http",
                  status: response.status,
                  reason: "provider",
                  retryAfterMs: undefined,
                  retryable: false
                }
              }
            )
          }
        }
      }
      if (!response.ok) {
        if (response.status === 401) await store.markNeedsAuth(credential.account.id, service)
        const diagnostic = googleApiDiagnostic(response, value, now(), safeToRetry)
        const error = googleError(
          diagnostic.reason === GOOGLE_API_ERROR_REASON.auth
            ? GOOGLE_CONNECTION_REASON.authRequired
            : GOOGLE_CONNECTION_REASON.provider,
          googleApiErrorMessage(diagnostic),
          { diagnostic }
        )
        if (
          !safeToRetry ||
          !diagnostic.retryable ||
          attempt >= GOOGLE_API_MAX_ATTEMPTS ||
          (diagnostic.retryAfterMs ?? 0) > GOOGLE_RETRY_MAX_DELAY_MS
        ) {
          throw error
        }
        await waitForRetry(attempt, diagnostic.retryAfterMs)
        return execute(forceRefresh, attempt + 1)
      }
      return { account: credential.account, value }
    }
    return execute(false, 1)
  }

  const verify = async (service: GoogleServiceId, accountRef?: string): Promise<GoogleAccount> => {
    if ((await clientConfiguration.read()) === undefined)
      throw googleError("not_configured", "Set up your Google client in Settings → Connections")
    await accessToken({ service, accountRef, forceRefresh: true })
    const verified = await apiRequest({ service, url: endpoints.userInfo, accountRef })
    verifyGoogleUser(verified.value, verified.account)
    const account = (await store.serial(store.read)).accounts.find(
      (candidate) => candidate.id === verified.account.id
    )
    const authorization = account?.authorizations.find((item) => item.service === service)
    if (
      account === undefined ||
      authorization === undefined ||
      authorization.status !== GOOGLE_AUTHORIZATION_STATUS.ready ||
      GOOGLE_SCOPES[service].some((scope) => !authorization.scopes.includes(scope))
    )
      throw googleError("auth_required", "Google authorization is missing permissions")
    return publicAccount(account)
  }

  const attempt = <A>(
    fn: (signal: AbortSignal) => Promise<A>,
    onError: (cause: unknown) => GoogleConnectionError = googleAuthorizationError
  ) => Effect.tryPromise({ try: fn, catch: onError })

  const serialAttempt = <A>(
    fn: () => Promise<A>,
    onError: (cause: unknown) => GoogleConnectionError = googleAuthorizationError
  ) => attempt(() => store.serial(fn), onError)

  return {
    cancelOAuth: () =>
      attempt(async () => {
        await oauth.close()
        return { status: "cancelled" } as const
      }),
    prepareClientReplacement: (disconnectAccounts) =>
      attempt(async () => {
        await oauth.close()
        return store.serial(async () => {
          if (oauth.hasPending())
            return { status: "blocked", reason: "authorization_pending" } as const
          const state = await store.read()
          if (state.accounts.length > 0 && !disconnectAccounts)
            return { status: "blocked", reason: "accounts_connected" } as const
          if (state.accounts.length > 0) await store.write({ version: 1, accounts: [] })
          return { status: "ready" } as const
        })
      }),
    configureClient: (client) =>
      serialAttempt(
        async (): Promise<GoogleClientConfigured> => {
          const current = await clientConfiguration.read()
          if (current !== undefined && sameGoogleClient(current, client))
            return { status: "configured" }
          if (oauth.hasPending()) return { status: "blocked", reason: "authorization_pending" }
          if ((await store.read()).accounts.length > 0)
            return { status: "blocked", reason: "accounts_connected" }
          await clientConfiguration.write(client)
          return { status: "configured" }
        },
        () => googleError("storage", "The client file couldn’t be saved. Try again.")
      ),
    accounts: store.snapshot,
    list: () =>
      attempt(
        async () => ({
          pendingOAuth: oauth.pendingServices(),
          oauthConfigured: (await store.serial(() => clientConfiguration.read())) !== undefined,
          accounts: store.mirrored()
            ? store.snapshot()
            : publicAccounts(await store.serial(store.read))
        }),
        wrapGoogleError("storage", "Google accounts could not be read")
      ),
    startOAuth: (service) =>
      serialAttempt(
        () => oauth.startOAuth(service),
        wrapGoogleError("provider", "Google sign-in could not start")
      ),
    startGrantOAuth: (grant, id) =>
      serialAttempt(
        async () => {
          const { service, request } = GOOGLE_GRANTS[grant]
          const account = (await store.read()).accounts.find(
            (candidate) =>
              candidate.id === id &&
              candidate.authorizations.some((item) => item.service === service)
          )
          if (account === undefined)
            throw googleError("not_found", "Google account authorization was not found")
          return oauth.startOAuth(service, {
            accountId: account.id,
            email: account.email,
            scopes: [request]
          })
        },
        wrapGoogleError("provider", "Google sign-in could not start")
      ),
    disconnect: (service, id) =>
      serialAttempt(
        async () => {
          const state = await store.read()
          const account = state.accounts.find((candidate) => candidate.id === id)
          if (
            account === undefined ||
            !account.authorizations.some((item) => item.service === service)
          )
            throw googleError("not_found", "Google account authorization was not found")
          const authorizations = account.authorizations.filter((item) => item.service !== service)
          await store.write({
            version: 1,
            accounts:
              authorizations.length === 0
                ? state.accounts.filter((candidate) => candidate.id !== id)
                : state.accounts.map((candidate) =>
                    candidate.id === id ? { ...candidate, authorizations } : candidate
                  )
          })
          return { status: "removed", service, accountId: id } as const
        },
        wrapGoogleError("storage", "Google authorization could not be removed")
      ),
    accessToken: (input) => attempt(() => accessToken(input)),
    verify: (service, accountRef) => attempt(() => verify(service, accountRef)),
    request: (request) =>
      attempt(
        (signal) =>
          apiRequest({
            ...request,
            init: {
              ...request.init,
              signal: request.init?.signal ? AbortSignal.any([signal, request.init.signal]) : signal
            }
          }),
        wrapGoogleError("provider", "Google API request failed")
      ),
    onConnected: (listener) => {
      connectedListeners.add(listener)
      return () => connectedListeners.delete(listener)
    },
    close: oauth.close
  }
}

export const googleConnectionsLayer = (
  options: GoogleServiceOptions
): Layer.Layer<GoogleConnections> =>
  Layer.effect(
    GoogleConnections,
    Effect.acquireRelease(
      Effect.sync(() => makeGoogleConnections(options)).pipe(
        Effect.tap((service) =>
          service
            .list()
            .pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("Google account snapshot could not be primed", { cause })
              )
            )
        )
      ),
      (service) => Effect.promise(() => service.close())
    )
  )
