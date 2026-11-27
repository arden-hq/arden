import { PLAIN_HTTP, SERVER_URL_ISSUE, serverUrlIssue } from "@arden-hq/std/url"
import { Schema } from "effect"
import type { Mapped } from "../common/json.js"

export const GOOGLE_SERVICE_ID = {
  gmail: "gmail",
  calendar: "calendar",
  googleDrive: "google_drive"
} as const
export const GOOGLE_AUTHORIZATION_STATUS = { ready: "ready", needsAuth: "needs_auth" } as const

export const GoogleServiceIdSchema = Schema.Literals(Object.values(GOOGLE_SERVICE_ID))

export const GoogleAccountIdSchema = Schema.Trimmed.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(255),
  Schema.isPattern(/^[A-Za-z0-9_-]+$/)
)

const GoogleAccountGrantSchema = Schema.Struct({
  account_id: Schema.NonEmptyString.check(Schema.isMaxLength(255)).annotate({
    description: "Stable Google account ID from connected accounts; never an email or display name."
  }),
  service: GoogleServiceIdSchema.annotate({
    description: "Google service this account grant authorizes."
  })
})

export const GoogleAccountGrantsSchema = Schema.Array(GoogleAccountGrantSchema).check(
  Schema.isMaxLength(128),
  Schema.makeFilter((accounts) =>
    new Set(accounts.map((account) => JSON.stringify([account.account_id, account.service])))
      .size === accounts.length
      ? undefined
      : "contains duplicate account grants"
  )
)

const GoogleEmailSchema = Schema.Trimmed.check(
  Schema.isMinLength(3),
  Schema.isMaxLength(320),
  Schema.isPattern(/^[^@\s]+@[^@\s]+$/u)
)

const GoogleScopeSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(512),
  Schema.isPattern(/^[\x21-\x7E]+$/u)
)

const GoogleAuthorizationStatusSchema = Schema.Literals(Object.values(GOOGLE_AUTHORIZATION_STATUS))

const GoogleAuthorizationSchema = Schema.Struct({
  service: GoogleServiceIdSchema,
  scopes: Schema.Array(GoogleScopeSchema).check(
    Schema.isMaxLength(64),
    Schema.makeFilter((scopes) => {
      const expected = [...new Set(scopes)].sort()
      return scopes.every((scope, index) => scope === expected[index])
        ? undefined
        : "must contain sorted unique scopes"
    })
  ),
  status: GoogleAuthorizationStatusSchema
})

const GoogleAccountSchema = Schema.Struct({
  id: GoogleAccountIdSchema,
  email: GoogleEmailSchema,
  authorizations: Schema.Array(GoogleAuthorizationSchema).check(
    Schema.isMaxLength(3),
    Schema.makeFilter((authorizations) => {
      const expected = [...authorizations].sort((left, right) =>
        left.service.localeCompare(right.service)
      )
      return authorizations.every(
        (authorization, index) => authorization.service === expected[index]?.service
      ) &&
        new Set(authorizations.map((authorization) => authorization.service)).size ===
          authorizations.length
        ? undefined
        : "must contain sorted unique services"
    })
  )
})

export const GoogleAccountListResponseSchema = Schema.Struct({
  oauth_configured: Schema.Boolean,
  pending_oauth: Schema.Array(GoogleServiceIdSchema),
  accounts: Schema.Array(GoogleAccountSchema).check(
    Schema.makeFilter((accounts) => {
      const expected = [...accounts].sort((left, right) => left.email.localeCompare(right.email))
      return accounts.every((account, index) => account.id === expected[index]?.id) &&
        new Set(accounts.map((account) => account.id)).size === accounts.length &&
        new Set(accounts.map((account) => account.email)).size === accounts.length
        ? undefined
        : "must be sorted by email with unique ids and emails"
    })
  )
})

const GoogleAuthorizationUrlSchema = Schema.String.check(
  Schema.isMaxLength(8_192),
  Schema.makeFilter((value) => {
    const issue = serverUrlIssue(value, { http: PLAIN_HTTP.never })
    if (issue === SERVER_URL_ISSUE.invalid) return "must be an absolute HTTPS URL"
    return issue === undefined
      ? undefined
      : "must be an HTTPS URL without embedded credentials or a fragment"
  })
)

export const GoogleOAuthStartResponseSchema = Schema.Struct({
  service: GoogleServiceIdSchema,
  authorization_url: GoogleAuthorizationUrlSchema,
  expires_at: Schema.String,
  status: Schema.Literal("pending")
})

export const GoogleDisconnectReceiptSchema = Schema.Struct({
  status: Schema.Literal("removed"),
  service: GoogleServiceIdSchema,
  account_id: GoogleAccountIdSchema
})

export const GoogleGrantSchema = Schema.Literals([
  "gmail_drafts",
  "gmail_modify",
  "calendar_list",
  "calendar_freebusy",
  "drive_read",
  "drive_manage"
] as const)

export type GoogleServiceId = typeof GoogleServiceIdSchema.Type
export type GoogleAccountGrant = typeof GoogleAccountGrantSchema.Type
export type GoogleAuthorizationStatus = typeof GoogleAuthorizationStatusSchema.Type
export type GoogleServiceAuthorization = typeof GoogleAuthorizationSchema.Type
export type GoogleAccount = typeof GoogleAccountSchema.Type
export type GoogleGrant = typeof GoogleGrantSchema.Type

const mapGoogleAccountList = (response: typeof GoogleAccountListResponseSchema.Type) => ({
  oauthConfigured: response.oauth_configured,
  pendingOAuth: response.pending_oauth,
  accounts: response.accounts
})

const mapGoogleOAuthStart = (response: typeof GoogleOAuthStartResponseSchema.Type) => ({
  service: response.service,
  authorizationUrl: response.authorization_url,
  expiresAt: response.expires_at,
  status: response.status
})

const mapGoogleDisconnectReceipt = (response: typeof GoogleDisconnectReceiptSchema.Type) => ({
  status: response.status,
  service: response.service,
  accountId: response.account_id
})

export type GoogleAccountListResponse = Mapped<typeof mapGoogleAccountList>
export type GoogleOAuthStartResponse = Mapped<typeof mapGoogleOAuthStart>
export type GoogleDisconnectReceipt = Mapped<typeof mapGoogleDisconnectReceipt>

export const toGoogleAccountList = (
  response: typeof GoogleAccountListResponseSchema.Type
): GoogleAccountListResponse => mapGoogleAccountList(response)

export const toGoogleOAuthStart = (
  response: typeof GoogleOAuthStartResponseSchema.Type
): GoogleOAuthStartResponse => mapGoogleOAuthStart(response)

export const toGoogleDisconnectReceipt = (
  response: typeof GoogleDisconnectReceiptSchema.Type
): GoogleDisconnectReceipt => mapGoogleDisconnectReceipt(response)

export const accountReadyFor = (account: GoogleAccount, service: GoogleServiceId): boolean =>
  account.authorizations.some(
    (authorization) =>
      authorization.service === service &&
      authorization.status === GOOGLE_AUTHORIZATION_STATUS.ready
  )
