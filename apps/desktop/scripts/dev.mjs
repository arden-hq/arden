import { execFileSync, spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  writeFileSync
} from "node:fs";
import { get } from "node:http";
import { createServer } from "node:net";
import { homedir, networkInterfaces, tmpdir } from "node:os";
import { dirname, join, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";
import { engineRoot } from "./engine.mjs";

const DEFAULT_PORT = 5175;
const PACKAGE_DIR = dirname(dirname(fileURLToPath(import.meta.url)));
const children = new Set();
const EPHEMERAL_PREFIX = "arden-ephemeral-dev-";
const REPO_ROOT = dirname(dirname(PACKAGE_DIR));
const DRIVE_FILE = join(REPO_ROOT, ".local", "drive.json");
const driven = process.argv.includes("--drive");

const keptProfileRoot = process.argv
  .find((arg) => arg.startsWith("--profile="))
  ?.slice("--profile=".length);
const ephemeral = process.argv.includes("--ephemeral")
  ? createEphemeralProfile()
  : keptProfile(keptProfileRoot);

function keptProfile(requested) {
  if (requested === undefined) return undefined;
  const root = resolvePath(requested);
  if (!existsSync(join(root, "data"))) {
    throw new Error(`--profile=${root} needs a data/ folder (Arden's data root) inside it`);
  }
  console.log(`[arden] profile: ${root} (kept on exit)`);
  return {
    root,
    kept: true,
    env: {
      ARDEN_EPHEMERAL: "1",
      ARDEN_DIR: join(root, "data"),
      ARDEN_DESKTOP_USER_DATA: join(root, "electron")
    }
  };
}

function createEphemeralProfile() {
  removeStaleProfiles();
  const root = mkdtempSync(join(tmpdir(), EPHEMERAL_PREFIX));
  writeFileSync(join(root, "owner.pid"), String(process.pid));
  console.log(`[arden] ephemeral profile: ${root} (deleted on exit)`);
  return {
    root,
    env: {
      ARDEN_EPHEMERAL: "1",
      ARDEN_DIR: join(root, "data"),
      ARDEN_DESKTOP_USER_DATA: join(root, "electron")
    }
  };
}

function removeStaleProfiles() {
  for (const name of readdirSync(tmpdir())) {
    if (!name.startsWith(EPHEMERAL_PREFIX)) continue;
    const dir = join(tmpdir(), name);
    if (isOwnerAlive(dir)) continue;
    const holder = profileHolder(dir);
    if (holder !== undefined) {
      console.warn(`[arden] ${dir} is still used by Electron pid ${holder}; left in place.`);
      continue;
    }
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch (error) {
      console.warn(`[arden] could not remove ${dir}: ${error.message}`);
    }
  }
}

/** Chromium writes into userData on its way out: wait for the Electron that
 *  holds the profile to go, and never remove a profile under a live one — its
 *  server would keep writing into unlinked files. */
async function removeProfile(root) {
  for (let waited = 0; waited < 30_000 && profileHolder(root) !== undefined; waited += 250) {
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  const holder = profileHolder(root);
  if (holder !== undefined) {
    console.warn(`[arden] Electron pid ${holder} still runs on ${root}; left in place.`);
    return;
  }
  for (let attempt = 0; attempt < 10; attempt += 1) {
    rmSync(root, { recursive: true, force: true });
    await new Promise((resolve) => setTimeout(resolve, 500));
    if (!existsSync(root)) return;
  }
  console.warn(`[arden] could not remove ${root}; the next --ephemeral run will.`);
}

/** A live pid still running on a profile: the one holding its Chromium
 *  SingletonLock (a symlink to "<host>-<pid>"), else any process with a file
 *  open under it — a profile whose lock was already deleted can still have
 *  its Electron and server writing into it. */
function profileHolder(root) {
  return lockHolder(root) ?? openFileHolder(root);
}

function lockHolder(root) {
  try {
    const pid = Number(/-(\d+)$/.exec(readlinkSync(join(root, "electron", "SingletonLock")))?.[1]);
    return Number.isInteger(pid) && pid > 0 && isAlive(pid) ? pid : undefined;
  } catch {
    return undefined;
  }
}

function openFileHolder(root) {
  try {
    const pids = execFileSync("lsof", ["-t", "+D", root], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"]
    });
    const pid = Number(pids.split("\n").find((line) => line.trim() !== ""));
    return Number.isInteger(pid) && pid > 0 ? pid : undefined;
  } catch {
    // lsof exits 1 when nothing is open, and is absent on Windows.
    return undefined;
  }
}

function isOwnerAlive(dir) {
  try {
    return isAlive(Number(readFileSync(join(dir, "owner.pid"), "utf8")));
  } catch {
    return false;
  }
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

function packageBin(command) {
  const name = process.platform === "win32" ? `${command}.cmd` : command;
  for (let dir = PACKAGE_DIR; ; dir = dirname(dir)) {
    const candidate = join(dir, "node_modules", ".bin", name);
    if (existsSync(candidate)) return candidate;
    if (dirname(dir) === dir) return command;
  }
}

function run(command, args, options = {}) {
  const child = spawn(packageBin(command), args, {
    cwd: PACKAGE_DIR,
    stdio: "inherit",
    shell: process.platform === "win32",
    ...options
  });
  children.add(child);
  child.on("exit", () => children.delete(child));
  return child;
}

async function pickPort() {
  if (!ephemeral) return DEFAULT_PORT;
  for (let port = DEFAULT_PORT; port < DEFAULT_PORT + 50; port += 1) {
    if (await isPortFree(port)) return port;
  }
  throw new Error(`No free port from ${DEFAULT_PORT} to ${DEFAULT_PORT + 49}`);
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function driveArgs() {
  const given = process.argv.filter((arg) => arg.startsWith("--remote-debugging-port="));
  if (!driven || given.length > 0) return given;
  return [`--remote-debugging-port=${await freePort()}`];
}

function driveMode() {
  if (ephemeral === undefined) return "dev";
  return ephemeral.kept ? "profile" : "test";
}

function writeDriveFile(debugArgs) {
  if (!driven) return;
  mkdirSync(dirname(DRIVE_FILE), { recursive: true });
  writeFileSync(
    DRIVE_FILE,
    JSON.stringify({
      port: Number(debugArgs[0].slice("--remote-debugging-port=".length)),
      pid: process.pid,
      mode: driveMode(),
      renderer: process.argv.includes("--built") ? "built" : "dev",
      cwd: REPO_ROOT,
      dataDir: ephemeral?.env.ARDEN_DIR ?? process.env.ARDEN_DIR ?? join(homedir(), ".arden")
    })
  );
}

function removeDriveFile() {
  try {
    if (JSON.parse(readFileSync(DRIVE_FILE, "utf8")).pid === process.pid) rmSync(DRIVE_FILE);
  } catch {}
}

function isPortFree(port) {
  return new Promise((resolve) => {
    const server = createServer();
    server.once("error", () => resolve(false));
    server.listen(port, "127.0.0.1", () => server.close(() => resolve(true)));
  });
}

const RELAY_PORT = 8787;
const APNS_KEY_ID = "W9ZS69LT3M";
const APNS_TEAM_ID = "95656N7448";

function lanAddress() {
  for (const addresses of Object.values(networkInterfaces())) {
    for (const address of addresses ?? []) {
      if (address.family === "IPv4" && !address.internal) return address.address;
    }
  }
  return undefined;
}

async function startRelay() {
  if (!process.argv.includes("--local-relay")) return {};
  const lan = lanAddress();
  const phoneUrl = `ws://${lan ?? "127.0.0.1"}:${RELAY_PORT}`;
  const localEnv = {
    ARDEN_RELAY_URL: `ws://127.0.0.1:${RELAY_PORT}`,
    ARDEN_RELAY_PHONE_URL: phoneUrl
  };
  if (!(await isPortFree(RELAY_PORT))) {
    console.log(`[arden] relay already on ${RELAY_PORT}; iPhone pairs through ${phoneUrl}`);
    return localEnv;
  }
  const relayRoot = join(engineRoot(), "apps/relay");
  const keyPath = join(homedir(), ".arden", "apns", `AuthKey_${APNS_KEY_ID}.p8`);
  const db = join(ephemeral?.root ?? join(homedir(), ".arden"), "relay-dev.db");
  const relay = spawn(
    "bun",
    [
      "--conditions=arden-source",
      join(relayRoot, "src/bun/main.ts"),
      "--host",
      "0.0.0.0",
      "--port",
      String(RELAY_PORT),
      "--db",
      db
    ],
    {
      cwd: relayRoot,
      stdio: "inherit",
      env: {
        ...process.env,
        ...(existsSync(keyPath)
          ? {
              ARDEN_APNS_KEY_PATH: keyPath,
              ARDEN_APNS_KEY_ID: APNS_KEY_ID,
              ARDEN_APNS_TEAM_ID: APNS_TEAM_ID
            }
          : {})
      }
    }
  );
  children.add(relay);
  relay.on("exit", () => children.delete(relay));
  console.log(`[arden] relay on ${RELAY_PORT}; iPhone pairs through ${phoneUrl}`);
  return localEnv;
}

async function waitForVite(devUrl) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (await isViteReady(devUrl)) return;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`Vite did not start at ${devUrl}`);
}

function isViteReady(devUrl) {
  return new Promise((resolve) => {
    const request = get(devUrl, (response) => {
      response.resume();
      resolve(
        response.statusCode !== undefined && response.statusCode >= 200 && response.statusCode < 300
      );
    });
    request.on("error", () => resolve(false));
  });
}

let shuttingDown;
let electron;

function shutdown(code = 0) {
  shuttingDown ??= stopAll(code);
  return shuttingDown;
}

async function stopAll(code) {
  // SIGTERM every child, then wait for Electron itself: Chromium flushes
  // localStorage during its shutdown, and the server drains live runs inside
  // the supervisor's 6s stop budget (Electron's own signal quit gives up at
  // 10s). Only a hung Electron is killed — its whole process group, since
  // `electron` is a wrapper around the real app — and the profile is removed
  // only once nothing runs on it.
  const exits = [];
  for (const child of children) {
    if (child.exitCode !== null || child.signalCode !== null) continue;
    exits.push(new Promise((resolve) => child.once("exit", resolve)));
    child.kill("SIGTERM");
  }
  const settled = Promise.all(exits);
  const timedOut = await Promise.race([
    settled.then(() => false),
    new Promise((resolve) => setTimeout(() => resolve(true), 15_000))
  ]);
  if (timedOut && electron !== undefined && electron.exitCode === null) {
    console.warn("[arden] Electron did not quit; killing it.");
    killGroup(electron, "SIGKILL");
    await Promise.race([settled, new Promise((resolve) => setTimeout(resolve, 3_000))]);
  }
  removeDriveFile();
  try {
    if (ephemeral && !ephemeral.kept) await removeProfile(ephemeral.root);
  } finally {
    process.exit(code);
  }
}

function killGroup(child, signal) {
  try {
    process.kill(-child.pid, signal);
  } catch {
    child.kill(signal);
  }
}

process.on("SIGINT", () => {
  void shutdown(0);
});
process.on("SIGTERM", () => {
  void shutdown(0);
});
process.on("SIGHUP", () => {
  void shutdown(0);
});
process.on("uncaughtException", (error) => {
  console.error(error);
  void shutdown(1);
});
process.on("unhandledRejection", (error) => {
  console.error(error);
  void shutdown(1);
});

async function startRenderer() {
  if (process.argv.includes("--built")) {
    if (!existsSync(join(import.meta.dirname, "../dist/renderer/index.html"))) {
      throw new Error("--built needs a production build first: bun run --cwd apps/desktop build");
    }
    console.log("[arden] built renderer (dist/renderer), no dev server");
    return {};
  }
  const port = await pickPort();
  const devUrl = `http://127.0.0.1:${port}`;
  if (port !== DEFAULT_PORT) console.log(`[arden] ${DEFAULT_PORT} is busy; dev server on ${port}`);
  const vite = run("vite", ["--host", "127.0.0.1", "--port", String(port), "--strictPort"]);
  vite.on("exit", (code) => {
    void shutdown(code ?? 1);
  });
  await waitForVite(devUrl);
  return { ARDEN_DESKTOP_DEV_SERVER_URL: devUrl };
}

try {
  execFileSync(process.execPath, [join(PACKAGE_DIR, "scripts", "build-electron-vendor.mjs")], {
    stdio: "inherit"
  });
  const rendererEnv = await startRenderer();
  const relayEnv = await startRelay();
  const debugArgs = await driveArgs();
  const background = driven || process.argv.includes("--background") ? ["--background"] : [];
  electron = run("electron", [".", ...debugArgs, ...background], {
    detached: process.platform !== "win32",
    env: {
      ...process.env,
      ...ephemeral?.env,
      ...rendererEnv,
      ...relayEnv
    }
  });
  writeDriveFile(debugArgs);
  electron.on("exit", (code) => {
    void shutdown(code ?? 0);
  });
} catch (error) {
  console.error(error);
  await shutdown(1);
}
