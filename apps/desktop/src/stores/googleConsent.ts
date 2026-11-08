import { moduleState } from "@/lib/data/moduleState";
import { useSyncExternalStore } from "react";
import { sleep } from "@arden-hq/std/sleep";
import { listGoogleAccounts, startGoogleGrant } from "@/api/google";
import { ensureGoogleGrant } from "@/domain/approval/grantConsent";
import { GoogleConsent, type GoogleConsentState } from "@/domain/approval/googleConsent";
import { openAuthorization } from "@/lib/desktop/openAuthorization";

export const googleConsent = moduleState(
  () =>
    new GoogleConsent((need) =>
      ensureGoogleGrant(
        { need, signal: new AbortController().signal },
        {
          listAccounts: async () => (await listGoogleAccounts()).accounts,
          startConsent: (accountId, grant) => startGoogleGrant(accountId, grant),
          openAuthorization,
          pause: sleep,
          now: Date.now
        }
      )
    )
);
export function useGoogleConsent(): ReadonlyMap<string, GoogleConsentState> {
  return useSyncExternalStore(googleConsent().subscribe, googleConsent().snapshot);
}
