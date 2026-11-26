import { useAfterLayout } from "@/lib/react/observeLayout";
import { create } from "zustand";

export interface WorkingStripTarget {
  readonly sessionId: string | null;
  readonly runId: string | null;
}

type WorkingStrip = WorkingStripTarget & { readonly text: string };
const useWorkingStrip = create<WorkingStrip | null>(() => null);

export function usePublishWorkingStripText(
  target: WorkingStripTarget | undefined,
  text: string
): void {
  const sessionId = target?.sessionId;
  const runId = target?.runId ?? null;
  useAfterLayout(() => {
    if (sessionId == null) return undefined;
    const shown = { sessionId, runId, text };
    useWorkingStrip.setState(shown, true);
    return () => {
      if (useWorkingStrip.getState() === shown) useWorkingStrip.setState(null, true);
    };
  }, [sessionId, runId, text]);
}

export function useWorkingStripText({ sessionId, runId }: WorkingStripTarget): string | undefined {
  return useWorkingStrip((strip) =>
    strip && strip.sessionId === sessionId && strip.runId === runId ? strip.text : undefined
  );
}
