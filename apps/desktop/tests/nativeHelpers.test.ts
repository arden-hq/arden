// Run: bun test (from apps/desktop). Where the compiled helpers are, and how the engine learns of one.
import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const { appleAppsHelper } = await import("../electron/daemon-environment.cjs");

test("the engine is told where the Calendar, Reminders and Contacts helper is", () => {
  const { ARDEN_APPLE_APPS_HELPER: helper } = appleAppsHelper({
    platform: "darwin",
    packaged: false
  });
  expect(helper).toBe(path.join(import.meta.dir, "../.cache/native/arden-apple"));
});

test("only macOS inside Electron gets the helper", () => {
  expect(appleAppsHelper({ platform: "linux", packaged: false })).toEqual({});
  expect(appleAppsHelper({ platform: "darwin", packaged: undefined })).toEqual({});
});

test("only native-helpers.cjs knows where the compiled helpers are", () => {
  const folder = path.join(import.meta.dir, "../electron");
  const offenders = readdirSync(folder, { recursive: true, encoding: "utf8" })
    .filter((name) => /\.c?js$/u.test(name) && !name.startsWith("vendor/"))
    .filter((name) => name !== "native-helpers.cjs")
    .filter((name) =>
      /\.cache\W+native|resourcesPath[^\n;]*native/u.test(
        readFileSync(path.join(folder, name), "utf8")
      )
    );
  expect(offenders).toEqual([]);
});
