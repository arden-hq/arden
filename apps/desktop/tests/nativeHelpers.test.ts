import { expect, test } from "bun:test";

const { appleAppsHelper } = await import("../electron/daemon-environment.cjs");
const { nativeHelper } = await import("../electron/native-helpers.cjs");

test("the engine is told where the Calendar, Reminders and Contacts helper is", () => {
  const { ARDEN_APPLE_APPS_HELPER: helper } = appleAppsHelper({
    platform: "darwin",
    packaged: false
  });
  expect(helper).toBe(nativeHelper("arden-apple", { packaged: false }));
});

test("only macOS inside Electron gets the helper", () => {
  expect(appleAppsHelper({ platform: "linux", packaged: false })).toEqual({});
  expect(appleAppsHelper({ platform: "darwin", packaged: undefined })).toEqual({});
});
