import { useCallback, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { attempt } from "@arden-hq/std/attempt";
import { listMemoryArtifactSummaries, rebuildMemoryArtifactSummaries } from "@/api/memoryArtifacts";
import { memoryIndexCache } from "@/features/memory/lib/memoryViewCache";
import type { MemoryArtifactSummary } from "@/features/memory/lib/notebookTypes";
import { useMutationState } from "@/hooks/useMutationState";
import { userErrorText } from "@/lib/format/userErrorText";
import { useOnMount } from "@/lib/react/useOnMount";
import { useMounted } from "@/lib/react/useMounted";

export interface SummaryRequest {
  epoch: number;
  controller: AbortController;
}

export function useMemorySummaries(): {
  artifacts: MemoryArtifactSummary[];
  setArtifacts: Dispatch<SetStateAction<MemoryArtifactSummary[]>>;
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
  const [artifacts, setArtifacts] = useState<MemoryArtifactSummary[]>(
    () => memoryIndexCache.get()?.artifacts ?? []
  );
  const [directories, setDirectories] = useState<string[]>(
    () => memoryIndexCache.get()?.directories ?? []
  );
  const [loading, setLoading] = useState(() => memoryIndexCache.get() === undefined);
  const [rebuilding, setRebuilding] = useState(false);
  const { error, fail: setError } = useMutationState();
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
      memoryIndexCache.set({
        artifacts: next,
        directories: nextDirectories ?? memoryIndexCache.get()?.directories ?? []
      });
      setArtifacts(next);
      if (nextDirectories) setDirectories(nextDirectories);
    },
    [mountedRef]
  );

  const load = useCallback(
    async (onAccepted?: () => void): Promise<boolean> => {
      if (!mountedRef.current) return false;
      const request = beginSummaryRequest();
      setLoading(memoryIndexCache.get() === undefined);
      setError(null);
      return attempt(() => listMemoryArtifactSummaries({}, { signal: request.controller.signal }))
        .then((response) => {
          if (!isCurrentSummaryRequest(request)) return false;
          acceptSummaries(response.artifacts, response.directories);
          onAccepted?.();
          return true;
        })
        .catch((reason: unknown) => {
          if (!isCurrentSummaryRequest(request)) return false;
          setError(userErrorText(reason));
          return false;
        })
        .finally(() => {
          if (isCurrentSummaryRequest(request)) setLoading(false);
        });
    },
    [acceptSummaries, beginSummaryRequest, isCurrentSummaryRequest, setError, mountedRef]
  );

  const rebuild = () => {
    if (!mountedRef.current) return;
    const request = beginSummaryRequest();
    setRebuilding(true);
    setError(null);
    rebuildMemoryArtifactSummaries({ signal: request.controller.signal })
      .then((response) => {
        if (!isCurrentSummaryRequest(request)) return;
        acceptSummaries(response.artifacts);
      })
      .catch((reason) => {
        if (isCurrentSummaryRequest(request)) setError(userErrorText(reason));
      })
      .finally(() => {
        if (isCurrentSummaryRequest(request)) setRebuilding(false);
      });
  };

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
