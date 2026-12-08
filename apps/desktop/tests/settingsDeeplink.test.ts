import { describe, expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { resolveAppDestinationRefIn } from "@/actions/appDestinationRef";
import {
  APPLE_APP_ANCHOR,
  CONNECTION_EVENTS_ANCHOR,
  GOOGLE_SERVICE_ANCHOR,
  MCP_PRESET_ANCHOR,
  connectionsViewForTarget,
  fallbackAnchorForTarget
} from "@/features/settings/lib/settingsTarget";
import { APP_SETTINGS_TARGETS } from "@/lib/navigation/appDestination";
import { useStore } from "@/stores";
import { navigationRequestFromToolResultData } from "@/stores/navigation-request";
import { reduceOpenPanel } from "@/stores/workspace";

function collectTsxFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...collectTsxFiles(full));
    else if (entry.name.endsWith(".tsx")) files.push(full);
  }
  return files;
}

describe("desktop settings deeplink plumbing", () => {
  it("increments arrival monotonically and normalizes owning tab in reduceOpenPanel", () => {
    const first = reduceOpenPanel(
      { workspace: null },
      { panel: "settings", tab: null, target: "gmail-events" }
    );
    expect(first.workspace).toEqual({
      panel: "settings",
      tab: "integrations",
      target: "gmail-events",
      arrival: 1
    });

    const repeat = reduceOpenPanel(first, {
      panel: "settings",
      tab: "integrations",
      target: "gmail-events"
    });
    expect(repeat.workspace).toEqual({
      panel: "settings",
      tab: "integrations",
      target: "gmail-events",
      arrival: 2
    });

    const moved = reduceOpenPanel(repeat, {
      panel: "settings",
      tab: "advanced",
      target: "appearance-updates"
    });
    expect(moved.workspace).toEqual({
      panel: "settings",
      tab: "appearance",
      target: "appearance-updates",
      arrival: 3
    });
  });

  it("maps every integrations settings target to a concrete ConnectionsTab view", () => {
    const integrationTargets = Object.values(APP_SETTINGS_TARGETS).filter(
      (meta) => meta.tab === "integrations"
    );
    expect(integrationTargets.length).toBeGreaterThan(20);
    for (const meta of integrationTargets) {
      expect(connectionsViewForTarget(meta.id)).not.toBeNull();
    }
    expect(connectionsViewForTarget("gmail-events")).toEqual({ kind: "google", service: "gmail" });
    expect(connectionsViewForTarget("apple-messages-events")).toEqual({ kind: "list" });
    expect(connectionsViewForTarget("github-events")).toEqual({ kind: "preset", id: "github" });
    expect(connectionsViewForTarget("usage-limits")).toBeNull();
  });

  it("binds every registered AppSettingsTargetId to a real Settings anchor", () => {
    const settingsComponentsDir = join(
      import.meta.dir,
      "../src/features/settings/components"
    );
    const source = collectTsxFiles(settingsComponentsDir)
      .map((file) => readFileSync(file, "utf8"))
      .join("\n");

    const mappedAnchors = new Set<string>([
      ...Object.values(GOOGLE_SERVICE_ANCHOR),
      ...Object.values(APPLE_APP_ANCHOR),
      ...Object.values(MCP_PRESET_ANCHOR),
      ...Object.values(CONNECTION_EVENTS_ANCHOR)
    ]);

    const missing: string[] = [];
    for (const meta of Object.values(APP_SETTINGS_TARGETS)) {
      if (mappedAnchors.has(meta.id)) continue;
      if (source.includes(`"${meta.id}"`)) continue;
      missing.push(meta.id);
    }
    expect(missing).toEqual([]);
  });

  it("provides fallback anchors for conditional event targets", () => {
    expect(fallbackAnchorForTarget("gmail-events")).toBe("gmail");
    expect(fallbackAnchorForTarget("google-calendar-events")).toBe("google-calendar");
    expect(fallbackAnchorForTarget("github-events")).toBe("github");
    expect(fallbackAnchorForTarget("apple-messages-events")).toBe("apple-messages");
    expect(fallbackAnchorForTarget("gmail")).toBeNull();
  });

  it("resolves settings refs with and without exact targets", () => {
    const state = useStore.getState();
    expect(
      resolveAppDestinationRefIn(
        state,
        { kind: "settings", tab: "integrations", target: "apple-messages-events" },
        undefined
      )
    ).toEqual({
      kind: "settings",
      tab: { kind: "target", tab_id: "integrations", target_id: "apple-messages-events" }
    });

    expect(
      resolveAppDestinationRefIn(state, { kind: "settings", tab: "vault" }, undefined)
    ).toEqual({
      kind: "settings",
      tab: { kind: "tab", tab_id: "vault" }
    });
  });

  it("decodes settings tool result navigation payloads for targets, aliases, and legacy tabs", () => {
    expect(
      navigationRequestFromToolResultData({
        navigation: {
          label: "Open Gmail events",
          destination: { kind: "settings", target: "gmail-events" }
        }
      })
    ).toEqual({
      label: "Open Gmail events",
      destination: { kind: "settings", tab: "integrations", target: "gmail-events" }
    });

    expect(
      navigationRequestFromToolResultData({
        navigation: {
          label: "Open Messages watch",
          destination: { kind: "settings", target: "imessage-events" }
        }
      })
    ).toEqual({
      label: "Open Messages watch",
      destination: { kind: "settings", tab: "integrations", target: "apple-messages-events" }
    });

    expect(
      navigationRequestFromToolResultData({
        navigation: {
          label: "Open Connections",
          destination: { kind: "settings", tab: "connections" }
        }
      })
    ).toEqual({
      label: "Open Connections",
      destination: { kind: "settings", tab: "integrations" }
    });
  });
});
