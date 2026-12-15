import fs from "node:fs";
import path from "node:path";
import { describe, expect, test } from "bun:test";
import {
  APPLE_APP,
  APPLE_APP_MODE,
  APPLE_APPS_STATUS,
  APPLE_APPS_UNAVAILABLE_REASON,
  APPLE_AUTOMATION_STATUS,
  APPLE_FDA_STATUS,
  APPLE_TCC_STATUS,
  DEFAULT_APPLE_APP_MODES
} from "@arden-hq/protocol/apple-apps";
import { TOUR_GROUP, TOUR_GROUP_VALUES, isTourGroup } from "@arden-hq/protocol/tools";
import { TOUR_REQUEST } from "@/actions/tour";
import {
  activeAppleAppCount,
  appleAppNeedsFullDiskAccess,
  connectedExternalLabels,
  isDynamicOAuthPreset,
  ONBOARDING_MCP_CONNECTIONS
} from "@/features/onboarding/components/firstRunCatalog";
import { spotGeometry } from "@/features/onboarding/tour/placement";
import {
  buildTourStops,
  reduceTour,
  TOUR_CLOSED,
  TOUR_STOPS_BY_REQUEST,
  tourNextLabel,
  type TourAnchor,
  type TourTargets
} from "@/features/onboarding/tour/tourMachine";

const ALL_TARGETS: TourTargets = () => ({ name: undefined });

function collectSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectSourceFiles(full));
    else if (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) out.push(full);
  }
  return out;
}

describe("walkthrough tour contract", () => {
  test("shared protocol tour groups match desktop TOUR_REQUEST", () => {
    expect(TOUR_REQUEST).toEqual(TOUR_GROUP);
    for (const group of TOUR_GROUP_VALUES) {
      expect(isTourGroup(group)).toBe(true);
      expect(TOUR_STOPS_BY_REQUEST[group].length).toBeGreaterThan(0);
    }
    expect(isTourGroup("can_do")).toBe(false);
    expect(isTourGroup("getting_around")).toBe(false);
  });

  test("full tour is strictly linear with zero duplicate anchors", () => {
    const stops = buildTourStops(TOUR_REQUEST.all, ALL_TARGETS);
    const anchors = stops.map((stop) => stop.anchor);
    expect(new Set(anchors).size).toBe(anchors.length);
    expect(stops.map((stop) => [stop.n, stop.total])).toEqual(
      stops.map((_, index) => [index + 1, stops.length])
    );
  });

  test("tasks-pill is cleanly skipped when absent", () => {
    const withoutTasks: TourTargets = (anchor) =>
      anchor === "tasks-pill" ? undefined : { name: undefined };
    const stops = buildTourStops(TOUR_REQUEST.all, withoutTasks);
    expect(stops.map((stop) => stop.anchor)).toEqual([
      "spaces",
      "create",
      "search",
      "space-pill",
      "composer",
      "app-menu"
    ]);
    expect(stops.map((stop) => `${stop.n}/${stop.total}`)).toEqual([
      "1/6",
      "2/6",
      "3/6",
      "4/6",
      "5/6",
      "6/6"
    ]);
  });

  test("tourNextLabel uses Next and Done cleanly", () => {
    const stops = buildTourStops(TOUR_REQUEST.composer, ALL_TARGETS);
    const first = reduceTour(TOUR_CLOSED, { type: "start", stops });
    expect(first.kind).toBe("open");
    if (first.kind !== "open") return;
    expect(tourNextLabel(first)).toBe("Next");
    const last = reduceTour(first, { type: "next" });
    expect(last.kind).toBe("open");
    if (last.kind !== "open") return;
    expect(tourNextLabel(last)).toBe("Done");
    expect(reduceTour(last, { type: "next" })).toEqual(TOUR_CLOSED);
  });

  test("every tour anchor exists as a data-tour token in desktop source", () => {
    const srcRoot = path.resolve(import.meta.dir, "..", "src");
    const sources = collectSourceFiles(srcRoot)
      .map((file) => fs.readFileSync(file, "utf8"))
      .join("\n");
    const anchors: readonly TourAnchor[] = TOUR_STOPS_BY_REQUEST[TOUR_REQUEST.all];
    for (const anchor of anchors) {
      const pattern = new RegExp(
        `(?:data-tour=["'][^"']*\\b${anchor}\\b[^"']*["']|MENU_TOUR\\s*=\\s*["'][^"']*\\b${anchor}\\b[^"']*["'])`
      );
      expect(sources).toMatch(pattern);
    }
  });

  test("sidebar spotlight placement clamps horizontally within narrow viewports", () => {
    const target = {
      left: 12,
      top: 80,
      right: 260,
      bottom: 120,
      width: 248,
      height: 40,
      x: 12,
      y: 80,
      toJSON: () => ({})
    };
    const geom = spotGeometry(
      target,
      8,
      { width: 336, height: 140 },
      { width: 520, height: 600 },
      288
    );
    expect(geom.px).toBeLessThanOrEqual(520 - 336 - 8);
    expect(geom.px).toBeGreaterThanOrEqual(8);
  });
});

describe("firstRunCatalog dynamic OAuth filter", () => {
  test("accepts dynamic OAuth presets and rejects token or confidential presets", () => {
    expect(ONBOARDING_MCP_CONNECTIONS.map((item) => item.id)).not.toContain("github");
    expect(
      isDynamicOAuthPreset({
        id: "linear",
        title: "Linear",
        description: "Issues",
        setupUrl: "https://linear.app",
        servers: [],
        auth: { type: "oauth", clientType: "dynamic", scopes: [] }
      })
    ).toBe(true);
    expect(
      isDynamicOAuthPreset({
        id: "github",
        title: "GitHub",
        description: "Repos",
        setupUrl: "https://github.com",
        servers: [],
        auth: { type: "token" }
      })
    ).toBe(false);
    expect(
      isDynamicOAuthPreset({
        id: "slack",
        title: "Slack",
        description: "Chat",
        setupUrl: "https://slack.com",
        servers: [],
        auth: { type: "oauth", clientType: "confidential", scopes: [] }
      })
    ).toBe(false);
  });

  test("ignores Apple apps when helper is unavailable and flags missing FDA for Notes and Messages", () => {
    expect(
      activeAppleAppCount({
        apple: {
          modes: DEFAULT_APPLE_APP_MODES,
          status: {
            kind: APPLE_APPS_STATUS.unavailable,
            reason: APPLE_APPS_UNAVAILABLE_REASON.helperMissing
          }
        },
        appleError: undefined,
        google: undefined,
        googleError: undefined,
        presets: undefined,
        servers: undefined,
        mcpError: undefined
      })
    ).toBe(0);

    const readyWithoutFda = {
      modes: { ...DEFAULT_APPLE_APP_MODES, notes: APPLE_APP_MODE.read },
      status: {
        kind: APPLE_APPS_STATUS.ready,
        checked_at: "2026-12-15T00:00:00.000Z",
        full_disk_access: APPLE_FDA_STATUS.denied,
        calendar: APPLE_TCC_STATUS.granted,
        reminders: APPLE_TCC_STATUS.granted,
        contacts: APPLE_TCC_STATUS.granted,
        notes: {
          read_sqlite: APPLE_FDA_STATUS.denied,
          automation: APPLE_AUTOMATION_STATUS.notAsked
        },
        messages: {
          read_sqlite: APPLE_FDA_STATUS.denied,
          automation: APPLE_AUTOMATION_STATUS.notAsked
        }
      }
    };
    expect(appleAppNeedsFullDiskAccess(APPLE_APP.notes, readyWithoutFda)).toBe(true);
    expect(appleAppNeedsFullDiskAccess(APPLE_APP.messages, readyWithoutFda)).toBe(false);
    expect(
      connectedExternalLabels({
        apple: readyWithoutFda,
        appleError: undefined,
        google: undefined,
        googleError: undefined,
        presets: undefined,
        servers: undefined,
        mcpError: undefined
      })
    ).toEqual([]);
  });
});
