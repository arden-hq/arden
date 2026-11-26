import type { McpPresetId, mcpDecoders } from "@arden-hq/protocol/mcp";
export const MCP_SERVERS_STATE = {
  failed: "failed",
  absent: "absent",
  ready: "ready",
  needsAuth: "needs_auth",
  off: "off",
  starting: "starting"
} as const;

export const MCP_TRANSPORT_TYPE = { stdio: "stdio", http: "http" } as const;

export const MCP_CONNECTION_STATUS = {
  failed: "failed",
  needsAuth: "needs_auth",
  disabled: "disabled",
  connected: "connected",
  reconnecting: "reconnecting",
  starting: "starting"
} as const;

export const MCP_PRESET_ID = {
  slack: "slack",
  github: "github",
  linear: "linear",
  notion: "notion",
  vercel: "vercel"
} as const satisfies Record<string, McpPresetId>;

export const MCP_PRESET_O_AUTH_TYPE = { oauth: "oauth", token: "token" } as const;

export const GIT_HUB_CONNECTION_STATE_CONNECTION_SOURCE = { app: "app", token: "token" } as const;

export const MCP_AUTH_MODE = { oauth: "oauth", headers: "headers", none: "none" } as const;

export const MCP_OFFER_OUTCOME = {
  connected: "connected",
  declined: "declined",
  expired: "expired"
} as const satisfies Record<
  string,
  NonNullable<ReturnType<typeof mcpDecoders.offers>["offers"][number]["outcome"]>
>;
