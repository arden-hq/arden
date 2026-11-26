import { CLIENT_IMPORT_RECEIPT_STATUS } from "@/features/settings/lib/googleSetup";

const MCP_CLIENT_IMPORT_FAILURE_REASON = {
  invalidFile: "invalid_file",
  storage: "storage"
} as const;
type McpClientImportFailureReason =
  (typeof MCP_CLIENT_IMPORT_FAILURE_REASON)[keyof typeof MCP_CLIENT_IMPORT_FAILURE_REASON];

export type McpClientImportReceipt =
  | { readonly status: typeof CLIENT_IMPORT_RECEIPT_STATUS.cancelled }
  | { readonly status: typeof CLIENT_IMPORT_RECEIPT_STATUS.configured }
  | {
      readonly status: typeof CLIENT_IMPORT_RECEIPT_STATUS.failed;
      readonly reason: McpClientImportFailureReason;
    };

export const MCP_CLIENT_APP = { slack: "slack", github: "github" } as const;
export type McpClientApp = (typeof MCP_CLIENT_APP)[keyof typeof MCP_CLIENT_APP];

export function mcpClientImportError(reason: McpClientImportFailureReason, title: string): string {
  switch (reason) {
    case MCP_CLIENT_IMPORT_FAILURE_REASON.invalidFile:
      return `Choose a JSON file with "clientId" and "clientSecret" from your ${title} app.`;
    case MCP_CLIENT_IMPORT_FAILURE_REASON.storage:
      return "App credentials couldn’t be saved. Restart Arden and try again.";
  }
}
