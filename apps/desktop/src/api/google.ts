import {
  googleDecoders,
  googleRoutes,
  type GoogleAccountListResponse,
  type GoogleDisconnectReceipt,
  type GoogleGrant,
  type GoogleOAuthStartResponse,
  type GoogleServiceId
} from "@arden-hq/protocol/google";

import { apiDecoded } from "@/api/core";

export function listGoogleAccounts(): Promise<GoogleAccountListResponse> {
  return apiDecoded(googleRoutes.accounts, googleDecoders.accounts);
}

export function startGoogleOAuth(service: GoogleServiceId): Promise<GoogleOAuthStartResponse> {
  return apiDecoded(googleRoutes.oauth(service), googleDecoders.oauth, { method: "POST" });
}

export function disconnectGoogleAccount(
  service: GoogleServiceId,
  accountId: string
): Promise<GoogleDisconnectReceipt> {
  return apiDecoded(googleRoutes.disconnect(service, accountId), googleDecoders.removed, {
    method: "DELETE"
  });
}

export function startGoogleGrant(
  accountId: string,
  grant: GoogleGrant
): Promise<GoogleOAuthStartResponse> {
  return apiDecoded(googleRoutes.grant(accountId, grant), googleDecoders.oauth, {
    method: "POST"
  });
}

export function cancelGoogleOAuth(): Promise<{ readonly status: "cancelled" }> {
  return apiDecoded(googleRoutes.cancelOAuth, googleDecoders.cancelled, { method: "DELETE" });
}

export function prepareGoogleClientReplacement(
  disconnectAccounts: boolean
): Promise<
  | { readonly status: "ready" }
  | { readonly status: "blocked"; readonly reason: "accounts_connected" | "authorization_pending" }
> {
  return apiDecoded(googleRoutes.replacement, googleDecoders.replacement, {
    method: "POST",
    body: JSON.stringify({ disconnectAccounts })
  });
}
