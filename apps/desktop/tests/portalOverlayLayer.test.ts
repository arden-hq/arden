import { expect, test } from "bun:test";

test("an open Dialog and an open Palette join the overlay stack once their portals mount", () => {
  const probe = Bun.spawnSync([process.execPath, "tests/portalOverlayLayerProbe.ts"], {
    cwd: `${import.meta.dir}/..`,
    stdout: "pipe",
    stderr: "pipe"
  });
  expect(probe.stdout.toString()).toBe("dialog true palette true");
});
