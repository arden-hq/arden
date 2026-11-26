import { useRef, useState, type DependencyList } from "react";
import { timerSlot, type TimerSlot } from "@/lib/dom/schedule";
import { useOnChange } from "@/lib/react/observeLayout";
import { useLatest } from "@/lib/react/useLatest";

export type Delay = number | { readonly at: number };

export interface TimeoutOptions {
  readonly restartOn?: DependencyList;
  readonly beforePaint?: boolean;
}

type Fire = (signal: AbortSignal) => void;

function schedule(fire: Fire, waitMs: number): () => void {
  const controller = new AbortController();
  const timer = window.setTimeout(() => fire(controller.signal), waitMs);
  return () => {
    window.clearTimeout(timer);
    controller.abort();
  };
}

function waitOf(delay: Delay): number {
  return typeof delay === "number" ? delay : Math.max(0, delay.at - Date.now());
}

export function useTimeout(
  run: Fire,
  delay: Delay | null,
  { restartOn = [], beforePaint = false }: TimeoutOptions = {}
): void {
  const latest = useLatest(run);
  const deadline = delay !== null && typeof delay !== "number";
  useOnChange(
    () => [deadline ? delay.at : delay, deadline, ...restartOn],
    () =>
      delay === null ? undefined : schedule((signal) => latest.current(signal), waitOf(delay)),
    beforePaint
  );
}

export function useThrottledRun(
  run: Fire,
  gapMs: number | null,
  restartOn: DependencyList = []
): void {
  const latest = useLatest(run);
  const lastRun = useRef(0);
  useOnChange(
    () => [gapMs, ...restartOn],
    () =>
      gapMs === null
        ? undefined
        : schedule(
            (signal) => {
              lastRun.current = Date.now();
              latest.current(signal);
            },
            Math.max(0, lastRun.current + gapMs - Date.now())
          ),
    false
  );
}

export function useTimerSlot(): TimerSlot {
  const [slot] = useState(timerSlot);
  useOnChange(
    () => [slot],
    () => slot.cancel,
    true
  );
  return slot;
}
