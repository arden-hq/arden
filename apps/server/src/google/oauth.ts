import { parseJsonBody } from "@arden-hq/protocol/common"
import { GoogleServiceIdSchema } from "@arden-hq/protocol/effect/google"
import {
  GOOGLE_AUTHORIZATION_STATUS,
  GOOGLE_CLIENT_SECRET,
  type GoogleAccount,
  type GoogleOAuthClient,
  type GoogleOAuthStartResponse,
  type GoogleServiceId
} from "@arden-hq/protocol/google"
import { sha256Base64Url } from "@arden-hq/std/hash"
import { after, type Timer } from "@arden-hq/std/timer"
import { Predicate, Schema } from "effect"
import { randomBytes } from "node:crypto"

import {
  isLoopbackMethod,
  LOOPBACK_PORT,
  listenLoopback,
  type LoopbackListener,
  type LoopbackReply
} from "../connections/loopback-callback.js"
import {
  readSecureDocument,
  writeSecureDocument,
  type CredentialVault,
  type SecureDocumentTarget
} from "../credentials/vault.js"
import { currentMillis, iso } from "../runtime/clock.js"
import type { createGoogleClientConfiguration } from "./client-configuration.js"
import { GOOGLE_CONNECTION_REASON, GoogleConnectionError, googleError } from "./errors.js"

export interface GoogleEndpoints {
  readonly authorization: string
  readonly token: string
  readonly userInfo: string
}

export const DEFAULT_GOOGLE_ENDPOINTS: GoogleEndpoints = {
  authorization: "https://accounts.google.com/o/oauth2/v2/auth",
  token: "https://oauth2.googleapis.com/token",
  userInfo: "https://openidconnect.googleapis.com/v1/userinfo"
}

const IDENTITY_SCOPES = ["https://www.googleapis.com/auth/userinfo.email", "openid"] as const
export const GOOGLE_SCOPES: Readonly<Record<GoogleServiceId, ReadonlyArray<string>>> = {
  gmail: [
    "https://www.googleapis.com/auth/gmail.readonly",
    "https://www.googleapis.com/auth/gmail.send",
    ...IDENTITY_SCOPES
  ],
  calendar: ["https://www.googleapis.com/auth/calendar.events", ...IDENTITY_SCOPES],
  google_drive: [
    "https://www.googleapis.com/auth/documents",
    "https://www.googleapis.com/auth/drive.file",
    "https://www.googleapis.com/auth/drive.metadata.readonly",
    "https://www.googleapis.com/auth/spreadsheets",
    ...IDENTITY_SCOPES
  ]
}

const GOOGLE_ACCOUNTS_TARGET: SecureDocumentTarget = {
  documentKey: "google:accounts",
  binding: "google:v1"
}
const CALLBACK_TIMEOUT_MS = 10 * 60 * 1_000
const opt = Schema.optionalKey
const TokenString = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(65_536))
const EmailString = Schema.String.check(Schema.isMinLength(3), Schema.isMaxLength(320))

const StoredAuthorizationSchema = Schema.Struct({
  service: GoogleServiceIdSchema,
  scopes: Schema.Array(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(512))),
  status: Schema.Literals(Object.values(GOOGLE_AUTHORIZATION_STATUS)),
  token: Schema.Struct({
    accessToken: TokenString,
    refreshToken: opt(TokenString),
    expiresAt: Schema.Number.check(Schema.isFinite()),
    tokenType: Schema.Literal("Bearer")
  })
})
const StoredAccountSchema = Schema.Struct({
  id: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(255),
    Schema.isPattern(/^[A-Za-z0-9_-]+$/)
  ),
  email: EmailString,
  authorizations: Schema.Array(StoredAuthorizationSchema)
})
const StoreSchema = Schema.Struct({
  version: Schema.Literal(1),
  accounts: Schema.Array(StoredAccountSchema)
})
const TokenResponseSchema = Schema.Struct({
  access_token: TokenString,
  expires_in: Schema.Number.check(Schema.isFinite()),
  token_type: Schema.String,
  refresh_token: opt(TokenString),
  id_token: opt(TokenString),
  scope: opt(Schema.String.check(Schema.isMaxLength(32_768)))
})
const UserInfoSchema = Schema.Struct({
  sub: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(512)),
  email: EmailString,
  email_verified: Schema.Boolean
})

const decodeStore = Schema.decodeUnknownSync(StoreSchema)
const decodeTokenResponse = Schema.decodeUnknownSync(TokenResponseSchema)
const decodeUserInfo = Schema.decodeUnknownSync(UserInfoSchema)

type StoredAuthorization = typeof StoredAuthorizationSchema.Type
export type StoredAccount = typeof StoredAccountSchema.Type
export type StoredState = typeof StoreSchema.Type

interface GoogleIncrementalGrant {
  readonly accountId: string
  readonly email: string
  readonly scopes: ReadonlyArray<string>
}
export interface GoogleOAuth {
  readonly startOAuth: (
    service: GoogleServiceId,
    incremental?: GoogleIncrementalGrant
  ) => Promise<GoogleOAuthStartResponse>
  readonly refresh: (
    account: StoredAccount,
    authorization: StoredAuthorization
  ) => Promise<StoredAuthorization>
  readonly hasPending: () => boolean
  readonly pendingServices: () => GoogleServiceId[]
  readonly close: () => Promise<void>
}
export interface GoogleAccountStore {
  readonly serial: <A>(operation: () => Promise<A>) => Promise<A>
  readonly read: () => Promise<StoredState>
  readonly write: (state: StoredState) => Promise<void>
  readonly updateAuthorization: (
    accountIdValue: string,
    service: GoogleServiceId,
    update: (authorization: StoredAuthorization) => StoredAuthorization
  ) => Promise<void>
  readonly markNeedsAuth: (accountIdValue: string, service: GoogleServiceId) => Promise<void>
  readonly snapshot: () => readonly GoogleAccount[]
  readonly mirrored: () => boolean
}

const sortedUnique = (values: ReadonlyArray<string>): ReadonlyArray<string> =>
  [...new Set(values)].sort()
const splitScopes = (scope: string | undefined): ReadonlyArray<string> =>
  sortedUnique((scope ?? "").split(/\s+/u).filter(Boolean))

export const publicAccount = (account: StoredAccount): GoogleAccount => ({
  id: account.id,
  email: account.email,
  authorizations: [...account.authorizations]
    .sort((a, b) => a.service.localeCompare(b.service))
    .map(({ service, scopes, status }) => ({ service, scopes: sortedUnique(scopes), status }))
})
export const publicAccounts = (state: StoredState): ReadonlyArray<GoogleAccount> =>
  [...state.accounts].sort((a, b) => a.email.localeCompare(b.email)).map(publicAccount)
const validEmail = (value: string): boolean =>
  value === value.trim() && value.length <= 320 && /^[^@\s]+@[^@\s]+$/u.test(value)
const accountId = (subject: string): string => `g_${sha256Base64Url(subject).slice(0, 32)}`

export const makeGoogleAccountStore = (vault: CredentialVault | undefined): GoogleAccountStore => {
  let snapshot: ReadonlyArray<GoogleAccount> = []
  let mirrored = false
  let tail: Promise<void> = Promise.resolve()

  const serial = <A>(operation: () => Promise<A>): Promise<A> => {
    const run = tail.then(operation, operation)
    tail = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  const mirror = (state: StoredState): StoredState => {
    snapshot = publicAccounts(state)
    mirrored = true
    return state
  }

  const read = async (): Promise<StoredState> => {
    if (vault === undefined) return { version: 1, accounts: [] }
    const value = await readSecureDocument(vault, GOOGLE_ACCOUNTS_TARGET).catch(
      (cause: unknown) => {
        throw googleError("storage", "Google accounts could not be opened", { cause })
      }
    )
    if (value === null) return mirror({ version: 1, accounts: [] })
    try {
      return mirror(decodeStore(value, { onExcessProperty: "error" }))
    } catch (cause) {
      throw googleError("storage", "Google account storage is invalid", { cause })
    }
  }

  const write = async (state: StoredState): Promise<void> => {
    const normalized: StoredState = {
      version: 1,
      accounts: [...state.accounts]
        .sort((a, b) => a.email.localeCompare(b.email))
        .map((account) => ({
          ...account,
          authorizations: [...account.authorizations]
            .sort((a, b) => a.service.localeCompare(b.service))
            .map((auth) => ({ ...auth, scopes: sortedUnique(auth.scopes) }))
        }))
    }
    await writeSecureDocument(vault, GOOGLE_ACCOUNTS_TARGET, normalized).catch((cause: unknown) => {
      throw googleError("storage", "Google accounts could not be saved", { cause })
    })
    mirror(normalized)
  }

  const updateAuthorization = (
    id: string,
    service: GoogleServiceId,
    update: (authorization: StoredAuthorization) => StoredAuthorization
  ): Promise<void> =>
    serial(async () => {
      const state = await read()
      await write({
        version: 1,
        accounts: state.accounts.map((account) =>
          account.id !== id
            ? account
            : {
                ...account,
                authorizations: account.authorizations.map((auth) =>
                  auth.service === service ? update(auth) : auth
                )
              }
        )
      })
    })

  return {
    serial,
    read,
    write,
    updateAuthorization,
    markNeedsAuth: (id, service) =>
      updateAuthorization(id, service, (auth) => ({ ...auth, status: "needs_auth" as const })),
    snapshot: () => snapshot,
    mirrored: () => mirrored
  }
}

interface PendingAuthorization {
  readonly controller: AbortController
  readonly client: GoogleOAuthClient
  readonly required: ReadonlyArray<string>
  readonly accountId: string | undefined
  readonly verifier: string
  readonly redirectUri: string
  readonly listener: LoopbackListener
  readonly timer: Timer
}

const requestJson = async (
  fetcher: typeof globalThis.fetch,
  input: string,
  init: RequestInit,
  operation: string
): Promise<unknown> => {
  const response = await fetcher(input, init).catch((cause: unknown) => {
    throw googleError("provider", `Google ${operation} is unavailable`, { cause })
  })
  const body = await parseJsonBody(response).catch((cause: unknown) => {
    throw googleError("invalid_response", `Google ${operation} returned invalid data`, { cause })
  })
  if (!response.ok) {
    const oauthError =
      Predicate.isObject(body) && typeof body.error === "string" ? body.error : undefined
    const invalidGrant = oauthError === "invalid_grant"
    throw googleError(
      invalidGrant ? GOOGLE_CONNECTION_REASON.authRequired : GOOGLE_CONNECTION_REASON.provider,
      invalidGrant
        ? "Google authorization expired or was revoked"
        : `Google ${operation} failed (${oauthError ?? "unknown_error"})`
    )
  }
  return body
}

export const verifyGoogleUser = (
  raw: unknown,
  expected?: { readonly id: string; readonly email: string }
): { readonly id: string; readonly email: string } => {
  let user: typeof UserInfoSchema.Type
  try {
    user = decodeUserInfo(raw)
  } catch (cause) {
    throw googleError("invalid_response", "Google returned an invalid account", { cause })
  }
  if (!user.email_verified || !validEmail(user.email))
    throw googleError(
      "invalid_response",
      expected === undefined
        ? "Google did not return a verified email"
        : "Google account identity changed"
    )
  const id = accountId(user.sub)
  if (
    expected !== undefined &&
    (id !== expected.id || user.email.toLowerCase() !== expected.email.toLowerCase())
  )
    throw googleError("invalid_response", "Google account identity changed")
  return { id, email: user.email }
}

const textReply = (status: number, body: string): LoopbackReply => ({ status, type: "text", body })

export const makeGoogleOAuth = ({
  store,
  clientConfiguration,
  fetcher,
  endpoints,
  now,
  onConnected
}: {
  readonly store: GoogleAccountStore
  readonly clientConfiguration: ReturnType<typeof createGoogleClientConfiguration>
  readonly fetcher: typeof globalThis.fetch
  readonly endpoints: GoogleEndpoints
  readonly now: () => number
  readonly onConnected?: (service: GoogleServiceId) => void
}): GoogleOAuth => {
  const pending = new Map<GoogleServiceId, PendingAuthorization>()

  const closePending = async (service: GoogleServiceId): Promise<void> => {
    const authorization = pending.get(service)
    if (authorization === undefined) return
    pending.delete(service)
    authorization.controller.abort()
    authorization.timer.cancel()
    await authorization.listener.close()
  }

  const requestToken = async (
    client: GoogleOAuthClient,
    params: Record<string, string>,
    operation: string,
    signal?: AbortSignal
  ): Promise<typeof TokenResponseSchema.Type> => {
    const form = new URLSearchParams({ client_id: client.clientId, ...params })
    if (client.secret.kind === GOOGLE_CLIENT_SECRET.confidential)
      form.set("client_secret", client.secret.clientSecret)
    const raw = await requestJson(
      fetcher,
      endpoints.token,
      {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: form,
        ...(signal === undefined ? {} : { signal })
      },
      operation
    )
    try {
      return decodeTokenResponse(raw)
    } catch (cause) {
      throw googleError("invalid_response", "Google returned invalid credentials", { cause })
    }
  }

  const storedToken = (token: typeof TokenResponseSchema.Type, refreshToken: string) => ({
    accessToken: token.access_token,
    refreshToken,
    expiresAt: now() + token.expires_in * 1_000,
    tokenType: "Bearer" as const
  })

  const exchange = async (
    service: GoogleServiceId,
    code: string,
    authorization: PendingAuthorization
  ): Promise<void> => {
    const token = await requestToken(
      authorization.client,
      {
        code,
        code_verifier: authorization.verifier,
        grant_type: "authorization_code",
        redirect_uri: authorization.redirectUri
      },
      "token exchange",
      authorization.controller.signal
    )
    if (token.token_type.toLowerCase() !== "bearer" || token.expires_in <= 0)
      throw googleError("invalid_response", "Google returned invalid credentials")
    const rawUser = await requestJson(
      fetcher,
      endpoints.userInfo,
      {
        headers: { authorization: `Bearer ${token.access_token}` },
        signal: authorization.controller.signal
      },
      "account verification"
    )
    const { id, email } = verifyGoogleUser(rawUser)
    const granted = splitScopes(token.scope)
    if (authorization.accountId !== undefined && id !== authorization.accountId)
      throw googleError("invalid_response", "Google signed in a different account")
    if (authorization.required.some((scope) => !granted.includes(scope)))
      throw googleError("auth_required", "Google authorization is missing permissions")

    await store.serial(async () => {
      const state = await store.read()
      const existing = state.accounts.find((account) => account.id === id)
      if (existing !== undefined && existing.email.toLowerCase() !== email.toLowerCase())
        throw googleError("invalid_response", "Google account identity changed")
      const refreshToken =
        token.refresh_token ??
        existing?.authorizations.find((item) => item.service === service)?.token.refreshToken
      if (refreshToken === undefined)
        throw googleError("auth_required", "Google did not grant offline access")
      if (pending.get(service) !== authorization || authorization.controller.signal.aborted)
        throw googleError("auth_required", "Google sign-in was cancelled")
      const nextAccount: StoredAccount = {
        id,
        email,
        authorizations: [
          ...(existing?.authorizations.filter((item) => item.service !== service) ?? []),
          { service, scopes: granted, status: "ready", token: storedToken(token, refreshToken) }
        ]
      }
      await store.write({
        version: 1,
        accounts: [...state.accounts.filter((account) => account.id !== id), nextAccount]
      })
    })
    onConnected?.(service)
  }

  return {
    startOAuth: async (service, incremental) => {
      const client = await clientConfiguration.read()
      if (client === undefined || client.clientId.trim() === "")
        throw googleError("not_configured", "Set up your Google client in Settings → Connections")
      void closePending(service)
      const state = randomBytes(32).toString("base64url")
      const verifier = randomBytes(64).toString("base64url")
      const listener = await listenLoopback({
        port: LOOPBACK_PORT.ephemeral,
        path: "/oauth/callback",
        respond: async ({ method, params }) => {
          if (!isLoopbackMethod(method)) return textReply(404, "Not found")
          if (params.get("state") !== state)
            return textReply(
              400,
              "Google sign-in could not be verified. Return to Arden and try again."
            )
          const code = params.get("code")
          try {
            if (code === null || code === "")
              return textReply(
                400,
                "Google sign-in was not completed. Return to Arden and try again."
              )
            await exchange(service, code, authorization)
            return {
              status: 200,
              type: "html",
              body: "<!doctype html><title>Arden connected</title><p>Google is connected. You can close this tab and return to Arden.</p>"
            }
          } catch (cause) {
            return textReply(
              500,
              cause instanceof GoogleConnectionError
                ? `${cause.message}. Return to Arden and try again.`
                : "Google sign-in failed. Return to Arden and try again."
            )
          } finally {
            if (pending.get(service) === authorization) void closePending(service)
          }
        }
      }).catch((cause: unknown) => {
        throw googleError("provider", "Google sign-in callback could not start", { cause })
      })
      const scopes =
        incremental === undefined
          ? GOOGLE_SCOPES[service]
          : sortedUnique([...GOOGLE_SCOPES[service], ...incremental.scopes])
      const authorization: PendingAuthorization = {
        controller: new AbortController(),
        client,
        required: scopes,
        accountId: incremental?.accountId,
        verifier,
        redirectUri: listener.redirectUri,
        listener,
        timer: after(CALLBACK_TIMEOUT_MS, () => void closePending(service))
      }
      pending.set(service, authorization)
      const url = new URL(endpoints.authorization)
      url.search = new URLSearchParams({
        access_type: "offline",
        client_id: client.clientId,
        code_challenge: sha256Base64Url(verifier),
        code_challenge_method: "S256",
        prompt: "consent",
        redirect_uri: listener.redirectUri,
        response_type: "code",
        scope: scopes.join(" "),
        state,
        include_granted_scopes: "true",
        ...(incremental === undefined ? {} : { login_hint: incremental.email })
      }).toString()
      return {
        service,
        authorizationUrl: url.href,
        expiresAt: iso(currentMillis() + CALLBACK_TIMEOUT_MS),
        status: "pending"
      }
    },
    refresh: async (account, authorization) => {
      const client = await clientConfiguration.read()
      if (client === undefined || authorization.token.refreshToken === undefined) {
        await store.markNeedsAuth(account.id, authorization.service)
        throw googleError("auth_required", "Google authorization must be renewed")
      }
      const token = await requestToken(
        client,
        { grant_type: "refresh_token", refresh_token: authorization.token.refreshToken },
        "token refresh"
      ).catch(async (cause: unknown) => {
        if (
          cause instanceof GoogleConnectionError &&
          cause.reason === GOOGLE_CONNECTION_REASON.authRequired
        ) {
          await store.markNeedsAuth(account.id, authorization.service)
        }
        throw cause
      })
      const next: StoredAuthorization = {
        ...authorization,
        scopes: token.scope === undefined ? authorization.scopes : splitScopes(token.scope),
        status: "ready",
        token: storedToken(token, token.refresh_token ?? authorization.token.refreshToken)
      }
      await store.updateAuthorization(account.id, authorization.service, () => next)
      return next
    },
    hasPending: () => pending.size > 0,
    pendingServices: () => [...pending.keys()],
    close: async () => {
      await Promise.all([...pending.keys()].map(closePending))
    }
  }
}
