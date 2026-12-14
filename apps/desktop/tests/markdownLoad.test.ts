import { expect, test } from "bun:test";

test("settled and streaming messages stay readable if Markdown fails to load", () => {
  const probe = Bun.spawnSync([process.execPath, "tests/markdownLoadProbe.ts"], {
    cwd: `${import.meta.dir}/..`,
    stdout: "pipe",
    stderr: "pipe"
  });
  if (!probe.success) throw new Error(probe.stderr.toString());
  const html = probe.stdout.toString();
  expect(html).toContain("First\n\nSecond");
  expect(html).toContain("Still here");
  expect(html).toContain("Link label");
  expect(html).toContain("Couldn’t read source details.");
  expect(html).not.toContain("bubble");
  expect(html).not.toContain("turn1search1");
});
