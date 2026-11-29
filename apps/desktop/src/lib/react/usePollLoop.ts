import type { DependencyList } from "react";
import { useOnChange } from "@/lib/react/observeLayout";
import { useLatest } from "@/lib/react/useLatest";

export type PollStep = () => Promise<number | null> | number | null;

export interface PollLoopOptions {
  readonly enabled?: boolean;
  readonly firstMs?: number;
  readonly restartOn?: DependencyList;
}

function startLoop(step: PollStep, signal: AbortSignal, firstMs: number | undefined): () => void {
  let timer: number | undefined;
  const after = (nextMs: number | null) => {
    if (signal.aborted || nextMs === null) return;
    timer = window.setTimeout(tick, nextMs);
  };
  const tick = () => {
    if (signal.aborted) return;
    const next = step();
    if (next instanceof Promise) void next.then(after);
    else after(next);
  };
  if (firstMs === undefined) tick();
  else after(firstMs);
  return () => window.clearTimeout(timer);
}

export function usePollLoop(
  begin: (signal: AbortSignal) => PollStep,
  { enabled = true, firstMs, restartOn = [] }: PollLoopOptions = {}
): void {
  const latest = useLatest(begin);
  useOnChange(
    () => [enabled, firstMs, ...restartOn],
    () => {
      if (!enabled) return undefined;
      const controller = new AbortController();
      const stop = startLoop(latest.current(controller.signal), controller.signal, firstMs);
      return () => {
        controller.abort();
        stop();
      };
    },
    false
  );
}
