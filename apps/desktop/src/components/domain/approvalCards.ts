import { RUN_APPROVAL_ACTION } from "@/lib/protocolValues/runs";
import { useStore } from "@/stores";

export function useWaitsOnCard(toolId: string): boolean {
  return useStore((state) =>
    state.pendingApprovals.some(
      (approval) =>
        approval.toolId === toolId && approval.action !== RUN_APPROVAL_ACTION.verifyOutcome
    )
  );
}
