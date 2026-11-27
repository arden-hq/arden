type GoogleClientImportFailureReason =
  | "invalid_file"
  | "storage"
  | "accounts_connected"
  | "authorization_pending";

export type GoogleClientImportReceipt =
  | { readonly status: "cancelled" }
  | { readonly status: "configured" }
  | {
      readonly status: "failed";
      readonly reason: GoogleClientImportFailureReason;
    };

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
