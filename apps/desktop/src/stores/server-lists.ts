import type { ConfigSettings } from "@arden-hq/protocol/config";
import type { McpServer } from "@arden-hq/protocol/mcp";
import type { ModelCatalog } from "@arden-hq/protocol/models";
import { listAutomationsApi } from "@/api/automations";
import { listArchivedSpacesApi } from "@/api/spaces";
import { listMcpServers } from "@/api/mcp";
import type { ArchivedSession } from "@/api/sessions";
import { listArchivedSessionsApi } from "@/api/sessions";
import { getServerConfig, getServerModels } from "@/api/settings";
import { listArchivedWikiPages, type WikiPageSummary } from "@/api/wiki";
import type { Automation, Space } from "@/api/types";
import { createRemoteValue, type RemoteValue } from "@/lib/data/queryClient";
import { replaceEqualDeep } from "@/lib/data/structuralSharing";

export const serverConfigRemote: RemoteValue<ConfigSettings> = createRemoteValue<ConfigSettings>({
  name: "server-config",
  read: getServerConfig
});

export const serverModelsRemote: RemoteValue<ModelCatalog> = createRemoteValue<ModelCatalog>({
  name: "server-models",
  read: getServerModels
});

export const mcpServersRemote: RemoteValue<McpServer[]> = createRemoteValue<McpServer[]>({
  name: "mcp-servers",
  read: async () => [...(await listMcpServers())]
});

export function useMcpServers(): McpServer[] | null {
  return mcpServersRemote.useEntry().value;
}

export const automationsRemote: RemoteValue<Automation[]> = createRemoteValue<Automation[]>({
  name: "automations",
  read: listAutomationsApi,
  share: replaceEqualDeep
});

export function useAutomations(): Automation[] | null {
  return automationsRemote.useEntry().value;
}

export const archivedSessionsRemote: RemoteValue<ArchivedSession[]> = createRemoteValue<
  ArchivedSession[]
>({
  name: "archived-sessions",
  read: listArchivedSessionsApi
});

export const archivedSpacesRemote: RemoteValue<Space[]> = createRemoteValue<Space[]>({
  name: "archived-spaces",
  read: listArchivedSpacesApi
});

export const archivedWikiPagesRemote: RemoteValue<WikiPageSummary[]> = createRemoteValue<
  WikiPageSummary[]
>({
  name: "archived-wiki-pages",
  read: async () => [...(await listArchivedWikiPages()).pages]
});
