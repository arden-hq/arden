import {
  googleRoutes,
  type GoogleAccountListWire,
  type GoogleClientBlock,
  type GoogleDisconnectReceiptWire,
  type GoogleGrant,
  type GoogleOAuthStartWire,
  type GoogleServiceId
} from "@arden-hq/protocol/google";

import { apiJson } from "@/api/core";

export function listGoogleAccounts(): Promise<GoogleAccountListWire> {
  return apiJson<GoogleAccountListWire>(googleRoutes.accounts);
}

export function startGoogleOAuth(service: GoogleServiceId): Promise<GoogleOAuthStartWire> {
  return apiJson<GoogleOAuthStartWire>(googleRoutes.oauth(service), { method: "POST" });
}

export function disconnectGoogleAccount(
  service: GoogleServiceId,
  accountId: string
): Promise<GoogleDisconnectReceiptWire> {
  return apiJson<GoogleDisconnectReceiptWire>(googleRoutes.disconnect(service, accountId), {
    method: "DELETE"
  });
}

export function startGoogleGrant(
  accountId: string,
  grant: GoogleGrant
): Promise<GoogleOAuthStartWire> {
  return apiJson<GoogleOAuthStartWire>(googleRoutes.grant(accountId, grant), {
    method: "POST"
  });
}

export function cancelGoogleOAuth(): Promise<{ readonly status: "cancelled" }> {
  return apiJson<{ readonly status: "cancelled" }>(googleRoutes.cancelOAuth, { method: "DELETE" });
}

type GoogleClientReplacement =
  | { readonly status: "ready" }
  | { readonly status: "blocked"; readonly reason: GoogleClientBlock };

export function prepareGoogleClientReplacement(
  disconnectAccounts: boolean
): Promise<GoogleClientReplacement> {
  return apiJson<GoogleClientReplacement>(googleRoutes.replacement, {
    method: "POST",
    body: JSON.stringify({ disconnectAccounts })
  });
}
