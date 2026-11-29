import { useQuery } from "@tanstack/react-query";
import type { RunDetail } from "@arden-hq/protocol/runs";
import { fetchRunDetail } from "@/api/runs";
import { queryClient } from "@/lib/data/queryClient";

export function useRunDetail(
  runId: string | null | undefined,
  { enabled = true, epoch }: { readonly enabled?: boolean; readonly epoch?: boolean } = {}
): RunDetail | undefined {
  const active = enabled && Boolean(runId);
  const result = useQuery(
    {
      queryKey: ["run-detail", runId ?? null, epoch ?? null],
      queryFn: ({ signal }) => {
        if (!runId) throw new Error("Missing runId");
        return fetchRunDetail(runId, signal);
      },
      enabled: active
    },
    queryClient
  );
  return result.error === null ? result.data : undefined;
}
