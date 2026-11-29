import type { ProfilerOnRenderCallback } from "react";
import { readStored } from "@/lib/data/storage";

const SAMPLE_LIMIT = 500;
const STORAGE_KEY = "arden:measure-markdown";

interface MarkdownPerformanceSample {
  readonly phase: "mount" | "update" | "nested-update";
  readonly streaming: boolean;
  readonly contentLength: number;
  readonly actualDurationMs: number;
  readonly baseDurationMs: number;
  readonly commitTimeMs: number;
}

interface MarkdownPerformanceSummary {
  readonly samples: number;
  readonly streamingSamples: number;
  readonly meanDurationMs: number;
  readonly p95DurationMs: number;
  readonly maxDurationMs: number;
  readonly overFrameBudget: number;
  readonly latestContentLength: number;
}

const samples: MarkdownPerformanceSample[] = [];

export const markdownPerformanceEnabled =
  import.meta.env.DEV && readStored(STORAGE_KEY, (value) => value) === 1;

export function recordMarkdownPerformance(
  streaming: boolean,
  contentLength: number
): ProfilerOnRenderCallback {
  return (_id, phase, actualDuration, baseDuration, _startTime, commitTime) => {
    samples.push({
      phase,
      streaming,
      contentLength,
      actualDurationMs: actualDuration,
      baseDurationMs: baseDuration,
      commitTimeMs: commitTime
    });
    if (samples.length > SAMPLE_LIMIT) samples.splice(0, samples.length - SAMPLE_LIMIT);
  };
}

function markdownPerformanceSummary(): MarkdownPerformanceSummary {
  const durations = samples
    .map((sample) => sample.actualDurationMs)
    .sort((left, right) => left - right);
  const total = durations.reduce((sum, duration) => sum + duration, 0);
  const p95Index = Math.max(0, Math.ceil(durations.length * 0.95) - 1);
  return {
    samples: samples.length,
    streamingSamples: samples.filter((sample) => sample.streaming).length,
    meanDurationMs: durations.length === 0 ? 0 : total / durations.length,
    p95DurationMs: durations[p95Index] ?? 0,
    maxDurationMs: durations.at(-1) ?? 0,
    overFrameBudget: durations.filter((duration) => duration > 16.7).length,
    latestContentLength: samples.at(-1)?.contentLength ?? 0
  };
}

function resetMarkdownPerformance(): void {
  samples.length = 0;
}

export function installMarkdownPerformanceConsole(): void {
  if (!import.meta.env.DEV) return;
  window.ardenPerformance = {
    ...window.ardenPerformance,
    markdown: markdownPerformanceSummary,
    resetMarkdown: resetMarkdownPerformance
  };
}
