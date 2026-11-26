import { useState } from "react";
import { useAsyncWork } from "@/lib/react/useAsyncWork";
import type { ChatApprovalMode } from "@arden-hq/protocol/chat";
import type { SessionPermission } from "@arden-hq/protocol/permissions";
import { getSessionPermission, setSessionPermission } from "@/api/permissions";
import { useMutationState } from "@/hooks/useMutationState";
import { reportActionFailure } from "@/lib/format/actionFailure";
import { SESSION_PERMISSION_KIND } from "@/lib/protocolValues/permissions";

export interface AutomationPermission {
  readonly permission: SessionPermission | null;
  readonly saving: boolean;
  readonly changeMode: (next: ChatApprovalMode) => Promise<void>;
}

export function useAutomationPermission(
  executionId: string | null,
  onError: (message: string) => void
): AutomationPermission {
  const [loaded, setLoaded] = useState<{
    readonly chat: string;
    readonly permission: SessionPermission;
  } | null>(null);
  const mutation = useMutationState();
  const permission = loaded !== null && loaded.chat === executionId ? loaded.permission : null;

  useAsyncWork(
    (signal) => {
      if (!executionId) return;
      return getSessionPermission(executionId)
        .then((value) => {
          if (!signal.aborted) setLoaded({ chat: executionId, permission: value });
        })
        .catch(() => {
          if (!signal.aborted) onError("Couldn’t load permissions.");
        });
    },
    [executionId, onError]
  );

  const changeMode = async (next: ChatApprovalMode) => {
    if (!executionId || permission?.kind !== SESSION_PERMISSION_KIND.chat || mutation.busy) return;
    setLoaded({ chat: executionId, permission: { ...permission, approval_mode: next } });
    await mutation.run(
      async () => {
        try {
          setLoaded({
            chat: executionId,
            permission: await setSessionPermission(executionId, next)
          });
        } catch (error) {
          setLoaded({ chat: executionId, permission });
          throw error;
        }
      },
      {
        describe: (error) =>
          `Couldn’t update permissions. ${reportActionFailure("change Automation approval mode", error, { context: { executionId, next } })}`,
        onError
      }
    );
  };

  return { permission, saving: mutation.busy, changeMode };
}
