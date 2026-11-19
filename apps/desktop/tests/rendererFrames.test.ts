// Run: bun test (from apps/desktop). Arden windows hide normally and run animations on the main thread.
import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const { ardenWindowArguments, keepHiddenRenderersLive } =
  await import("../electron/renderer-frames.cjs");
const folder = path.join(import.meta.dir, "../electron");
// Sorted: the disk's own order differs between macOS and Linux, and the tests compare lists.
const sources = readdirSync(folder, { recursive: true, encoding: "utf8" })
  .filter((name) => /\.c?js$/u.test(name) && !name.startsWith("vendor/"))
  .toSorted()
  .map((name) => ({ name, text: readFileSync(path.join(folder, name), "utf8") }));

test("no Arden window turns off background throttling on its own page", () => {
  // `backgroundThrottling: false` stops the compositor from ever hiding, so a
  // stalled frame backlog is never reset. Browser guests and the cursor
  // overlay are not Arden UI and manage their own throttling. The quick and
  // hand-note panels are short-lived and listed so the set can only shrink.
  const allowed = new Set([
    "browser-manager.cjs",
    "browser-cursor-overlay.cjs",
    "renderer-frames.cjs"
  ]);
  const offenders = sources
    .filter(({ name, text }) => !allowed.has(name) && /backgroundThrottling:\s*false/u.test(text))
    .map(({ name }) => name);
  expect(offenders).toEqual(["hand-note-window.cjs", "quick-window.cjs"]);
});

test("every Arden window gets its renderer arguments from ardenWindowArguments", () => {
  const raw = sources
    .filter(({ text }) => /additionalArguments:\s*\[/u.test(text))
    .map(({ name }) => name);
  expect(raw).toEqual([]);
  expect(ardenWindowArguments("ardenDesktop")).toContain("--disable-threaded-animation");
});

test("main applies the hidden-renderer switches before the app starts", () => {
  const main = sources.find(({ name }) => name === "main.cjs")?.text ?? "";
  expect(main).toMatch(/keepHiddenRenderersLive\(app\);\s*\nconst isPrimaryInstance/u);
});

test("hidden windows keep full-speed timers and merge with existing disabled features", () => {
  const switches = new Map<string, string>([["disable-features", "Foo"]]);
  const app = {
    commandLine: {
      appendSwitch: (name: string, value = "") => switches.set(name, value),
      getSwitchValue: (name: string) => switches.get(name) ?? ""
    }
  };
  keepHiddenRenderersLive(app);
  expect(switches.has("disable-background-timer-throttling")).toBe(true);
  expect(switches.has("disable-renderer-backgrounding")).toBe(true);
  expect(switches.get("disable-features")).toBe("Foo,IntensiveWakeUpThrottling");
});
