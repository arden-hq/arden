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

const GoogleAuthorizationSchema = Schema.Struct({
  service: GoogleServiceIdSchema,
  scopes: Schema.Array(Schema.String),
  status: Schema.Literals(Object.values(GOOGLE_AUTHORIZATION_STATUS))
})

const GoogleAccountSchema = Schema.Struct({
  id: Schema.String,
  email: Schema.String,
  authorizations: Schema.Array(GoogleAuthorizationSchema)
})

export const GoogleAccountListWireSchema = Schema.Struct({
  oauth_configured: Schema.Boolean,
  pending_oauth: Schema.Array(GoogleServiceIdSchema),
  accounts: Schema.Array(GoogleAccountSchema)
})

export const GoogleOAuthStartWireSchema = Schema.Struct({
  service: GoogleServiceIdSchema,
  authorization_url: Schema.String,
  expires_at: Schema.String,
  status: Schema.Literal("pending")
})

export const GoogleDisconnectReceiptWireSchema = Schema.Struct({
  status: Schema.Literal("removed"),
  service: GoogleServiceIdSchema,
  account_id: Schema.String
})

export const GoogleOAuthCancelWireSchema = Schema.Struct({ status: Schema.Literal("cancelled") })

export type GoogleAuthorization = typeof GoogleAuthorizationSchema.Type
export type GoogleAccount = typeof GoogleAccountSchema.Type
export type GoogleAccountListWire = typeof GoogleAccountListWireSchema.Type
export type GoogleOAuthStartWire = typeof GoogleOAuthStartWireSchema.Type
export type GoogleDisconnectReceiptWire = typeof GoogleDisconnectReceiptWireSchema.Type
export type GoogleOAuthCancelWire = typeof GoogleOAuthCancelWireSchema.Type

export interface GoogleAccountListResponse {
  readonly oauthConfigured: boolean
  readonly pendingOAuth: readonly GoogleServiceId[]
  readonly accounts: readonly GoogleAccount[]
}

export interface GoogleOAuthStartResponse {
  readonly service: GoogleServiceId
  readonly authorizationUrl: string
  readonly expiresAt: string
  readonly status: "pending"
}

export interface GoogleDisconnectReceipt {
  readonly status: "removed"
  readonly service: GoogleServiceId
  readonly accountId: string
}

export const accountReadyFor = (account: GoogleAccount, service: GoogleServiceId): boolean =>
  account.authorizations.some(
    (authorization) =>
      authorization.service === service &&
      authorization.status === GOOGLE_AUTHORIZATION_STATUS.ready
  )
