import { useCallback, useRef, useState } from "react";
import { attempt } from "@arden-hq/std/attempt";
import { listMemoryArtifactSummaries, rebuildMemoryArtifactSummaries } from "@/api/memoryArtifacts";
import type { MemoryArtifactSummary } from "@/features/memory/lib/memoryModel";
import { useMutationState } from "@/hooks/useMutationState";
import { userErrorText } from "@/lib/format/userErrorText";
import { useLatest } from "@/lib/react/useLatest";
import { useMirror } from "@/lib/react/useMirror";
import { useMounted } from "@/lib/react/useMounted";
import { useOnMount } from "@/lib/react/useOnMount";
import { useStore } from "@/stores";

export interface SummaryRequest {
  epoch: number;
  controller: AbortController;
}

export function useMemorySummaries(): {
  artifacts: MemoryArtifactSummary[];
  setArtifacts: React.Dispatch<React.SetStateAction<MemoryArtifactSummary[]>>;
  directories: string[];
  loading: boolean;
  rebuilding: boolean;
  error: string | null;
  load: (onAccepted?: () => void) => Promise<boolean>;
  rebuild: () => void;
  beginSummaryRequest: () => SummaryRequest;
  isCurrentSummaryRequest: (request: SummaryRequest) => boolean;
  acceptSummaries: (next: MemoryArtifactSummary[], nextDirectories?: string[]) => void;
} {
  const [artifacts, setArtifacts] = useState<MemoryArtifactSummary[]>([]);
  const [directories, setDirectories] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [rebuilding, setRebuilding] = useState(false);
  const { error, fail: setError } = useMutationState();
  const hasLoadedRef = useRef(false);
  const summaryRequest = useRef<SummaryRequest | null>(null);
  const mountedRef = useMounted();

  useOnMount(() => () => {
    summaryRequest.current?.controller.abort();
  });

  const beginSummaryRequest = useCallback((): SummaryRequest => {
    summaryRequest.current?.controller.abort();
    const next = {
      epoch: (summaryRequest.current?.epoch ?? 0) + 1,
      controller: new AbortController()
    };
    summaryRequest.current = next;
    if (!mountedRef.current) {
      next.controller.abort();
      return next;
    }
    setLoading(false);
    setRebuilding(false);
    return next;
  }, [mountedRef]);

  const isCurrentSummaryRequest = useCallback(
    (request: SummaryRequest) =>
      mountedRef.current && summaryRequest.current?.epoch === request.epoch,
    [mountedRef]
  );

  const acceptSummaries = useCallback(
    (next: MemoryArtifactSummary[], nextDirectories?: string[]) => {
      if (!mountedRef.current) return;
      hasLoadedRef.current = true;
      setArtifacts(next);
      if (nextDirectories) setDirectories(nextDirectories);
    },
    [mountedRef]
  );

  const load = useCallback(
    async (onAccepted?: () => void): Promise<boolean> => {
      if (!mountedRef.current) return false;
      const request = beginSummaryRequest();
      setLoading(!hasLoadedRef.current);
      setError(null);
      return attempt(() => listMemoryArtifactSummaries({}, { signal: request.controller.signal }))
        .then((res) => {
          if (!isCurrentSummaryRequest(request)) return false;
          acceptSummaries(res.artifacts, res.directories);
          onAccepted?.();
          return true;
        })
        .catch((reason: unknown) => {
          if (isCurrentSummaryRequest(request)) setError(userErrorText(reason));
          return false;
        })
        .finally(() => {
          if (isCurrentSummaryRequest(request)) setLoading(false);
        });
    },
    [acceptSummaries, beginSummaryRequest, isCurrentSummaryRequest, setError, mountedRef]
  );

  const rebuild = useCallback(() => {
    if (!mountedRef.current) return;
    const request = beginSummaryRequest();
    setRebuilding(true);
    setError(null);
    rebuildMemoryArtifactSummaries({ signal: request.controller.signal })
      .then((res) => {
        if (isCurrentSummaryRequest(request)) acceptSummaries(res.artifacts);
      })
      .catch((reason: unknown) => {
        if (isCurrentSummaryRequest(request)) setError(userErrorText(reason));
      })
      .finally(() => {
        if (isCurrentSummaryRequest(request)) setRebuilding(false);
      });
  }, [acceptSummaries, beginSummaryRequest, isCurrentSummaryRequest, mountedRef, setError]);

  return {
    artifacts,
    setArtifacts,
    directories,
    loading,
    rebuilding,
    error,
    load,
    rebuild,
    beginSummaryRequest,
    isCurrentSummaryRequest,
    acceptSummaries
  };
}

export function useMemoryVaultReconciliation(
  selectedPath: string | null,
  refreshSelectedDetail: () => void,
  refreshSummaries: (onAccepted: () => void) => Promise<boolean>
): void {
  const vaultVersion = useStore((s) => s.memoryVaultVersion);
  const vaultChanges = useStore((s) => s.memoryVaultChanges);
  const changesRef = useRef(vaultChanges);
  const selectedPathRef = useLatest(selectedPath);
  const refreshDetailRef = useLatest(refreshSelectedDetail);
  const refreshSummariesRef = useLatest(refreshSummaries);
  const processedSeqs = useRef(new Set(vaultChanges.map((c) => c.seq)));
  const drainRunning = useRef(false);
  const drainRequested = useRef(false);
  const unsequencedPending = useRef<number | null>(null);
  const observed = useRef({ version: vaultVersion, changes: vaultChanges });
  const mountedRef = useMounted();

  const drain = useCallback(async () => {
    if (!mountedRef.current) return;
    if (drainRunning.current) {
      drainRequested.current = true;
      return;
    }
    drainRunning.current = true;
    await attempt(async () => {
      do {
        drainRequested.current = false;
        while (mountedRef.current) {
          const batch = changesRef.current.filter((c) => !processedSeqs.current.has(c.seq));
          const pendingVer = unsequencedPending.current;
          if (batch.length === 0 && pendingVer == null) break;
          const path = selectedPathRef.current;
          const touches =
            path != null && (pendingVer != null || batch.some((c) => c.paths.includes(path)));
          const accepted = await refreshSummariesRef.current(() => {
            if (mountedRef.current && touches && selectedPathRef.current === path)
              refreshDetailRef.current();
          });
          if (!accepted) break;
          for (const c of batch) processedSeqs.current.add(c.seq);
          if (pendingVer != null && unsequencedPending.current === pendingVer)
            unsequencedPending.current = null;
        }
      } while (drainRequested.current && mountedRef.current);
    }).finally(() => {
      drainRunning.current = false;
    });
  }, [mountedRef, refreshDetailRef, refreshSummariesRef, selectedPathRef]);

  useMirror(
    vaultChanges,
    (changes) => {
      const prevSeqs = new Set(observed.current.changes.map((c) => c.seq));
      const added = changes.filter((c) => !prevSeqs.has(c.seq)).length;
      changesRef.current = changes;
      const retained = new Set(changes.map((c) => c.seq));
      processedSeqs.current = new Set([...processedSeqs.current].filter((s) => retained.has(s)));
      if (vaultVersion - observed.current.version > added)
        unsequencedPending.current = vaultVersion;
      observed.current = { version: vaultVersion, changes };
      void drain();
    },
    { restartOn: [vaultVersion, drain] }
  );
}
