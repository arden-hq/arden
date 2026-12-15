import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { ApprovalMode } from "@arden-hq/protocol/permissions";
import { getDefaultApprovalMode, setDefaultApprovalMode } from "@/api/permissions";
import { usePermissionsRevision } from "@/hooks/usePermissionsRevision";
import { queryClient } from "@/lib/data/queryClient";
import { reportActionFailure } from "@/lib/format/actionFailure";
import { useStore } from "@/stores";

export function useDefaultApprovalMode(): {
  readonly mode: ApprovalMode | undefined;
  readonly saving: boolean;
  readonly error: string | null;
  readonly setMode: (next: ApprovalMode) => void;
  readonly flush: () => Promise<boolean>;
} {
  const revision = usePermissionsRevision();
  const queryKey = ["default-approval-mode", revision] as const;
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pendingRef = useRef<Promise<boolean> | null>(null);
  const requestIdRef = useRef(0);
  const read = useQuery(
    {
      queryKey,
      queryFn: () => getDefaultApprovalMode()
    },
    queryClient
  );
  const setMode = (next: ApprovalMode) => {
    if (next === read.data && pendingRef.current === null) return;
    const id = ++requestIdRef.current;
    setSaving(true);
    setError(null);
    queryClient.setQueryData(queryKey, next);
    const task = setDefaultApprovalMode(next)
      .then(
        () => true,
        (cause: unknown) => {
          void read.refetch();
          const message = `Couldn’t save permission settings. ${reportActionFailure("change the default approval mode", cause, { context: { next } })}`;
          if (requestIdRef.current === id) setError(message);
          useStore.getState().setError(message);
          return false;
        }
      )
      .finally(() => {
        if (requestIdRef.current === id) {
          setSaving(false);
          pendingRef.current = null;
        }
      });
    pendingRef.current = task;
  };
  const flush = (): Promise<boolean> => pendingRef.current ?? Promise.resolve(error === null);
  return { mode: read.data, saving, error, setMode, flush };
}
