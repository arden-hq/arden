import type { CapabilityCandidate } from "@arden-hq/protocol/chat";
import {
  MCP_SERVER_PRESET,
  MCP_SIGN_IN_ACTION,
  mcpServersConnected,
  mcpServersState,
  type McpServer
} from "@arden-hq/protocol/mcp";
import { MCP_SERVERS_STATE, MCP_TRANSPORT_TYPE } from "@/lib/protocolValues/mcp";
import { CAPABILITY_CANDIDATE_KIND } from "@/lib/protocolValues/chat";

export const CANDIDATE_CONNECTION_STATE = {
  absent: "absent",
  needsAuth: "needs_auth",
  connected: "connected"
} as const;
export type CandidateConnectionState =
  (typeof CANDIDATE_CONNECTION_STATE)[keyof typeof CANDIDATE_CONNECTION_STATE];

function candidateState(owned: ReadonlyArray<McpServer>): CandidateConnectionState {
  if (mcpServersState(owned) === MCP_SERVERS_STATE.needsAuth) return "needs_auth";
  return mcpServersConnected(owned) ? "connected" : "absent";
}

export function presetConnectionState(
  servers: ReadonlyArray<McpServer> | null,
  presetId: string
): CandidateConnectionState {
  return candidateState(
    servers?.filter(
      (server) => server.preset.kind === MCP_SERVER_PRESET.preset && server.preset.id === presetId
    ) ?? []
  );
}

const ROOT_PATH = "/";

function normalizedServerUrl(raw: string): string {
  try {
    const url = new URL(raw);
    const path = url.pathname === ROOT_PATH ? "" : url.pathname.replace(/\/+$/, "");
    return `${url.protocol}//${url.host}${path}${url.search}${url.hash}`;
  } catch {
    return raw;
  }
}

export function serverForUrl(
  servers: ReadonlyArray<McpServer> | null,
  url: string
): McpServer | undefined {
  const wanted = normalizedServerUrl(url);
  return servers?.find(
    (server) =>
      server.transport.type === MCP_TRANSPORT_TYPE.http &&
      normalizedServerUrl(server.transport.url) === wanted
  );
}

export function urlConnectionState(
  servers: ReadonlyArray<McpServer> | null,
  url: string
): CandidateConnectionState {
  const server = serverForUrl(servers, url);
  return candidateState(server === undefined ? [] : [server]);
}

export function connectedCandidateTitle(
  servers: ReadonlyArray<McpServer> | null,
  candidates: ReadonlyArray<CapabilityCandidate>
): string | undefined {
  return candidates.find((candidate) => {
    switch (candidate.kind) {
      case CAPABILITY_CANDIDATE_KIND.mcpPreset:
        return (
          presetConnectionState(servers, candidate.id) === CANDIDATE_CONNECTION_STATE.connected
        );
      case CAPABILITY_CANDIDATE_KIND.mcpCustom:
        return urlConnectionState(servers, candidate.url) === CANDIDATE_CONNECTION_STATE.connected;
    }
  })?.title;
}

export function candidateAction(state: CandidateConnectionState): {
  readonly label: string;
  readonly interactive: boolean;
} {
  if (state === CANDIDATE_CONNECTION_STATE.connected)
    return { label: "Connected", interactive: false };
  if (state === CANDIDATE_CONNECTION_STATE.needsAuth)
    return { label: MCP_SIGN_IN_ACTION, interactive: true };
  return { label: "Connect", interactive: true };
}
