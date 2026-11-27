import path from "node:path";
import { tmpdir } from "node:os";
import { nativeHelper } from "./native-helpers.ts";

function desktopProfile(): Record<string, string> {
  try {
    const { app } = require("electron") as typeof import("electron");
    return typeof app?.getPath === "function"
      ? { ARDEN_DESKTOP_PROFILE: app.getPath("userData") }
      : {};
  } catch {
    return {};
  }
}

export function appleAppsHelper({
  packaged
}: {
  packaged: boolean | undefined;
}): Record<string, string> {
  if (packaged === undefined) return {};
  return { ARDEN_APPLE_APPS_HELPER: nativeHelper("arden-apple", { packaged }) };
}

function appPackaged(): boolean | undefined {
  try {
    const { app } = require("electron") as typeof import("electron");
    return typeof app?.isPackaged === "boolean" ? app.isPackaged : undefined;
  } catch {
    return undefined;
  }
}

export function daemonEnvironment(): NodeJS.ProcessEnv {
  return {
    NODE_USE_SYSTEM_CA: "1",
    ...process.env,
    ...appleAppsHelper({ packaged: appPackaged() }),
    ...desktopProfile(),
    ARDEN_DESKTOP_PROCESS_PID: String(process.pid),
    NODE_ENV: process.env.NODE_ENV ?? "production",
    NODE_COMPILE_CACHE:
      process.env.NODE_COMPILE_CACHE ?? path.join(tmpdir(), "arden-node-compile-cache")
  };
}
