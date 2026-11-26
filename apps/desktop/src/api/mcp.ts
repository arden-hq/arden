import {
  type GitHubConnectionState,
  type McpOAuthStartResponse,
  type McpPreset,
  type McpPresetId,
  type McpPresetInstallResponse,
  type McpServer,
  type McpServerInput,
  type McpServerUpdate,
  mcpDecoders,
  mcpRequests,
  mcpRoutes
} from "@arden-hq/protocol/mcp";
import { apiDecoded } from "@/api/core";

export async function listMcpServers(): Promise<ReadonlyArray<McpServer>> {
  const response = await apiDecoded(mcpRoutes.collection, mcpDecoders.list);
  return response.servers;
}

export async function listMcpPresets(): Promise<ReadonlyArray<McpPreset>> {
  const response = await apiDecoded(mcpRoutes.presets, mcpDecoders.presets);
  return response.presets;
}

export async function installMcpPreset(presetId: McpPresetId): Promise<McpPresetInstallResponse> {
  return apiDecoded(mcpRoutes.installPreset(presetId), mcpDecoders.installed, { method: "POST" });
}

export async function createMcpServer(input: McpServerInput): Promise<McpServer> {
  return apiDecoded(mcpRoutes.collection, mcpDecoders.server, {
    method: "POST",
    body: mcpRequests.create(input)
  });
}

export async function updateMcpServer(name: string, update: McpServerUpdate): Promise<McpServer> {
  return apiDecoded(mcpRoutes.server(name), mcpDecoders.server, {
    method: "PUT",
    body: mcpRequests.update(update)
  });
}

export async function setMcpServerEnabled(name: string, enabled: boolean): Promise<McpServer> {
  return apiDecoded(mcpRoutes.enabled(name), mcpDecoders.server, {
    method: "PUT",
    body: mcpRequests.setEnabled(enabled)
  });
}

export async function reconnectMcpServer(name: string): Promise<McpServer> {
  return apiDecoded(mcpRoutes.reconnect(name), mcpDecoders.server, { method: "POST" });
}

export async function startMcpOAuth(name: string): Promise<McpOAuthStartResponse> {
  return apiDecoded(mcpRoutes.oauth(name), mcpDecoders.oauth, { method: "POST" });
}

export type McpOfferRecord = ReturnType<typeof mcpDecoders.offers>["offers"][number];

export async function listMcpOffers(sessionId: string): Promise<ReadonlyArray<McpOfferRecord>> {
  const response = await apiDecoded(mcpRoutes.offers(sessionId), mcpDecoders.offers);
  return response.offers;
}

export async function declineMcpOffer(sessionId: string, toolCallId: string): Promise<void> {
  await apiDecoded(mcpRoutes.declineOffer, mcpDecoders.offerDeclined, {
    method: "POST",
    body: mcpRequests.declineOffer(sessionId, toolCallId)
  });
}

export async function removeMcpServer(name: string): Promise<void> {
  await apiDecoded(mcpRoutes.server(name), mcpDecoders.removed, { method: "DELETE" });
}

export async function getGitHubConnection(): Promise<GitHubConnectionState> {
  return apiDecoded(mcpRoutes.github, mcpDecoders.github);
}

export async function connectGitHub(token: string): Promise<GitHubConnectionState> {
  return apiDecoded(mcpRoutes.githubConnect, mcpDecoders.github, {
    method: "POST",
    body: mcpRequests.githubConnect({ token })
  });
}

export async function setGitHubReadOnly(readOnly: boolean): Promise<GitHubConnectionState> {
  return apiDecoded(mcpRoutes.githubReadOnly, mcpDecoders.github, {
    method: "PUT",
    body: mcpRequests.githubReadOnly(readOnly)
  });
}

export async function disconnectGitHub(): Promise<GitHubConnectionState> {
  return apiDecoded(mcpRoutes.github, mcpDecoders.github, { method: "DELETE" });
}
