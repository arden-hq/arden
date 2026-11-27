import {
  GITHUB_CONNECTION,
  MCP_ACCOUNT,
  MCP_OAUTH_START,
  MCP_SERVER_DETAIL,
  MCP_SERVER_PRESET,
  type GitHubConnectionState,
  type McpOAuthStartResponse,
  type McpPresetId,
  type McpServer
} from "@arden-hq/protocol/mcp";
import { openAuthorization } from "@/lib/desktop/openAuthorization";

type McpClientImportFailureReason = "invalid_file" | "storage";

export type McpClientImportReceipt =
  | { readonly status: "cancelled" }
  | { readonly status: "configured" }
  | {
      readonly status: "failed";
      readonly reason: McpClientImportFailureReason;
    };

export type McpClientApp = "slack" | "github";

export function mcpClientImportError(reason: McpClientImportFailureReason, title: string): string {
  switch (reason) {
    case "invalid_file":
      return `Choose a JSON file with "clientId" and "clientSecret" from your ${title} app.`;
    case "storage":
      return "App credentials couldn’t be saved. Restart Arden and try again.";
  }
}

export const isCustomServer = (server: McpServer): boolean =>
  server.preset.kind === MCP_SERVER_PRESET.custom;

export const isServerOfPreset = (server: McpServer, id: McpPresetId): boolean =>
  server.preset.kind === MCP_SERVER_PRESET.preset && server.preset.id === id;

type ConnectedGitHub = Extract<
  GitHubConnectionState["connection"],
  { readonly kind: typeof GITHUB_CONNECTION.connected }
>;

export const connectedGitHub = (
  github: GitHubConnectionState | undefined
): ConnectedGitHub | undefined =>
  github?.connection.kind === GITHUB_CONNECTION.connected ? github.connection : undefined;

export const serverAccountIdentity = (server: McpServer): string | undefined =>
  server.account.kind === MCP_ACCOUNT.identified ? server.account.identity : undefined;

export const serverDetailText = (server: McpServer): string | undefined =>
  server.detail.kind === MCP_SERVER_DETAIL.shown ? server.detail.text : undefined;

export async function openPendingAuthorization(start: McpOAuthStartResponse): Promise<void> {
  if (start.status === MCP_OAUTH_START.pending) await openAuthorization(start.authorizationUrl);
}
