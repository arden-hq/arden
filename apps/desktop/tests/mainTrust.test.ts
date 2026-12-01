import { describe, expect, it } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { createRendererTrust } from "../electron/main-trust.cjs";
import { rendererUrl } from "../electron/renderer-protocol.ts";

describe("packaged renderer IPC trust", () => {
  it("trusts every desktop app HTML entry including aside.html", () => {
    const srcDir = path.resolve(import.meta.dir, "../src");
    const appHtmlFiles = fs
      .readdirSync(srcDir)
      .filter((name) => name.endsWith(".html"))
      .sort();

    const trust = createRendererTrust({ devServerUrl: undefined, getMainWindow: () => null });

    expect(appHtmlFiles).toContain("aside.html");
    for (const file of appHtmlFiles) {
      expect(trust.isTrustedRendererUrl(rendererUrl(file))).toBe(true);
    }
    expect(trust.isTrustedRendererUrl(rendererUrl("visualization-frame.html"))).toBe(false);
    expect(trust.isVisualizationFrameUrl(rendererUrl("visualization-frame.html"))).toBe(true);
  });
});
