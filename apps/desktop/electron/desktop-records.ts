import os from "node:os";
import path from "node:path";
import type { App, BrowserWindow, IpcMain, WebContents } from "electron";
import { createDaemonLog } from "./daemon-log.cjs";
import { STARTUP_PHASE } from "./daemon-messages.cjs";
import { defineHandlers, ipcContract as ipc } from "./ipc-contract.cjs";
import type { TrustPolicies } from "./ipc-contract-types.cjs";
import { redactText } from "./problem-report.cjs";
import type { resolveDesktopDataRoot } from "./server-supervisor-config.ts";
import { fieldOf } from "./unknown.cjs";

const DESKTOP_LOG = "desktop.jsonl";
const MAX_LOG_BYTES = 512 * 1024;
const MAX_MESSAGE_CHARS = 500;
const MAX_STACK_FRAMES = 12;
const MEMORY_SAMPLE_MS = 60_000;
const GIB_KB = 1024 * 1024;
const BOOT_CAP_MS = 60_000;
const MAX_VERSION_CHARS = 64;
const MEMORY_LEVEL = { normal: "normal", high: "high" } as const;
type MemoryLevel = (typeof MEMORY_LEVEL)[keyof typeof MEMORY_LEVEL];
const CONSOLE_LEVEL = { error: "error" } as const;
type ConsoleLevel = (typeof CONSOLE_LEVEL)[keyof typeof CONSOLE_LEVEL];
const PROCESS_GONE_REASON = { cleanExit: "clean-exit", killed: "killed" } as const;
type ProcessGoneReason = (typeof PROCESS_GONE_REASON)[keyof typeof PROCESS_GONE_REASON];

function isProcessGoneReason(value: string, expected: ProcessGoneReason): boolean {
  return value === expected;
}

function isConsoleLevel(value: unknown, expected: ConsoleLevel): boolean {
  return value === expected;
}

export type StartupPhase = "ready" | "uncaught";

export type StartupFailureRecord = {
  readonly event: "startup_failure";
  readonly phase: StartupPhase;
  readonly version: string;
  readonly system: string;
  readonly name: string;
  readonly message: string;
  readonly stack: string[];
};

interface PageEvidence {
  loadedAt: number;
  memory?: { workingSetMb: number; peakMb: number; at: number } | undefined;
  lastError?: { message: string; at: number } | undefined;
}

const BOOT_PHASES = [
  "main_start",
  "modules_loaded",
  "app_ready",
  "window_created",
  "server_spawn",
  "ready_to_show",
  "first_paint",
  "app_mounted",
  "server_http_ready"
] as const;
type BootPhase = (typeof BOOT_PHASES)[number];
const RENDERER_BOOT_PHASES = ["first_paint", "app_mounted"] as const;
type BootEnd = "complete" | "cap" | "quit";

export function desktopLogsDir(
  app: Pick<App, "isPackaged" | "getPath">,
  resolveDataRoot: typeof resolveDesktopDataRoot
): string {
  try {
    return path.join(resolveDataRoot(app.isPackaged, process.env, app.getPath("home")), "logs");
  } catch {
    return app.getPath("logs");
  }
}

export function desktopLogPath(logsDir: string): string {
  return path.join(logsDir, DESKTOP_LOG);
}

export function startupFailureRecord({
  error,
  phase,
  version,
  system,
  home
}: {
  error: unknown;
  phase: StartupPhase;
  version: string;
  system: string;
  home: string;
}): StartupFailureRecord {
  const redact = (text: string): string => redactText(text, { home });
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

function processGoneRecord(
  details: { type: string; reason: string; exitCode: number; name?: string },
  { quitting }: { quitting: boolean }
): Record<string, unknown> | undefined {
  if (isProcessGoneReason(details.reason, PROCESS_GONE_REASON.cleanExit)) return undefined;
  if (quitting && isProcessGoneReason(details.reason, PROCESS_GONE_REASON.killed)) return undefined;
  return {
    event: "process_gone",
    type: details.type,
    reason: details.reason,
    exitCode: details.exitCode,
    ...(details.name ? { name: details.name } : {})
  };
}

function pageEvidenceRecord(page: PageEvidence, now: number): Record<string, unknown> {
  const ago = (at: number): number => Math.round((now - at) / 1000);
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

function bootRecord({
  marks,
  version,
  startedAt,
  ended
}: {
  marks: ReadonlyMap<BootPhase, number>;
  version: string;
  startedAt: string;
  ended: BootEnd;
}): Record<string, unknown> {
  const phases: Array<[BootPhase, number]> = [];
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

function rendererBootMark(
  value: unknown
): { phase: (typeof RENDERER_BOOT_PHASES)[number]; at: number } | undefined {
  const phase = fieldOf(value, "phase");
  const at = fieldOf(value, "at");
  const known = RENDERER_BOOT_PHASES.find((name) => name === phase);
  if (known === undefined || typeof at !== "number" || !Number.isFinite(at)) return undefined;
  return { phase: known, at };
}

function memoryLevel(
  { appKb, totalKb }: { appKb: number; totalKb: number },
  previous: MemoryLevel
): MemoryLevel {
  const line = Math.min(6 * GIB_KB, totalKb * 0.25);
  if (appKb >= line) return MEMORY_LEVEL.high;
  if (previous === MEMORY_LEVEL.high && appKb >= line * 0.8) return MEMORY_LEVEL.high;
  return MEMORY_LEVEL.normal;
}

const mb = (kb: number): number => Math.round(kb / 1024);

export interface DesktopRecords {
  readonly write: (record: Record<string, unknown>) => Promise<void>;
  readonly markBoot: (phase: BootPhase, at?: number) => void;
  readonly markWindow: (window: Pick<BrowserWindow, "once">) => void;
  readonly serverStartupPhase: (startup: {
    phase: string;
    launchedAtMs: number;
    elapsedMs: number;
  }) => void;
  readonly registerIpc: (ipcMain: IpcMain, trust: TrustPolicies<typeof ipc.boot>) => void;
  readonly watch: (contents: WebContents, surface: string) => void;
  readonly start: () => void;
  readonly dispose: () => void;
}

export function createDesktopRecords({
  logsDir,
  app,
  version
}: {
  logsDir: string;
  app: Pick<App, "on" | "getAppMetrics">;
  version: string;
}): DesktopRecords {
  const log = createDaemonLog({ filePath: desktopLogPath(logsDir), maxBytes: MAX_LOG_BYTES });
  let quitting = false;

  const bootMarks = new Map<BootPhase, number>();
  let bootWritten = false;
  const bootCap = setTimeout(() => writeBoot("cap"), Math.max(0, BOOT_CAP_MS - performance.now()));
  bootCap.unref?.();
  const writeBoot = (ended: BootEnd): void => {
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
  const markBoot = (phase: BootPhase, at: number): void => {
    if (bootWritten || bootMarks.has(phase)) return;
    bootMarks.set(phase, at);
    if (BOOT_PHASES.every((name) => bootMarks.has(name))) writeBoot("complete");
  };
  let memory: MemoryLevel = MEMORY_LEVEL.normal;
  let sampling: ReturnType<typeof setInterval> | undefined;
  const pages = new Map<WebContents, PageEvidence>();

  const notePageMemory = (metrics: ReturnType<typeof app.getAppMetrics>): void => {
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

  const sampleMemory = (): void => {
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
    write(record) {
      log.append(record);
      return log.flush();
    },
    markBoot(phase, at = performance.now()) {
      markBoot(phase, at);
    },
    markWindow(window) {
      markBoot("window_created", performance.now());
      window.once("ready-to-show", () => markBoot("ready_to_show", performance.now()));
    },
    serverStartupPhase({ phase, launchedAtMs, elapsedMs }) {
      if (bootWritten || bootMarks.has("server_http_ready")) return;
      bootMarks.set("server_spawn", launchedAtMs);
      if (phase === STARTUP_PHASE.httpReady)
        markBoot("server_http_ready", launchedAtMs + elapsedMs);
    },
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
    watch(contents, surface) {
      let hungAt: number | undefined;
      const page: PageEvidence = { loadedAt: Date.now() };
      pages.set(contents, page);
      contents.on("destroyed", () => pages.delete(contents));
      contents.on("did-finish-load", () => {
        page.loadedAt = Date.now();
        page.memory = undefined;
        page.lastError = undefined;
      });
      contents.on("console-message", (event) => {
        if (!isConsoleLevel(fieldOf(event, "level"), CONSOLE_LEVEL.error)) return;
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
