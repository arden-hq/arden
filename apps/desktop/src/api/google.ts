import {
  googleDecoders,
  googleRoutes,
  type GoogleAccountListWire,
  type GoogleClientReplacement,
  type GoogleDisconnectReceiptWire,
  type GoogleGrant,
  type GoogleOAuthStartWire,
  type GoogleServiceId
} from "@arden-hq/protocol/google";

import { apiDecoded } from "@/api/core";

export function listGoogleAccounts(): Promise<GoogleAccountListWire> {
  return apiDecoded(googleRoutes.accounts, googleDecoders.accounts);
}

export function startGoogleOAuth(service: GoogleServiceId): Promise<GoogleOAuthStartWire> {
  return apiDecoded(googleRoutes.oauth(service), googleDecoders.oauthStart, { method: "POST" });
}

export function disconnectGoogleAccount(
  service: GoogleServiceId,
  accountId: string
): Promise<GoogleDisconnectReceiptWire> {
  return apiDecoded(googleRoutes.disconnect(service, accountId), googleDecoders.disconnected, {
    method: "DELETE"
  });
}

export function startGoogleGrant(
  accountId: string,
  grant: GoogleGrant
): Promise<GoogleOAuthStartWire> {
  return apiDecoded(googleRoutes.grant(accountId, grant), googleDecoders.oauthStart, {
    method: "POST"
  });
}

export function cancelGoogleOAuth(): Promise<{ readonly status: "cancelled" }> {
  return apiDecoded(googleRoutes.cancelOAuth, googleDecoders.cancelled, { method: "DELETE" });
}

export function prepareGoogleClientReplacement(
  disconnectAccounts: boolean
): Promise<GoogleClientReplacement> {
  return apiDecoded(googleRoutes.replacement, googleDecoders.replacement, {
    method: "POST",
    body: JSON.stringify({ disconnectAccounts })
  });
}
