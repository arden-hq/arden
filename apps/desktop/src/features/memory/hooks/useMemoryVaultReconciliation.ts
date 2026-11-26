import { useCallback, useRef } from "react";
import { attempt } from "@arden-hq/std/attempt";
import { useStore } from "@/stores";
import { useLatest } from "@/lib/react/useLatest";
import { useMounted } from "@/lib/react/useMounted";
import { useMirror } from "@/lib/react/useMirror";

interface MemoryVaultReconciliationOptions {
  selectedPath: string | null;
  invalidateDetail: (path: string) => void;
  refreshSelectedDetail: () => void;
  refreshSummaries: (onAccepted: () => void) => Promise<boolean>;
}

export function useMemoryVaultReconciliation({
  selectedPath,
  invalidateDetail,
  refreshSelectedDetail,
  refreshSummaries
}: MemoryVaultReconciliationOptions): void {
  const vaultVersion = useStore((state) => state.memoryVaultVersion);
  const vaultChanges = useStore((state) => state.memoryVaultChanges);
  const changesRef = useRef(vaultChanges);
  const selectedPathRef = useLatest(selectedPath);
  const invalidateDetailRef = useLatest(invalidateDetail);
  const refreshSelectedDetailRef = useLatest(refreshSelectedDetail);
  const refreshSummariesRef = useLatest(refreshSummaries);
  const processedSeqs = useRef(new Set(vaultChanges.map((change) => change.seq)));
  const drainRunning = useRef(false);
  const drainRequested = useRef(false);
  const unsequencedPendingVersion = useRef<number | null>(null);
  const observedVersion = useRef(vaultVersion);
  const observedChanges = useRef(vaultChanges);
  const mountedRef = useMounted();

  const drain = useCallback(async () => {
    if (!mountedRef.current) return;
    if (drainRunning.current) {
      drainRequested.current = true;
      return;
    }
    drainRunning.current = true;
    const run = async (): Promise<void> => {
      while (mountedRef.current) {
        const batch = changesRef.current.filter((change) => !processedSeqs.current.has(change.seq));
        const pendingVersion = unsequencedPendingVersion.current;
        const unsequenced = pendingVersion != null;
        if (batch.length === 0 && !unsequenced) break;

        const currentPath = selectedPathRef.current;
        const touchesSelected =
          currentPath != null &&
          (unsequenced || batch.some((change) => change.paths.includes(currentPath)));
        if (touchesSelected) invalidateDetailRef.current(currentPath);

        const accepted = await refreshSummariesRef.current(() => {
          if (!mountedRef.current) return;
          if (touchesSelected && selectedPathRef.current === currentPath) {
            refreshSelectedDetailRef.current();
          }
        });
        if (!accepted) break;

        for (const change of batch) processedSeqs.current.add(change.seq);
        if (pendingVersion != null && unsequencedPendingVersion.current === pendingVersion) {
          unsequencedPendingVersion.current = null;
        }
      }
    };
    const runWhileRequested = async (): Promise<void> => {
      do {
        drainRequested.current = false;
        await run();
      } while (drainRequested.current && mountedRef.current);
    };
    await attempt(() => runWhileRequested()).finally(() => {
      drainRunning.current = false;
    });
  }, [
    invalidateDetailRef,
    refreshSelectedDetailRef,
    refreshSummariesRef,
    selectedPathRef,
    mountedRef
  ]);
  useMirror(
    vaultChanges,
    (changes) => {
      const previousVersion = observedVersion.current;
      const previousSeqs = new Set(observedChanges.current.map((change) => change.seq));
      const addedSequenceCount = changes.reduce(
        (count, change) => count + (previousSeqs.has(change.seq) ? 0 : 1),
        0
      );
      changesRef.current = changes;
      const retained = new Set(changes.map((change) => change.seq));
      processedSeqs.current = new Set(
        [...processedSeqs.current].filter((sequence) => retained.has(sequence))
      );
      observedVersion.current = vaultVersion;
      observedChanges.current = changes;
      if (vaultVersion - previousVersion > addedSequenceCount) {
        unsequencedPendingVersion.current = vaultVersion;
      }
      void drain();
    },
    { restartOn: [vaultVersion, drain] }
  );
}
