import type { AutomationRun } from "@/api/types";
import { runStampParts } from "@/features/automations/components/runStampParts";
import { useMirror } from "@/lib/react/useMirror";

export function useOpenLatestRun(
  runs: readonly AutomationRun[] | null,
  requested: boolean,
  onConsumed: (() => void) | undefined,
  open: (run: AutomationRun, runTitle: string) => void
): void {
  useMirror(
    requested ? runs : null,
    (latest) => {
      if (latest === null) return;
      onConsumed?.();
      const run = latest[0];
      if (!run) return;
      const stamp = runStampParts(run.started_at);
      open(run, `${stamp.day} ${stamp.time}`.trim());
    },
    { restartOn: [onConsumed, open] }
  );
}
