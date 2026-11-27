import type { GoogleAccount, GoogleServiceId } from "@arden-hq/protocol/google";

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
