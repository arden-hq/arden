import { useAsyncWork } from "@/lib/react/useAsyncWork";
import type { ConfigSettings } from "@arden-hq/protocol/config";
import type { McpServer } from "@arden-hq/protocol/mcp";
import type { ModelCatalog } from "@arden-hq/protocol/models";
import { listAutomationsApi } from "@/api/automations";
import { listArchivedSpacesApi } from "@/api/spaces";
import { listMcpServers } from "@/api/mcp";
import type { ArchivedSession } from "@/api/sessions";
import { listArchivedSessionsApi } from "@/api/sessions";
import { getServerConfig, getServerModels } from "@/api/settings";
import type { Automation, Space } from "@/api/types";
import { createRemoteValue } from "@/lib/data/remoteValue";
import { replaceEqualDeep } from "@/lib/data/structuralSharing";

export const serverConfigRemote = createRemoteValue<ConfigSettings>({
  name: "server-config",
  read: getServerConfig
});

export const serverModelsRemote = createRemoteValue<ModelCatalog>({
  name: "server-models",
  read: getServerModels
});

export const mcpServersRemote = createRemoteValue<McpServer[]>({
  name: "mcp-servers",
  read: async () => [...(await listMcpServers())]
});

export function useMcpServers(): McpServer[] | null {
  const servers = mcpServersRemote.useValue();
  useAsyncWork(() => {
    if (servers === null) void mcpServersRemote.refresh().catch(() => undefined);
  }, [servers]);
  return servers;
}

export const automationsRemote = createRemoteValue<Automation[]>({
  name: "automations",
  read: listAutomationsApi,
  share: replaceEqualDeep
});

export function useAutomations(): Automation[] | null {
  const automations = automationsRemote.useValue();
  useAsyncWork(() => {
    if (automations === null) void automationsRemote.refresh().catch(() => undefined);
  }, [automations]);
  return automations;
}

export const archivedSessionsRemote = createRemoteValue<ArchivedSession[]>({
  name: "archived-sessions",
  read: listArchivedSessionsApi
});

export const archivedSpacesRemote = createRemoteValue<Space[]>({
  name: "archived-spaces",
  read: listArchivedSpacesApi
});
