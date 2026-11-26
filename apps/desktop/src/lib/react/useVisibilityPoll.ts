import type { DependencyList } from "react";
import { useOnChange } from "@/lib/react/observeLayout";
import { useLatest } from "@/lib/react/useLatest";
import { startVisiblePoll } from "@/lib/dom/visiblePoll";

export interface VisibilityPollOptions {
  readonly runNow?: boolean;
  readonly restartOn?: DependencyList;
}

export function useVisibilityPoll(
  run: () => void | Promise<void>,
  everyMs: number | null,
  { runNow = true, restartOn = [] }: VisibilityPollOptions = {}
): void {
  const latest = useLatest(run);
  useOnChange(
    () => [everyMs, runNow, ...restartOn],
    () =>
      everyMs === null
        ? undefined
        : startVisiblePoll({ run: () => void latest.current(), everyMs, runNow }),
    false
  );
}
