import { useStore } from "@/stores";

export function useWaitsOnCard(toolId: string): boolean {
  return useStore((state) =>
    state.pendingApprovals.some(
      (approval) => approval.toolId === toolId && approval.action !== "verify_outcome"
    )
  );
}
