import type { RunDetail } from "@arden-hq/protocol/runs";
import { fetchRunDetail } from "@/api/runs";
import { useCachedRead } from "@/hooks/useCachedRead";

export function useRunDetail(
  runId: string | null | undefined,
  { enabled = true, epoch }: { readonly enabled?: boolean; readonly epoch?: boolean } = {}
): RunDetail | undefined {
  const read = useCachedRead(
    enabled && runId ? runId : null,
    fetchRunDetail,
    epoch === undefined ? {} : { epoch }
  );
  return read.error === null ? read.value : undefined;
}
