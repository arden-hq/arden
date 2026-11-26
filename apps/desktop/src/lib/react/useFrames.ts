import { useState, type DependencyList } from "react";
import { afterFrames, oncePerFrame, retryEachFrame, type FrameBatch } from "@/lib/dom/schedule";
import { useOnChange } from "@/lib/react/observeLayout";
import { useLatest } from "@/lib/react/useLatest";
import { startPresentedFrames, startVisiblePoll } from "@/lib/dom/visiblePoll";

export interface FrameOptions {
  readonly restartOn?: DependencyList;
  readonly beforePaint?: boolean;
}

export function useAfterFrames(
  run: () => void,
  frames: number | null,
  { restartOn = [], beforePaint = false }: FrameOptions = {}
): void {
  const latest = useLatest(run);
  useOnChange(
    () => [frames, ...restartOn],
    () => (frames === null ? undefined : afterFrames(frames, () => latest.current())),
    beforePaint
  );
}

export function useFrameRetry(
  attempt: () => boolean,
  frames: number | null,
  restartOn: DependencyList = []
): void {
  const latest = useLatest(attempt);
  useOnChange(
    () => [frames, ...restartOn],
    () => (frames === null ? undefined : retryEachFrame(() => latest.current(), frames)),
    false
  );
}

export function useOncePerFrame(run: (batch: FrameBatch) => void): FrameBatch {
  const latest = useLatest(run);
  const [batch] = useState(() => oncePerFrame((batch) => latest.current(batch)));
  useOnChange(
    () => [batch],
    () => batch.cancel,
    true
  );
  return batch;
}

export interface PresentedPaintOptions {
  readonly everyMs?: number | null;
  readonly restartOn?: DependencyList;
}

export function usePresentedPaint(
  begin: () => ((now: number) => void) | null,
  { everyMs = null, restartOn = [] }: PresentedPaintOptions = {}
): void {
  const latest = useLatest(begin);
  useOnChange(
    () => [everyMs, ...restartOn],
    () => {
      const paint = latest.current();
      if (paint === null) return undefined;
      if (everyMs === null) return startPresentedFrames(paint);
      return startVisiblePoll({ run: () => paint(performance.now()), everyMs });
    },
    false
  );
}
