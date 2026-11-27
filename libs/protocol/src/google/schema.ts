import { Schema } from "effect"

export const GOOGLE_SERVICE_ID = {
  gmail: "gmail",
  calendar: "calendar",
  googleDrive: "google_drive"
} as const
export const GOOGLE_AUTHORIZATION_STATUS = { ready: "ready", needsAuth: "needs_auth" } as const

export type GoogleAuthorizationStatus =
  (typeof GOOGLE_AUTHORIZATION_STATUS)[keyof typeof GOOGLE_AUTHORIZATION_STATUS]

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
export type GoogleGrant = typeof GoogleGrantSchema.Type

export interface GoogleAuthorization {
  readonly service: GoogleServiceId
  readonly scopes: readonly string[]
  readonly status: GoogleAuthorizationStatus
}

export interface GoogleAccount {
  readonly id: string
  readonly email: string
  readonly authorizations: readonly GoogleAuthorization[]
}

export interface GoogleAccountListResponse {
  readonly oauthConfigured: boolean
  readonly pendingOAuth: readonly GoogleServiceId[]
  readonly accounts: readonly GoogleAccount[]
}

export interface GoogleAccountListWire {
  readonly oauth_configured: boolean
  readonly pending_oauth: readonly GoogleServiceId[]
  readonly accounts: readonly GoogleAccount[]
}

export interface GoogleOAuthStartResponse {
  readonly service: GoogleServiceId
  readonly authorizationUrl: string
  readonly expiresAt: string
  readonly status: "pending"
}

export interface GoogleOAuthStartWire {
  readonly service: GoogleServiceId
  readonly authorization_url: string
  readonly expires_at: string
  readonly status: "pending"
}

export interface GoogleDisconnectReceipt {
  readonly status: "removed"
  readonly service: GoogleServiceId
  readonly accountId: string
}

export interface GoogleDisconnectReceiptWire {
  readonly status: "removed"
  readonly service: GoogleServiceId
  readonly account_id: string
}

export const accountReadyFor = (account: GoogleAccount, service: GoogleServiceId): boolean =>
  account.authorizations.some(
    (authorization) =>
      authorization.service === service &&
      authorization.status === GOOGLE_AUTHORIZATION_STATUS.ready
  )
