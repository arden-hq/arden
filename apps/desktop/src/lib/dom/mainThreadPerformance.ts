import { developerBridge } from "@/lib/desktop/bridge";
import {
  chatOpenTraces,
  resetChatOpenTraces,
  setChatOpenRecording
} from "@/lib/dom/chatOpenPerformance";

const DEV = import.meta.env.DEV !== false;

const FRAME_BUDGET_MS = 16.7;
const LONG_FRAME_MS = 50;

const SAMPLE_LIMIT = 4_000;
const FRAME_LIMIT = 200;

interface PhaseSample {
  readonly name: string;
  readonly startMs: number;
  readonly durationMs: number;
}

interface ScriptAttribution {
  readonly name: string;
  readonly source: string;
  readonly durationMs: number;
  readonly forcedLayoutMs: number;
}

interface LongFrameSample {
  readonly startMs: number;
  readonly durationMs: number;
  readonly blockingMs: number;
  readonly scriptMs: number;
  readonly styleAndLayoutMs: number;
  readonly scripts: readonly ScriptAttribution[];
}

interface PhaseSummary {
  readonly count: number;
  readonly meanMs: number;
  readonly p95Ms: number;
  readonly maxMs: number;
  readonly totalMs: number;
  readonly maxPerFrame: number;
}

interface MainThreadSummary {
  readonly observing: boolean;
  readonly windowMs: number;
  readonly longFrames: number;
  readonly worstFrameMs: number;
  readonly blockedMs: number;
  readonly phases: Record<string, PhaseSummary>;
  readonly worstFrame: LongFrameSample | undefined;
}

const samples: PhaseSample[] = [];
const longFrames: LongFrameSample[] = [];
let observer: PerformanceObserver | undefined;
let recording = false;
let traceSamples = 0;
let recordingRevision = 0;
let dispose: (() => void) | undefined;

export function measurePhase<T>(name: string, run: () => T): T {
  if (!DEV && !recording) return run();
  const startMs = performance.now();
  try {
    return run();
  } finally {
    record(name, startMs, performance.now() - startMs);
  }
}

export async function measureAsyncPhase<T>(name: string, run: () => Promise<T>): Promise<T> {
  if (!DEV && !recording) return run();
  const revision = recordingRevision;
  const startMs = performance.now();
  try {
    return await run();
  } finally {
    if (revision === recordingRevision && (DEV || recording))
      record(name, startMs, performance.now() - startMs);
  }
}

function record(name: string, startMs: number, durationMs: number): void {
  if (recording && traceSamples < SAMPLE_LIMIT) {
    const traceName = `arden:${name}`;
    performance.measure(traceName, { start: startMs, duration: durationMs });
    // Chromium has already copied the entry into its bounded trace buffer.
    performance.clearMeasures(traceName);
    traceSamples += 1;
  }
  samples.push({ name, startMs, durationMs });
  if (samples.length > SAMPLE_LIMIT) samples.splice(0, samples.length - SAMPLE_LIMIT);
}

interface LongAnimationFrameScript {
  readonly name?: string;
  readonly sourceURL?: string;
  readonly sourceFunctionName?: string;
  readonly invoker?: string;
  readonly duration: number;
  readonly forcedStyleAndLayoutDuration?: number;
}

interface LongAnimationFrameTiming extends PerformanceEntry {
  readonly blockingDuration?: number;
  readonly renderStart?: number;
  readonly styleAndLayoutStart?: number;
  readonly scripts?: readonly LongAnimationFrameScript[];
}

function observeMainThread(): void {
  if (observer !== undefined || typeof PerformanceObserver === "undefined") return;
  const supported = PerformanceObserver.supportedEntryTypes;
  const type = ["long-animation-frame", "longtask"].find((entry) => supported.includes(entry));
  if (type === undefined) return;
  observer = new PerformanceObserver((list) => {
    for (const entry of list.getEntries() as LongAnimationFrameTiming[]) {
      const scripts = (entry.scripts ?? []).map((script) => ({
        name: script.sourceFunctionName || script.invoker || script.name || "anonymous",
        source: script.sourceURL ?? "",
        durationMs: script.duration,
        forcedLayoutMs: script.forcedStyleAndLayoutDuration ?? 0
      }));
      const renderStart = entry.renderStart ?? entry.startTime + entry.duration;
      const styleAndLayoutStart = entry.styleAndLayoutStart ?? renderStart;
      longFrames.push({
        startMs: entry.startTime,
        durationMs: entry.duration,
        blockingMs: entry.blockingDuration ?? Math.max(0, entry.duration - LONG_FRAME_MS),
        scriptMs: scripts.reduce((total, script) => total + script.durationMs, 0),
        styleAndLayoutMs: Math.max(0, entry.startTime + entry.duration - styleAndLayoutStart),
        scripts: scripts.sort((left, right) => right.durationMs - left.durationMs).slice(0, 4)
      });
      if (longFrames.length > FRAME_LIMIT) longFrames.splice(0, longFrames.length - FRAME_LIMIT);
    }
  });
  observer.observe({ type, buffered: DEV && !recording });
}

function summarizePhase(phaseSamples: readonly PhaseSample[]): PhaseSummary {
  const durations = phaseSamples
    .map((sample) => sample.durationMs)
    .sort((left, right) => left - right);
  const totalMs = durations.reduce((sum, duration) => sum + duration, 0);
  const p95Index = Math.max(0, Math.ceil(durations.length * 0.95) - 1);
  let maxPerFrame = 0;
  let windowStart = 0;
  for (let index = 0; index < phaseSamples.length; index += 1) {
    while (
      (phaseSamples[index]?.startMs ?? 0) - (phaseSamples[windowStart]?.startMs ?? 0) >
      FRAME_BUDGET_MS
    )
      windowStart += 1;
    maxPerFrame = Math.max(maxPerFrame, index - windowStart + 1);
  }
  return {
    count: durations.length,
    meanMs: durations.length === 0 ? 0 : totalMs / durations.length,
    p95Ms: durations[p95Index] ?? 0,
    maxMs: durations.at(-1) ?? 0,
    totalMs,
    maxPerFrame
  };
}

function mainThreadSummary(): MainThreadSummary {
  const byName = new Map<string, PhaseSample[]>();
  for (const sample of samples) {
    const bucket = byName.get(sample.name);
    if (bucket) bucket.push(sample);
    else byName.set(sample.name, [sample]);
  }
  const phases: Record<string, PhaseSummary> = {};
  for (const [name, bucket] of byName)
    phases[name] = summarizePhase(bucket.sort((left, right) => left.startMs - right.startMs));
  const starts = samples.map((sample) => sample.startMs);
  const first = starts.length === 0 ? 0 : Math.min(...starts);
  const last = starts.length === 0 ? 0 : Math.max(...starts);
  const worstFrame = longFrames.reduce<LongFrameSample | undefined>(
    (worst, frame) => (worst === undefined || frame.durationMs > worst.durationMs ? frame : worst),
    undefined
  );
  return {
    observing: observer !== undefined,
    windowMs: last - first,
    longFrames: longFrames.length,
    worstFrameMs: worstFrame?.durationMs ?? 0,
    blockedMs: longFrames.reduce((total, frame) => total + frame.blockingMs, 0),
    phases,
    worstFrame
  };
}

function longFrameSamples(): readonly LongFrameSample[] {
  return longFrames;
}

function resetMainThread(): void {
  samples.length = 0;
  longFrames.length = 0;
}

export function installMainThreadPerformanceConsole(): void {
  dispose?.();
  if (DEV) observeMainThread();
  window.ardenPerformance = {
    ...window.ardenPerformance,
    mainThread: mainThreadSummary,
    longFrames: longFrameSamples,
    resetMainThread,
    chatOpens: chatOpenTraces,
    resetChatOpens: resetChatOpenTraces
  };
  const bridge = developerBridge();
  if (!bridge) return;
  let revision = 0;
  let active = true;
  const update = (next: boolean) => {
    if (!active || recording === next) return;
    recording = next;
    setChatOpenRecording(next);
    recordingRevision += 1;
    traceSamples = 0;
    if (next) {
      resetMainThread();
      observeMainThread();
    } else if (!DEV) {
      observer?.disconnect();
      observer = undefined;
      resetMainThread();
    }
  };
  const unsubscribe = bridge.onState((state) => {
    revision += 1;
    update(state.recording);
  });
  void bridge
    .state()
    .then((state) => {
      if (revision === 0) update(state.recording);
    })
    .catch(() => {});
  const cleanup = () => {
    active = false;
    unsubscribe();
    observer?.disconnect();
    observer = undefined;
    recording = false;
    setChatOpenRecording(false);
    recordingRevision += 1;
    resetMainThread();
    window.removeEventListener("pagehide", cleanup);
  };
  dispose = cleanup;
  window.addEventListener("pagehide", cleanup, { once: true });
}
