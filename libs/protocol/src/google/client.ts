import { Schema } from "effect"

export const GOOGLE_CLIENT_SECRET = { public: "public", confidential: "confidential" } as const
export const GOOGLE_CLIENT_BLOCK = {
  accountsConnected: "accounts_connected",
  authorizationPending: "authorization_pending"
} as const
export const GOOGLE_CLIENT_CONFIGURED = { configured: "configured", blocked: "blocked" } as const

export const GoogleOAuthCancelledSchema = Schema.Struct({ status: Schema.Literal("cancelled") })

const GoogleClientBlockSchema = Schema.Literals(Object.values(GOOGLE_CLIENT_BLOCK))

export const GoogleClientReplacementSchema = Schema.Union([
  Schema.Struct({ status: Schema.Literal("ready") }),
  Schema.Struct({ status: Schema.Literal("blocked"), reason: GoogleClientBlockSchema })
])

const GoogleClientSecretSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(GOOGLE_CLIENT_SECRET.public) }),
  Schema.Struct({
    kind: Schema.Literal(GOOGLE_CLIENT_SECRET.confidential),
    clientSecret: Schema.Trimmed.check(Schema.isMinLength(1), Schema.isMaxLength(512))
  })
])

export const GoogleOAuthClientSchema = Schema.Struct({
  clientId: Schema.Trimmed.check(Schema.isMinLength(1), Schema.isMaxLength(512)),
  secret: GoogleClientSecretSchema
})

export const GoogleClientConfiguredSchema = Schema.Union([
  Schema.Struct({ status: Schema.Literal(GOOGLE_CLIENT_CONFIGURED.configured) }),
  Schema.Struct({
    status: Schema.Literal(GOOGLE_CLIENT_CONFIGURED.blocked),
    reason: GoogleClientBlockSchema
  })
])

export const GoogleDesktopClientFileSchema = Schema.Struct({
  installed: Schema.Struct({
    client_id: Schema.Trimmed.check(
      Schema.isMinLength(1),
      Schema.isMaxLength(512),
      Schema.isPattern(/^[A-Za-z0-9._-]+\.apps\.googleusercontent\.com$/)
    ),
    client_secret: Schema.Trimmed.check(Schema.isMinLength(1), Schema.isMaxLength(512)),
    project_id: Schema.String,
    auth_uri: Schema.Literals([
      "https://accounts.google.com/o/oauth2/auth",
      "https://accounts.google.com/o/oauth2/v2/auth"
    ]),
    token_uri: Schema.Literal("https://oauth2.googleapis.com/token"),
    auth_provider_x509_cert_url: Schema.Literal("https://www.googleapis.com/oauth2/v1/certs"),
    redirect_uris: Schema.Array(Schema.Literals(["http://localhost", "http://127.0.0.1"]))
  })
})

export type GoogleClientSecret = typeof GoogleClientSecretSchema.Type
export type GoogleOAuthClient = typeof GoogleOAuthClientSchema.Type
export type GoogleClientBlock = typeof GoogleClientBlockSchema.Type
export type GoogleClientConfigured = typeof GoogleClientConfiguredSchema.Type
export type GoogleClientReplacement = typeof GoogleClientReplacementSchema.Type
export type GoogleDesktopClientFile = typeof GoogleDesktopClientFileSchema.Type

export const sameGoogleClient = (left: GoogleOAuthClient, right: GoogleOAuthClient): boolean =>
  left.clientId === right.clientId &&
  (left.secret.kind === GOOGLE_CLIENT_SECRET.confidential
    ? right.secret.kind === GOOGLE_CLIENT_SECRET.confidential &&
      left.secret.clientSecret === right.secret.clientSecret
    : right.secret.kind === GOOGLE_CLIENT_SECRET.public)
