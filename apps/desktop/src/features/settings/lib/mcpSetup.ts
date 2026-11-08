export type McpClientImportReceipt =
  | { readonly status: "cancelled" }
  | { readonly status: "configured" }
  | { readonly status: "failed"; readonly reason: "invalid_file" | "storage" };
