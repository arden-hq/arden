import type { GitHubConnectionState, McpPreset, McpServer } from "@arden-hq/protocol/mcp";
import {
  MCP_PRESET_CATEGORIES,
  connectedGitHub,
  isServerOfPreset,
  mcpPresetCategory,
  type McpPresetCategory
} from "@/actions/mcpSetup";

export const CATALOG_CATEGORY_ALL = "all" as const;

export type CatalogCategoryFilter = typeof CATALOG_CATEGORY_ALL | McpPresetCategory;

export interface CatalogCategoryTab {
  readonly id: CatalogCategoryFilter;
  readonly label: string;
  readonly count: number;
}

const MIN_PRESETS_FOR_CATEGORY_TABS = 4;

export function isPresetConnected(
  preset: McpPreset,
  servers: ReadonlyArray<McpServer>,
  github: GitHubConnectionState | undefined
): boolean {
  const presetServers = servers.filter((server) => isServerOfPreset(server, preset.id));
  if (preset.auth.type === "token") {
    return connectedGitHub(github) !== undefined && presetServers.length > 0;
  }
  return presetServers.length > 0;
}

export function splitPresetsByConnection(
  presets: ReadonlyArray<McpPreset>,
  servers: ReadonlyArray<McpServer>,
  github: GitHubConnectionState | undefined
): {
  readonly connected: ReadonlyArray<McpPreset>;
  readonly available: ReadonlyArray<McpPreset>;
} {
  const connected: McpPreset[] = [];
  const available: McpPreset[] = [];
  for (const preset of presets) {
    if (isPresetConnected(preset, servers, github)) connected.push(preset);
    else available.push(preset);
  }
  return { connected, available };
}

export function availableCategoryTabs(
  availablePresets: ReadonlyArray<McpPreset>
): ReadonlyArray<CatalogCategoryTab> {
  const categoryTabs: CatalogCategoryTab[] = [];
  for (const category of MCP_PRESET_CATEGORIES) {
    const count = availablePresets.filter(
      (preset) => mcpPresetCategory(preset.id) === category.id
    ).length;
    if (count > 0) {
      categoryTabs.push({ id: category.id, label: category.label, count });
    }
  }
  return [
    { id: CATALOG_CATEGORY_ALL, label: "All", count: availablePresets.length },
    ...categoryTabs
  ];
}

export function shouldShowCategoryTabs(
  availablePresets: ReadonlyArray<McpPreset>,
  tabs: ReadonlyArray<CatalogCategoryTab>,
  needle: string
): boolean {
  return (
    needle === "" && availablePresets.length >= MIN_PRESETS_FOR_CATEGORY_TABS && tabs.length > 2
  );
}

export function resolveCategoryFilter(
  category: CatalogCategoryFilter,
  tabs: ReadonlyArray<CatalogCategoryTab>
): CatalogCategoryFilter {
  return tabs.some((tab) => tab.id === category) ? category : CATALOG_CATEGORY_ALL;
}

export function filterAvailablePresets(
  availablePresets: ReadonlyArray<McpPreset>,
  category: CatalogCategoryFilter,
  needle: string
): ReadonlyArray<McpPreset> {
  if (needle !== "" || category === CATALOG_CATEGORY_ALL) return availablePresets;
  return availablePresets.filter((preset) => mcpPresetCategory(preset.id) === category);
}
