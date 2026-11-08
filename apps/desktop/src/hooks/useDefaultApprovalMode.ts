import type { ApprovalMode } from "@arden-hq/protocol/permissions";
import { getDefaultApprovalMode, setDefaultApprovalMode } from "@/api/permissions";
import { useCachedRead } from "@/hooks/useCachedRead";
import { usePermissionsRevision } from "@/hooks/usePermissionsRevision";
import { reportActionFailure } from "@/lib/format/actionFailure";
import { useStore } from "@/stores";

export function useDefaultApprovalMode(): {
  readonly mode: ApprovalMode | undefined;
  readonly setMode: (next: ApprovalMode) => void;
} {
  const revision = usePermissionsRevision();
  const read = useCachedRead("default-approval-mode", () => getDefaultApprovalMode(), {
    epoch: revision
  });
  const setMode = (next: ApprovalMode) => {
    if (next === read.value) return;
    read.mutate(() => next);
    void setDefaultApprovalMode(next).catch((error: unknown) => {
      void read.refresh();
      useStore
        .getState()
        .setError(
          `Couldn’t save permission settings. ${reportActionFailure("change the default approval mode", error, { context: { next } })}`
        );
    });
  };
  return { mode: read.value, setMode };
}
