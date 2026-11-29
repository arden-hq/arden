import { useQuery } from "@tanstack/react-query";
import type { ApprovalMode } from "@arden-hq/protocol/permissions";
import { getDefaultApprovalMode, setDefaultApprovalMode } from "@/api/permissions";
import { usePermissionsRevision } from "@/hooks/usePermissionsRevision";
import { queryClient } from "@/lib/data/queryClient";
import { reportActionFailure } from "@/lib/format/actionFailure";
import { useStore } from "@/stores";

export function useDefaultApprovalMode(): {
  readonly mode: ApprovalMode | undefined;
  readonly setMode: (next: ApprovalMode) => void;
} {
  const revision = usePermissionsRevision();
  const queryKey = ["default-approval-mode", revision] as const;
  const read = useQuery(
    {
      queryKey,
      queryFn: () => getDefaultApprovalMode()
    },
    queryClient
  );
  const setMode = (next: ApprovalMode) => {
    if (next === read.data) return;
    queryClient.setQueryData(queryKey, next);
    void setDefaultApprovalMode(next).catch((error: unknown) => {
      void read.refetch();
      useStore
        .getState()
        .setError(
          `Couldn’t save permission settings. ${reportActionFailure("change the default approval mode", error, { context: { next } })}`
        );
    });
  };
  return { mode: read.data, setMode };
}
