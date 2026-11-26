import type { McpServer } from "@arden-hq/protocol/mcp";
import { MCP_CONNECTION_STATUS } from "@/lib/protocolValues/mcp";

const GENERIC_CONNECTION_FAILURE = "Couldn’t connect. Try again in a moment.";

export function connectionFailure(servers: ReadonlyArray<McpServer>): string | null {
  return (
    servers.find((server) => server.enabled && server.status === MCP_CONNECTION_STATUS.failed)
      ?.detail ?? null
  );
}

export function connectionSummary(servers: ReadonlyArray<McpServer>, fallback: string): string {
  const failure = connectionFailure(servers);
  if (failure === null || failure === GENERIC_CONNECTION_FAILURE) return fallback;
  return failure;
}
