export const CLIENT_IMPORT_RECEIPT_STATUS = {
  failed: "failed",
  cancelled: "cancelled",
  configured: "configured"
} as const;

const GOOGLE_CLIENT_IMPORT_FAILURE_REASON = {
  invalidFile: "invalid_file",
  storage: "storage",
  accountsConnected: "accounts_connected",
  authorizationPending: "authorization_pending"
} as const;
type GoogleClientImportFailureReason =
  (typeof GOOGLE_CLIENT_IMPORT_FAILURE_REASON)[keyof typeof GOOGLE_CLIENT_IMPORT_FAILURE_REASON];

export type GoogleClientImportReceipt =
  | { readonly status: typeof CLIENT_IMPORT_RECEIPT_STATUS.cancelled }
  | { readonly status: typeof CLIENT_IMPORT_RECEIPT_STATUS.configured }
  | {
      readonly status: typeof CLIENT_IMPORT_RECEIPT_STATUS.failed;
      readonly reason: GoogleClientImportFailureReason;
    };

export function googleSetupError(reason: GoogleClientImportFailureReason): string {
  switch (reason) {
    case GOOGLE_CLIENT_IMPORT_FAILURE_REASON.invalidFile:
      return "Choose a Google Desktop app client file.";
    case GOOGLE_CLIENT_IMPORT_FAILURE_REASON.storage:
      return "The client file couldn’t be saved. Try again.";
    case GOOGLE_CLIENT_IMPORT_FAILURE_REASON.accountsConnected:
      return "Disconnect the existing Google accounts before changing this client.";
    case GOOGLE_CLIENT_IMPORT_FAILURE_REASON.authorizationPending:
      return "Cancel the pending Google sign-in, then try importing again.";
  }
}
