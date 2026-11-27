import {
  googleRoutes,
  type GoogleAccountListWire,
  type GoogleDisconnectReceiptWire,
  type GoogleGrant,
  type GoogleOAuthStartWire,
  type GoogleServiceId
} from "@arden-hq/protocol/google";

import { apiJson } from "@/api/core";

export function listGoogleAccounts(): Promise<GoogleAccountListWire> {
  return apiJson(googleRoutes.accounts);
}

export function startGoogleOAuth(service: GoogleServiceId): Promise<GoogleOAuthStartWire> {
  return apiJson(googleRoutes.oauth(service), { method: "POST" });
}

export function disconnectGoogleAccount(
  service: GoogleServiceId,
  accountId: string
): Promise<GoogleDisconnectReceiptWire> {
  return apiJson(googleRoutes.disconnect(service, accountId), {
    method: "DELETE"
  });
}

export function startGoogleGrant(
  accountId: string,
  grant: GoogleGrant
): Promise<GoogleOAuthStartWire> {
  return apiJson(googleRoutes.grant(accountId, grant), {
    method: "POST"
  });
}

export function cancelGoogleOAuth(): Promise<{ readonly status: "cancelled" }> {
  return apiJson(googleRoutes.cancelOAuth, { method: "DELETE" });
}

export function prepareGoogleClientReplacement(
  disconnectAccounts: boolean
): Promise<
  | { readonly status: "ready" }
  | { readonly status: "blocked"; readonly reason: "accounts_connected" | "authorization_pending" }
> {
  return apiJson(googleRoutes.replacement, {
    method: "POST",
    body: JSON.stringify({ disconnectAccounts })
  });
}
