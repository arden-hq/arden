import { useMemo, useState, type JSX } from "react";
import { mcpServersRemote } from "@/stores/server-lists";
import { mcpToolSource } from "@/features/settings/components/mcp/toolSource";
import { listToolsApi } from "@/api/settings";
import type { ToolCatalogEntry } from "@arden-hq/protocol/tools";
import { SearchInput } from "@/components/ui/SearchInput";
import {
  SettingsEmpty,
  SettingsError,
  SettingsSkeleton
} from "@/features/settings/components/SettingsPage";
import { ToolTable } from "@/features/settings/components/ToolSettingRow";
import { formatToolCount } from "@/features/settings/lib/toolCatalog";
import { settingsErrorMessage } from "@/features/settings/lib/settingsLoadState";
import { useCachedRead } from "@/hooks/useCachedRead";
import { userErrorText } from "@/lib/format/userErrorText";
import { quoted } from "@arden-hq/std/count";
import { Stack, Section } from "@/components/layout/Layout";

const SEARCH_THRESHOLD = 6;
const SOURCE_KEY_SEPARATOR = "\u0000";

const readSourceTools = async (sourceKey: string): Promise<ReadonlyArray<ToolCatalogEntry>> => {
  const sources = new Set(sourceKey.split(SOURCE_KEY_SEPARATOR));
  return (await listToolsApi()).tools.filter(
    (tool) => tool.source !== null && sources.has(tool.source)
  );
};

export function ToolsSection({ sources }: { sources: ReadonlyArray<string> }): JSX.Element {
  const [query, setQuery] = useState("");
  const servers = mcpServersRemote.useValue();
  const epoch = JSON.stringify(
    (servers ?? [])
      .filter((server) => sources.includes(mcpToolSource(server.name)))
      .map((server) => [server.name, server.status, server.tools])
  );
  const read = useCachedRead(sources.join(SOURCE_KEY_SEPARATOR), readSourceTools, { epoch });
  const tools = read.value ?? null;
  const loadError = read.loading || read.error === null ? null : userErrorText(read.error);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return tools ?? [];
    return (tools ?? []).filter((tool) =>
      [tool.name, tool.displayName, tool.description].join(" ").toLowerCase().includes(needle)
    );
  }, [query, tools]);

  return (
    <Section
      label="Tools"
      meta={tools === null ? <SettingsSkeleton width={48} /> : formatToolCount(tools.length)}
    >
      <Stack gap="md">
        {tools !== null && tools.length > SEARCH_THRESHOLD && (
          <SearchInput
            value={query}
            onChange={setQuery}
            placeholder="Search tools"
            trailing={
              filtered.length === tools.length ? undefined : formatToolCount(filtered.length)
            }
            className="settings-list-search"
          />
        )}
        {loadError !== null && (
          <SettingsError
            title="Couldn’t load this connection’s tools"
            message={settingsErrorMessage(loadError)}
            onRetry={() => void read.refresh()}
          />
        )}
        {loadError === null && tools !== null && filtered.length === 0 && (
          <SettingsEmpty
            title={query.trim() ? `No tools match ${quoted(query)}` : "No tools yet"}
            detail={query.trim() ? undefined : "Tools appear here once the connection is ready."}
          />
        )}
        {loadError === null && tools !== null && filtered.length > 0 && (
          <ToolTable tools={filtered} />
        )}
      </Stack>
    </Section>
  );
}
