import { SettingsRows } from "@/components/layout/SettingsRows";
import { useMemo, useState } from "react";
import { Toolbar } from "@/components/ui/Toolbar";
import { listToolsApi } from "@/api/settings";
import type { ToolCatalogEntry } from "@arden-hq/protocol/tools";
import { useCachedRead } from "@/hooks/useCachedRead";
import { ToolTable } from "@/features/settings/components/ToolSettingRow";
import { Section } from "@/components/layout/Layout";
import {
  SettingsDataRow,
  SettingsEmpty,
  SettingsError,
  SettingsSkeleton
} from "@/features/settings/components/SettingsPage";
import { SearchInput } from "@/components/ui/SearchInput";
import { formatToolCount, filterArdenOwnedTools } from "@/features/settings/lib/toolCatalog";
import { userErrorText } from "@/lib/format/userErrorText";
import { quoted } from "@arden-hq/std/count";

const NO_TOOLS: ToolCatalogEntry[] = [];
const readTools = async (): Promise<ToolCatalogEntry[]> => [...(await listToolsApi()).tools];

export function ToolsTab(): React.JSX.Element {
  const read = useCachedRead("tools", readTools);
  const loadError = read.loading || read.error === null ? null : userErrorText(read.error);
  const tools = read.error === null ? (read.value ?? null) : NO_TOOLS;
  const [query, setQuery] = useState("");

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const ownedTools = filterArdenOwnedTools(tools ?? []);
    if (!needle) return ownedTools;
    return ownedTools.filter((tool) =>
      [tool.name, tool.displayName, tool.description, tool.source ?? ""]
        .join(" ")
        .toLowerCase()
        .includes(needle)
    );
  }, [tools, query]);

  const groups = useMemo(() => {
    const out = new Map<string, ToolCatalogEntry[]>();
    for (const tool of filtered) {
      const source = tool.source || "unknown";
      const group = out.get(source);
      if (group) group.push(tool);
      else out.set(source, [tool]);
    }
    return Array.from(out.entries()).sort(([a], [b]) => a.localeCompare(b));
  }, [filtered]);

  const trimmedQuery = query.trim();

  return (
    <>
      <Toolbar label="Find tools">
        <SearchInput
          value={query}
          onChange={setQuery}
          placeholder="Search tools"
          trailing={
            tools === null || filtered.length === tools.length
              ? undefined
              : formatToolCount(filtered.length)
          }
          className="settings-list-search"
        />
      </Toolbar>

      {loadError !== null && (
        <SettingsError
          title="Couldn’t load tools"
          message="Arden didn’t answer. Try again."
          onRetry={() => void read.refresh()}
        />
      )}
      {loadError === null && tools === null && (
        <SettingsRows>
          {[0, 1, 2].map((index) => (
            <SettingsDataRow
              key={index}
              columns="tool"
              title={<SettingsSkeleton width={140} />}
              sub={<SettingsSkeleton width={320} />}
            />
          ))}
        </SettingsRows>
      )}
      {loadError === null && tools !== null && groups.length === 0 && (
        <SettingsEmpty
          title={trimmedQuery ? `No tools match ${quoted(trimmedQuery)}` : "No tools yet"}
        />
      )}
      {groups.map(([source, items]) => (
        <Section key={source} label={formatSource(source)} meta={formatToolCount(items.length)}>
          <ToolTable tools={items} />
        </Section>
      ))}
    </>
  );
}

const TOOL_SOURCE_LABEL: ReadonlyMap<string, string> = new Map([
  ["builtin", "Built in"],
  ["built_in", "Built in"],
  ["sessions", "Chats"]
]);

function formatSource(source: string): string {
  const normalized = source.replace(/^_+/, "");
  const known = TOOL_SOURCE_LABEL.get(normalized);
  if (known !== undefined) return known;
  const label = normalized.replaceAll("_", " ");
  return label ? `${label.charAt(0).toUpperCase()}${label.slice(1)}` : "Unknown";
}
