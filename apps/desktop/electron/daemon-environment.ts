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

const DAEMON_ENV_ALLOWLIST: ReadonlySet<string> = new Set([
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "PATH",
  "TMPDIR",
  "TEMP",
  "TMP",
  "TZ",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TERM",
  "COLORTERM",
  "__CF_USER_TEXT_ENCODING",
  "XDG_CONFIG_HOME",
  "XDG_CACHE_HOME",
  "XDG_DATA_HOME",
  "XDG_STATE_HOME",
  "XDG_RUNTIME_DIR",
  "SSH_AUTH_SOCK",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "no_proxy",
  "ALL_PROXY",
  "all_proxy",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "NODE_EXTRA_CA_CERTS",
  "NODE_USE_SYSTEM_CA",
  "DISPLAY",
  "WAYLAND_DISPLAY",
  "DBUS_SESSION_BUS_ADDRESS",
  "ARDEN_HOST",
  "ARDEN_PORT",
  "ARDEN_VERSION",
  "ARDEN_DATABASE_PATH",
  "ARDEN_LLAMA_SERVER",
  "ARDEN_RELAY_URL",
  "ARDEN_RELAY_PHONE_URL",
  "ARDEN_CHAT_OPEN_TRACE",
  "ARDEN_TIMERS_AT_ONCE",
  "ARDEN_SQL_SCAN_LOG",
  "ARDEN_SQL_SLOW_LOG",
  "ARDEN_SQL_SLOW_MS",
  "ARDEN_IDLE_COMPACTION_AFTER_MS"
]);

function pickAllowedEnv(sourceEnv: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const filtered: NodeJS.ProcessEnv = {};
  for (const name of DAEMON_ENV_ALLOWLIST) {
    const value = sourceEnv[name];
    if (value !== undefined) filtered[name] = value;
  }
  return filtered;
}

export function daemonEnvironment(sourceEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return {
    NODE_USE_SYSTEM_CA: "1",
    ...pickAllowedEnv(sourceEnv),
    ...appleAppsHelper({ packaged: appPackaged() }),
    ...desktopProfile(),
    ARDEN_DESKTOP_PROCESS_PID: String(process.pid),
    NODE_ENV: sourceEnv.NODE_ENV ?? "production",
    NODE_COMPILE_CACHE:
      sourceEnv.NODE_COMPILE_CACHE ?? path.join(tmpdir(), "arden-node-compile-cache")
  };
}
