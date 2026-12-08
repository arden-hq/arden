import type { ToolAction, ToolCatalogEntry } from "@arden-hq/protocol/tools";
import { countOf, quoted } from "@arden-hq/std/count";
import { useMemo, useState, type JSX } from "react";
import { listToolsApi } from "@/api/settings";
import { BookOpen01, Pencil, SquarePen, Zap } from "@/components/icons";
import { Section, Stack } from "@/components/layout/Layout";
import { SettingsRows } from "@/components/layout/SettingsRows";
import { Text } from "@/components/layout/Text";
import { ClampedText } from "@/components/ui/ClampedText";
import { SearchInput } from "@/components/ui/SearchInput";
import { Toolbar } from "@/components/ui/Toolbar";
import { toolDisplayName } from "@/domain/activity/toolTitle";
import { useQuery } from "@tanstack/react-query";
import {
  SettingsDataRow,
  SettingsEmpty,
  SettingsError,
  SettingsSkeleton,
  SettingsSkeletonRows
} from "@/features/settings/components/SettingsPage";
import { queryClient } from "@/lib/data/queryClient";
import { userErrorText } from "@/lib/format/userErrorText";
import { ICON } from "@/lib/theme/icons";
import { mcpServersRemote } from "@/stores/server-lists";

const NO_TOOLS: ToolCatalogEntry[] = [];
const SOURCE_SEP = "\u0000";
const ACCESS: Record<ToolAction, { label: string; Icon: typeof BookOpen01 }> = {
  read: { label: "Read", Icon: BookOpen01 },
  draft: { label: "Draft", Icon: Pencil },
  write: { label: "Write", Icon: SquarePen },
  execute: { label: "Run", Icon: Zap }
};
const TOOL_SOURCE_LABEL: Record<string, string> = {
  builtin: "Built in",
  built_in: "Built in",
  sessions: "Chats"
};

const readTools = async () => [...(await listToolsApi()).tools];
const readSourceTools = async (key: string) => {
  const sources = new Set(key.split(SOURCE_SEP));
  return (await listToolsApi()).tools.filter((t) => t.source !== null && sources.has(t.source));
};

function formatSource(source: string): string {
  const norm = source.replace(/^_+/, "");
  if (norm in TOOL_SOURCE_LABEL) return TOOL_SOURCE_LABEL[norm] ?? "Unknown";
  const label = norm.replaceAll("_", " ");
  return label ? `${label.charAt(0).toUpperCase()}${label.slice(1)}` : "Unknown";
}

function ToolTable({ tools }: { tools: ReadonlyArray<ToolCatalogEntry> }): React.JSX.Element {
  return (
    <SettingsRows>
      {tools.map((tool) => {
        const access = ACCESS[tool.effectivePolicy.action];
        return (
          <SettingsDataRow
            key={tool.name}
            columns="tool"
            wrap
            title={toolDisplayName(tool.displayName)}
            sub={
              tool.description ? <ClampedText lines={2}>{tool.description}</ClampedText> : undefined
            }
            cell={
              <Text as="div" size="body" tone="muted">
                <Stack row nowrap gap="snug">
                  <access.Icon size={ICON.XS} aria-hidden="true" />
                  {access.label}
                </Stack>
              </Text>
            }
          />
        );
      })}
    </SettingsRows>
  );
}

export function ToolsSection({ sources }: { sources: ReadonlyArray<string> }): JSX.Element {
  const [query, setQuery] = useState("");
  const servers = mcpServersRemote.useValue();
  const epoch = JSON.stringify(
    (servers ?? [])
      .filter((s) => sources.includes(`mcp:${s.name}`))
      .map((s) => [s.name, s.status, s.tools])
  );
  const read = useQuery(
    {
      queryKey: ["source-tools", ...sources, epoch],
      queryFn: () => readSourceTools(sources.join(SOURCE_SEP))
    },
    queryClient
  );
  const tools = read.data ?? null;
  const loadError = read.isFetching || read.error === null ? null : userErrorText(read.error);
  const needle = query.trim().toLowerCase();
  const filtered = useMemo(
    () =>
      needle
        ? (tools ?? []).filter((t) =>
            [t.name, t.displayName, t.description].join(" ").toLowerCase().includes(needle)
          )
        : (tools ?? []),
    [needle, tools]
  );

  return (
    <Section
      label="Tools"
      meta={tools === null ? <SettingsSkeleton width={48} /> : countOf(tools.length, "tool")}
    >
      <Stack gap="md">
        {tools !== null && tools.length > 6 && (
          <Toolbar label="Find tools">
            <SearchInput
              value={query}
              onChange={setQuery}
              placeholder="Search tools"
              trailing={
                filtered.length === tools.length ? undefined : countOf(filtered.length, "tool")
              }
              fill
            />
          </Toolbar>
        )}
        {loadError !== null && (
          <SettingsError
            title="Couldn’t load this connection’s tools"
            message={loadError}
            onRetry={() => void read.refetch()}
          />
        )}
        {loadError === null && tools !== null && filtered.length === 0 && (
          <SettingsEmpty
            title={query.trim() ? `No tools match ${quoted(query)}` : "No tools yet"}
          />
        )}
        {loadError === null && tools !== null && filtered.length > 0 && (
          <ToolTable tools={filtered} />
        )}
      </Stack>
    </Section>
  );
}

export function ToolsTab(): React.JSX.Element {
  const read = useQuery({ queryKey: ["tools"], queryFn: readTools }, queryClient);
  const loadError = read.isFetching || read.error === null ? null : userErrorText(read.error);
  const tools = read.error === null ? (read.data ?? null) : NO_TOOLS;
  const [query, setQuery] = useState("");

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const owned = (tools ?? []).filter((t) => !t.source?.startsWith("mcp:"));
    return needle
      ? owned.filter((t) =>
          [t.name, t.displayName, t.description, t.source ?? ""]
            .join(" ")
            .toLowerCase()
            .includes(needle)
        )
      : owned;
  }, [tools, query]);

  const groups = useMemo(() => {
    const out = new Map<string, ToolCatalogEntry[]>();
    for (const tool of filtered) {
      const source = tool.source || "unknown";
      const list = out.get(source);
      if (list) list.push(tool);
      else out.set(source, [tool]);
    }
    return Array.from(out.entries()).sort(([a], [b]) => a.localeCompare(b));
  }, [filtered]);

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
              : countOf(filtered.length, "tool")
          }
          fill
        />
      </Toolbar>
      {loadError !== null && (
        <SettingsError
          title="Couldn’t load tools"
          message="Arden didn’t answer. Try again."
          onRetry={() => void read.refetch()}
        />
      )}
      {loadError === null && tools === null && (
        <SettingsSkeletonRows columns="tool" title={140} sub={320} />
      )}
      {loadError === null && tools !== null && groups.length === 0 && (
        <SettingsEmpty
          title={query.trim() ? `No tools match ${quoted(query.trim())}` : "No tools yet"}
        />
      )}
      {groups.map(([source, items]) => (
        <Section key={source} label={formatSource(source)} meta={countOf(items.length, "tool")}>
          <ToolTable tools={items} />
        </Section>
      ))}
    </>
  );
}
