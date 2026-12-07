import { describe, expect, test } from "bun:test";
import {
  GITHUB_CONNECTION,
  GITHUB_CONNECTION_SOURCE,
  MCP_ACCOUNT,
  MCP_PRESET_AUTH,
  MCP_PRESET_ID,
  MCP_SERVER_DETAIL,
  MCP_SERVER_PRESET,
  type GitHubConnectionState,
  type McpPreset,
  type McpPresetId,
  type McpServer
} from "@arden-hq/protocol/mcp";
import { MCP_PRESET_CATEGORY } from "@/actions/mcpSetup";
import {
  CATALOG_CATEGORY_ALL,
  availableCategoryTabs,
  filterAvailablePresets,
  resolveCategoryFilter,
  shouldShowCategoryTabs,
  splitPresetsByConnection
} from "@/features/settings/lib/connectionsCatalog";

const ALL_PRESET_IDS: ReadonlyArray<McpPresetId> = Object.values(MCP_PRESET_ID);

function presetOf(id: McpPresetId): McpPreset {
  return {
    id,
    title: id,
    description: `${id} tools`,
    servers: [],
    auth:
      id === "github"
        ? { type: MCP_PRESET_AUTH.token }
        : { type: MCP_PRESET_AUTH.oauth, clientType: "dynamic", scopes: [] },
    setupUrl: `https://example.com/${id}`
  };
}

function serverForPreset(id: McpPresetId): McpServer {
  return {
    name: id,
    enabled: true,
    status: "connected",
    tools: [],
    diagnostics: { kind: "clean" },
    events: [],
    preset: { kind: MCP_SERVER_PRESET.preset, id },
    account: { kind: MCP_ACCOUNT.unknown },
    detail: { kind: MCP_SERVER_DETAIL.quiet },
    transport: { type: "http", url: `https://mcp.${id}.example`, auth: "oauth", headerKeys: [] }
  };
}

const ALL_PRESETS: ReadonlyArray<McpPreset> = ALL_PRESET_IDS.map(presetOf);

const disconnectedGitHub: GitHubConnectionState = {
  connection: { kind: GITHUB_CONNECTION.disconnected }
};

const connectedGitHubState: GitHubConnectionState = {
  connection: {
    kind: GITHUB_CONNECTION.connected,
    source: GITHUB_CONNECTION_SOURCE.app,
    readOnly: true
  }
};

describe("connectionsCatalog", () => {
  test("splits connected presets from available catalog including GitHub token semantics", () => {
    const servers = [serverForPreset("linear"), serverForPreset("github")];

    const withoutGitHubCred = splitPresetsByConnection(ALL_PRESETS, servers, disconnectedGitHub);
    expect(withoutGitHubCred.connected.map((p) => p.id)).toEqual(["linear"]);
    expect(withoutGitHubCred.available.map((p) => p.id)).toContain("github");
    expect(withoutGitHubCred.available.length).toBe(11);

    const withGitHubCred = splitPresetsByConnection(ALL_PRESETS, servers, connectedGitHubState);
    expect(withGitHubCred.connected.map((p) => p.id)).toEqual(["github", "linear"]);
    expect(withGitHubCred.available.length).toBe(10);
  });

  test("builds category pill tabs with accurate counts and omits empty categories", () => {
    const allTabs = availableCategoryTabs(ALL_PRESETS);
    expect(allTabs).toEqual([
      { id: CATALOG_CATEGORY_ALL, label: "All", count: 12 },
      { id: MCP_PRESET_CATEGORY.engineering, label: "Engineering", count: 6 },
      { id: MCP_PRESET_CATEGORY.workspace, label: "Workspace", count: 3 },
      { id: MCP_PRESET_CATEGORY.data, label: "Data & payments", count: 3 }
    ]);

    const withoutData = ALL_PRESETS.filter(
      (preset) => !["stripe", "supabase", "posthog"].includes(preset.id)
    );
    const tabsWithoutData = availableCategoryTabs(withoutData);
    expect(tabsWithoutData).toEqual([
      { id: CATALOG_CATEGORY_ALL, label: "All", count: 9 },
      { id: MCP_PRESET_CATEGORY.engineering, label: "Engineering", count: 6 },
      { id: MCP_PRESET_CATEGORY.workspace, label: "Workspace", count: 3 }
    ]);
    expect(resolveCategoryFilter(MCP_PRESET_CATEGORY.data, tabsWithoutData)).toBe(
      CATALOG_CATEGORY_ALL
    );
  });

  test("hides category strip while searching, when 3 or fewer remain, or when only 1 category remains", () => {
    const allTabs = availableCategoryTabs(ALL_PRESETS);
    expect(shouldShowCategoryTabs(ALL_PRESETS, allTabs, "")).toBe(true);
    expect(shouldShowCategoryTabs(ALL_PRESETS, allTabs, "str")).toBe(false);

    const threePresets = [presetOf("stripe"), presetOf("slack"), presetOf("sentry")];
    expect(shouldShowCategoryTabs(threePresets, availableCategoryTabs(threePresets), "")).toBe(
      false
    );

    const engineeringOnly = [
      presetOf("github"),
      presetOf("gitlab"),
      presetOf("linear"),
      presetOf("sentry")
    ];
    expect(
      shouldShowCategoryTabs(engineeringOnly, availableCategoryTabs(engineeringOnly), "")
    ).toBe(false);
  });

  test("filters available presets by category unless searching across all categories", () => {
    expect(
      filterAvailablePresets(ALL_PRESETS, MCP_PRESET_CATEGORY.workspace, "").map((p) => p.id)
    ).toEqual(["granola", "notion", "slack"]);
    expect(
      filterAvailablePresets(ALL_PRESETS, MCP_PRESET_CATEGORY.data, "").map((p) => p.id)
    ).toEqual(["posthog", "stripe", "supabase"]);
    expect(
      filterAvailablePresets(ALL_PRESETS, MCP_PRESET_CATEGORY.workspace, "stripe").map((p) => p.id)
    ).toEqual(ALL_PRESETS.map((p) => p.id));
  });
});
