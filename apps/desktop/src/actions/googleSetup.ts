import type { GoogleAccount, GoogleServiceId } from "@arden-hq/protocol/google";
import { cancelGoogleOAuth, startGoogleOAuth } from "@/api/google";
import { openAuthorization } from "@/lib/desktop/openAuthorization";

type GoogleClientImportFailureReason =
  | "invalid_file"
  | "storage"
  | "accounts_connected"
  | "authorization_pending";

export type GoogleClientImportReceipt =
  | { readonly status: "cancelled" }
  | { readonly status: "configured" }
  | { readonly status: "failed"; readonly reason: GoogleClientImportFailureReason };

export interface GoogleServiceMeta {
  readonly brand: string;
  readonly label: string;
  readonly subtitle: string;
  readonly accountLine: string;
}

export const GOOGLE_SERVICES = [
  "gmail",
  "calendar",
  "google_drive"
] as const satisfies ReadonlyArray<GoogleServiceId>;

export const GOOGLE_SERVICE_META: Record<GoogleServiceId, GoogleServiceMeta> = {
  gmail: {
    brand: "gmail",
    label: "Gmail",
    subtitle: "Read mail. Sending asks you first.",
    accountLine: "Read mail, send with your approval"
  },
  calendar: {
    brand: "google-calendar",
    label: "Google Calendar",
    subtitle: "Read events. Changes ask you first.",
    accountLine: "Read events, change them with your approval"
  },
  google_drive: {
    brand: "google-drive",
    label: "Google Drive",
    subtitle: "Docs, Sheets and files. Changes ask you first.",
    accountLine: "Read files, change them with your approval"
  }
};

export function accountsForGoogleService(
  accounts: ReadonlyArray<GoogleAccount>,
  service: GoogleServiceId
): ReadonlyArray<GoogleAccount> {
  return accounts.filter((account) =>
    account.authorizations.some((authorization) => authorization.service === service)
  );
}

export async function startAndOpenGoogleOAuth(service: GoogleServiceId): Promise<void> {
  const result = await startGoogleOAuth(service);
  try {
    await openAuthorization(result.authorization_url);
  } catch (cause) {
    await cancelGoogleOAuth();
    throw cause;
  }
}

export function googleSetupError(reason: GoogleClientImportFailureReason): string {
  switch (reason) {
    case "invalid_file":
      return "Choose a Google Desktop app client file.";
    case "storage":
      return "The client file couldn’t be saved. Try again.";
    case "accounts_connected":
      return "Disconnect the existing Google accounts before changing this client.";
    case "authorization_pending":
      return "Cancel the pending Google sign-in, then try importing again.";
  }
}
