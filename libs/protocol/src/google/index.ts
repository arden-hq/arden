import { Schema } from "effect"
import { routeFor, strictDecoderFor, strictProjectedDecoderFor } from "../common/boundary.js"
import { encodeSegment } from "../common/routes.js"
import {
  GoogleClientConfiguredSchema,
  GoogleClientReplacementSchema,
  GoogleDesktopClientFileSchema,
  GoogleOAuthCancelledSchema
} from "./client.js"
import {
  GoogleAccountIdSchema,
  GoogleAccountListResponseSchema,
  GoogleDisconnectReceiptSchema,
  GoogleGrantSchema,
  GoogleOAuthStartResponseSchema,
  GoogleServiceIdSchema,
  toGoogleAccountList,
  toGoogleDisconnectReceipt,
  toGoogleOAuthStart,
  type GoogleGrant,
  type GoogleServiceId
} from "./schema.js"

export * from "./schema.js"
export * from "./client.js"
export { GOOGLE_GRANTS, googleAccountHasGrant } from "./grants.js"
export { currentGmailUrl, gmailThreadUrl, gmailViewUrl } from "./gmail-links.js"

export const googleDecoders = {
  cancelled: strictDecoderFor(GoogleOAuthCancelledSchema, "Invalid Google cancellation response"),
  replacement: strictDecoderFor(
    GoogleClientReplacementSchema,
    "Invalid Google replacement response"
  ),
  clientFile: strictDecoderFor(
    GoogleDesktopClientFileSchema,
    "Choose a Google Desktop app client file"
  ),
  configured: strictDecoderFor(GoogleClientConfiguredSchema, "Invalid Google setup response"),
  accounts: strictProjectedDecoderFor(
    GoogleAccountListResponseSchema,
    toGoogleAccountList,
    "Invalid Google account list"
  ),
  oauth: strictProjectedDecoderFor(
    GoogleOAuthStartResponseSchema,
    toGoogleOAuthStart,
    "Invalid Google OAuth response"
  ),
  removed: strictProjectedDecoderFor(
    GoogleDisconnectReceiptSchema,
    toGoogleDisconnectReceipt,
    "Invalid Google disconnect receipt"
  )
} as const

const accountRoute = routeFor(
  Schema.Tuple([GoogleServiceIdSchema, GoogleAccountIdSchema]),
  ([service, accountId]) =>
    `/google/${encodeSegment(service)}/accounts/${encodeSegment(accountId)}`,
  "Invalid Google account route"
)

const grantRoute = routeFor(
  Schema.Tuple([GoogleAccountIdSchema, GoogleGrantSchema]),
  ([accountId, grant]) =>
    `/google/accounts/${encodeSegment(accountId)}/grants/${encodeSegment(grant)}`,
  "Invalid Google grant route"
)

export const googleRoutes = {
  accounts: "/google/accounts",
  client: "/google/client",
  cancelOAuth: "/google/oauth",
  replacement: "/google/client/replacement",
  oauth: routeFor(
    GoogleServiceIdSchema,
    (service) => `/google/${encodeSegment(service)}/oauth`,
    "Invalid Google OAuth route"
  ),
  disconnect: (service: GoogleServiceId, accountId: string): string =>
    accountRoute([service, accountId]),
  grant: (accountId: string, grant: GoogleGrant): string => grantRoute([accountId, grant])
} as const
