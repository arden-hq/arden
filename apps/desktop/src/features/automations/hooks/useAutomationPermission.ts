import { useEffect, useState } from "react";
import type { ChatApprovalMode } from "@arden-hq/protocol/chat";
import type { SessionPermission } from "@arden-hq/protocol/permissions";
import { getSessionPermission, setSessionPermission } from "@/api/permissions";
import { useMutationState } from "@/hooks/useMutationState";
import { reportActionFailure } from "@/lib/format/actionFailure";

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

  useEffect(() => {
    let active = true;
    if (!executionId) return;
    void getSessionPermission(executionId)
      .then((value) => {
        if (active) setLoaded({ chat: executionId, permission: value });
      })
      .catch(() => {
        if (active) onError("Couldn’t load permissions.");
      });
    return () => {
      active = false;
    };
  }, [executionId, onError]);

  const changeMode = async (next: ChatApprovalMode) => {
    if (!executionId || permission?.kind !== "chat" || mutation.busy) return;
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
