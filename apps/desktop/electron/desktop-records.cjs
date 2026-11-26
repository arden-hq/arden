const os = require("node:os");
const path = require("node:path");
const { createDaemonLog } = require("./daemon-log.cjs");
const { redactText } = require("./problem-report.cjs");
const { fieldOf } = require("./unknown.cjs");
const { ipcContract: ipc, defineHandlers } = require("./ipc-contract.cjs");
const { STARTUP_PHASE } = require("./daemon-messages.cjs");
const { PROCESS_GONE_REASON } = require("./process-gone-values.cjs");

const DESKTOP_LOG = "desktop.jsonl";
const MAX_LOG_BYTES = 512 * 1024;
const MAX_MESSAGE_CHARS = 500;
const MAX_STACK_FRAMES = 12;
const MEMORY_SAMPLE_MS = 60_000;
const GIB_KB = 1024 * 1024;
const BOOT_CAP_MS = 60_000;
const MAX_VERSION_CHARS = 64;
const MEMORY_LEVEL = Object.freeze({ normal: "normal", high: "high" });
const CONSOLE_LEVEL = Object.freeze({ error: "error" });

/**
 * @param {Pick<import("electron").App, "isPackaged" | "getPath">} app
 * @param {typeof import("./server-supervisor-config.cjs").resolveDesktopDataRoot} resolveDataRoot
 */
function desktopLogsDir(app, resolveDataRoot) {
  try {
    return path.join(resolveDataRoot(app.isPackaged, process.env, app.getPath("home")), "logs");
  } catch {
    return app.getPath("logs");
  }
}

/** @param {string} logsDir */
function desktopLogPath(logsDir) {
  return path.join(logsDir, DESKTOP_LOG);
}

/** @typedef {"ready" | "uncaught"} StartupPhase */
/**
 * @typedef {{
 *   event: "startup_failure",
 *   phase: StartupPhase,
 *   version: string,
 *   system: string,
 *   name: string,
 *   message: string,
 *   stack: string[],
 * }} StartupFailureRecord
 */

/**
 * @param {{ error: unknown, phase: StartupPhase, version: string, system: string, home: string }} options
 * @returns {StartupFailureRecord}
 */
function startupFailureRecord({ error, phase, version, system, home }) {
  const redact = (/** @type {string} */ text) => redactText(text, { home });
  const name = fieldOf(error, "name");
  const message = fieldOf(error, "message");
  const stack = fieldOf(error, "stack");
  const text = typeof message === "string" ? message : String(error);
  return {
    event: "startup_failure",
    phase,
    version,
    system,
    name: typeof name === "string" && /^[A-Za-z_$][\w$]{0,63}$/.test(name) ? name : "Error",
    message: redact(text).slice(0, MAX_MESSAGE_CHARS),
    stack:
      typeof stack === "string"
        ? stack
            .split("\n")
            .map((line) => line.trim())
            .filter((line) => line.startsWith("at "))
            .slice(0, MAX_STACK_FRAMES)
            .map((line) => redact(line).slice(0, 300))
        : []
  };
}

/**
 * @param {{ type: string, reason: string, exitCode: number, name?: string }} details
 * @param {{ quitting: boolean }} options
 * @returns {Record<string, unknown> | undefined}
 */
function processGoneRecord(details, { quitting }) {
  if (details.reason === PROCESS_GONE_REASON.cleanExit) return undefined;
  if (quitting && details.reason === PROCESS_GONE_REASON.killed) return undefined;
  return {
    event: "process_gone",
    type: details.type,
    reason: details.reason,
    exitCode: details.exitCode,
    ...(details.name ? { name: details.name } : {})
  };
}

/**
 * @typedef {{
 *   loadedAt: number,
 *   memory?: { workingSetMb: number, peakMb: number, at: number },
 *   lastError?: { message: string, at: number },
 * }} PageEvidence
 */

/**
 * @param {PageEvidence} page
 * @param {number} now
 */
function pageEvidenceRecord(page, now) {
  const ago = (/** @type {number} */ at) => Math.round((now - at) / 1000);
  return {
    pageUpS: ago(page.loadedAt),
    ...(page.memory
      ? {
          rendererMb: page.memory.workingSetMb,
          rendererPeakMb: page.memory.peakMb,
          memorySampledS: ago(page.memory.at)
        }
      : {}),
    ...(page.lastError
      ? { lastConsoleError: page.lastError.message, lastConsoleErrorS: ago(page.lastError.at) }
      : {})
  };
}

const BOOT_PHASES = /** @type {const} */ ([
  "main_start",
  "modules_loaded",
  "app_ready",
  "window_created",
  "server_spawn",
  "ready_to_show",
  "first_paint",
  "app_mounted",
  "server_http_ready"
]);
/** @typedef {(typeof BOOT_PHASES)[number]} BootPhase */
const RENDERER_BOOT_PHASES = /** @type {const} */ (["first_paint", "app_mounted"]);
/** @typedef {"complete" | "cap" | "quit"} BootEnd */

/** @param {{ marks: ReadonlyMap<BootPhase, number>, version: string, startedAt: string, ended: BootEnd }} options */
function bootRecord({ marks, version, startedAt, ended }) {
  /** @type {[BootPhase, number][]} */
  const phases = [];
  for (const phase of BOOT_PHASES) {
    const at = marks.get(phase);
    if (at !== undefined && Number.isFinite(at) && at >= 0 && at <= BOOT_CAP_MS)
      phases.push([phase, Math.round(at)]);
  }
  phases.sort((a, b) => a[1] - b[1]);
  return {
    event: "boot",
    version: version.slice(0, MAX_VERSION_CHARS),
    startedAt,
    ended,
    phasesMs: Object.fromEntries(phases)
  };
}

/**
 * @param {unknown} value
 * @returns {{ phase: (typeof RENDERER_BOOT_PHASES)[number], at: number } | undefined}
 */
function rendererBootMark(value) {
  const phase = fieldOf(value, "phase");
  const at = fieldOf(value, "at");
  const known = RENDERER_BOOT_PHASES.find((name) => name === phase);
  if (known === undefined || typeof at !== "number" || !Number.isFinite(at)) return undefined;
  return { phase: known, at };
}

/** @typedef {"normal" | "high"} MemoryLevel */

/**
 * @param {{ appKb: number, totalKb: number }} sample
 * @param {MemoryLevel} previous
 * @returns {MemoryLevel}
 */
function memoryLevel({ appKb, totalKb }, previous) {
  const line = Math.min(6 * GIB_KB, totalKb * 0.25);
  if (appKb >= line) return "high";
  if (previous === MEMORY_LEVEL.high && appKb >= line * 0.8) return "high";
  return "normal";
}

/** @param {number} kb */
const mb = (kb) => Math.round(kb / 1024);

/**
 * @param {{
 *   logsDir: string,
 *   app: Pick<import("electron").App, "on" | "getAppMetrics">,
 *   version: string,
 * }} options
 */
function createDesktopRecords({ logsDir, app, version }) {
  const log = createDaemonLog({ filePath: desktopLogPath(logsDir), maxBytes: MAX_LOG_BYTES });
  let quitting = false;

  /** @type {Map<BootPhase, number>} */
  const bootMarks = new Map();
  let bootWritten = false;
  const bootCap = setTimeout(() => writeBoot("cap"), Math.max(0, BOOT_CAP_MS - performance.now()));
  bootCap.unref?.();
  /** @param {BootEnd} ended */
  const writeBoot = (ended) => {
    if (bootWritten) return;
    bootWritten = true;
    clearTimeout(bootCap);
    log.append(
      bootRecord({
        marks: bootMarks,
        version,
        startedAt: new Date(performance.timeOrigin).toISOString(),
        ended
      })
    );
  };
  /** @param {BootPhase} phase @param {number} at */
  const markBoot = (phase, at) => {
    if (bootWritten || bootMarks.has(phase)) return;
    bootMarks.set(phase, at);
    if (BOOT_PHASES.every((name) => bootMarks.has(name))) writeBoot("complete");
  };
  /** @type {MemoryLevel} */
  let memory = "normal";
  /** @type {ReturnType<typeof setInterval> | undefined} */
  let sampling;
  /** @type {Map<import("electron").WebContents, PageEvidence>} */
  const pages = new Map();

  const sampleMemory = () => {
    try {
      const metrics = app.getAppMetrics();
      notePageMemory(metrics);
      const appKb = metrics.reduce((total, metric) => total + metric.memory.workingSetSize, 0);
      const { total, free } = process.getSystemMemoryInfo();
      const next = memoryLevel({ appKb, totalKb: total }, memory);
      if (next === memory) return;
      memory = next;
      log.append({
        event: next === MEMORY_LEVEL.high ? "memory_high" : "memory_normal",
        appMb: mb(appKb),
        totalMb: mb(total),
        freeMb: mb(free)
      });
    } catch {}
  };

  /** @param {ReturnType<typeof app.getAppMetrics>} metrics */
  const notePageMemory = (metrics) => {
    const at = Date.now();
    for (const [contents, page] of pages) {
      if (contents.isDestroyed() || contents.isCrashed()) continue;
      const pid = contents.getOSProcessId();
      const metric = metrics.find((entry) => entry.pid === pid);
      if (!metric) continue;
      page.memory = {
        workingSetMb: mb(metric.memory.workingSetSize),
        peakMb: mb(metric.memory.peakWorkingSetSize),
        at
      };
    }
  };

  app.on("ready", () => markBoot("app_ready", performance.now()));
  app.on("before-quit", () => {
    quitting = true;
    writeBoot("quit");
  });
  app.on("child-process-gone", (_event, details) => {
    const record = processGoneRecord(details, { quitting });
    if (record) log.append(record);
  });

  return {
    /** @param {Record<string, unknown>} record */
    write(record) {
      log.append(record);
      return log.flush();
    },
    markBoot(/** @type {BootPhase} */ phase, at = performance.now()) {
      markBoot(phase, at);
    },
    markWindow(/** @type {Pick<import("electron").BrowserWindow, "once">} */ window) {
      markBoot("window_created", performance.now());
      window.once("ready-to-show", () => markBoot("ready_to_show", performance.now()));
    },
    /** @param {{ phase: string, launchedAtMs: number, elapsedMs: number }} startup */
    serverStartupPhase({ phase, launchedAtMs, elapsedMs }) {
      if (bootWritten || bootMarks.has("server_http_ready")) return;
      bootMarks.set("server_spawn", launchedAtMs);
      if (phase === STARTUP_PHASE.httpReady)
        markBoot("server_http_ready", launchedAtMs + elapsedMs);
    },
    /**
     * @param {import("electron").IpcMain} ipcMain
     * @param {import("./ipc-contract-types.cjs").TrustPolicies<typeof ipc.boot>} trust
     */
    registerIpc(ipcMain, trust) {
      defineHandlers(
        ipcMain,
        ipc.boot,
        {
          mark: (_event, value) => {
            const mark = rendererBootMark(value);
            if (mark) markBoot(mark.phase, mark.at - performance.timeOrigin);
          }
        },
        trust
      );
    },
    /**
     * @param {import("electron").WebContents} contents
     * @param {string} surface
     */
    watch(contents, surface) {
      /** @type {number | undefined} */
      let hungAt;
      /** @type {PageEvidence} */
      const page = { loadedAt: Date.now() };
      pages.set(contents, page);
      contents.on("destroyed", () => pages.delete(contents));
      contents.on("did-finish-load", () => {
        page.loadedAt = Date.now();
        page.memory = undefined;
        page.lastError = undefined;
      });
      contents.on("console-message", (event) => {
        if (fieldOf(event, "level") !== CONSOLE_LEVEL.error) return;
        const message = fieldOf(event, "message");
        if (typeof message !== "string") return;
        page.lastError = {
          message: redactText(message, { home: os.homedir() }).slice(0, MAX_MESSAGE_CHARS),
          at: Date.now()
        };
      });
      contents.on("unresponsive", () => {
        hungAt = Date.now();
        log.append({ event: "renderer_unresponsive", surface });
      });
      contents.on("responsive", () => {
        if (hungAt === undefined) return;
        log.append({ event: "renderer_responsive", surface, hungMs: Date.now() - hungAt });
        hungAt = undefined;
      });
      contents.on("render-process-gone", (_event, details) => {
        const record = processGoneRecord(
          { type: "renderer", reason: details.reason, exitCode: details.exitCode },
          { quitting }
        );
        if (record) log.append({ ...record, surface, ...pageEvidenceRecord(page, Date.now()) });
      });
    },
    start() {
      if (sampling !== undefined) return;
      sampling = setInterval(sampleMemory, MEMORY_SAMPLE_MS);
      sampling.unref?.();
    },
    dispose() {
      clearInterval(sampling);
      sampling = undefined;
    }
  };
}

module.exports = {
  createDesktopRecords,
  desktopLogPath,
  desktopLogsDir,
  startupFailureRecord
};
