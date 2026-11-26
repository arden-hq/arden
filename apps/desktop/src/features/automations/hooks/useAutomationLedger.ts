import { useMemo, useState } from "react";
import { useAsyncWork } from "@/lib/react/useAsyncWork";
import type { AutomationRun } from "@/api/types";
import { listAutomationRunsApi } from "@/api/automations";
import { userErrorText } from "@/lib/format/userErrorText";
import { foldSkips, type LedgerEntry } from "@/features/automations/lib/skippedRuns";

const RECENT_ACTIVITY = 5;
const RECENT_WINDOW = 50;
const ACTIVITY_WINDOW = 200;
const NO_RUNS: AutomationRun[] = [];

interface LedgerRead {
  readonly taskId: string;
  readonly runs: AutomationRun[];
  readonly error: string | null;
}

async function readLedger(taskId: string, limit: number): Promise<LedgerRead> {
  try {
    return { taskId, runs: await listAutomationRunsApi(taskId, limit), error: null };
  } catch (error) {
    return { taskId, runs: [], error: userErrorText(error, "Couldn’t load recent runs.") };
  }
}

export interface AutomationLedger {
  readonly runs: AutomationRun[] | null;
  readonly runsError: string | null;
  readonly ledger: LedgerEntry[];
  readonly hiddenActivity: number;
  readonly showAll: () => void;
  readonly retry: () => void;
}

export function useAutomationLedger(
  taskId: string | null,
  lastRunAt: string | null,
  runningSince: string | null
): AutomationLedger {
  const [read, setRead] = useState<LedgerRead | null>(null);
  const [allShownFor, setAllShownFor] = useState<string | null>(null);
  const current = read !== null && read.taskId === taskId ? read : null;
  const runs = current?.runs ?? null;
  const runsError = current?.error ?? null;
  const allShown = taskId !== null && allShownFor === taskId;

  const limit = allShown ? ACTIVITY_WINDOW : RECENT_WINDOW;

  useAsyncWork(
    (signal) => {
      if (!taskId) return;
      return readLedger(taskId, limit).then((next) => {
        if (!signal.aborted) setRead(next);
      });
    },
    [lastRunAt, runningSince, limit, taskId]
  );

  const activity = useMemo(() => foldSkips(runs ?? NO_RUNS), [runs]);
  const ledger = allShown ? activity : activity.slice(0, RECENT_ACTIVITY);
  return {
    runs,
    runsError,
    ledger,
    hiddenActivity: activity.length - ledger.length,
    showAll: () => setAllShownFor(taskId),
    retry: () => {
      if (!taskId) return;
      setRead((previous) =>
        previous && previous.taskId === taskId ? { ...previous, error: null } : previous
      );
      void readLedger(taskId, limit).then(setRead);
    }
  };
}
