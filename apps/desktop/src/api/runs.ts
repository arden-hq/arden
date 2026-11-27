import { runRoutes, type RunDetail, type RunEventPage } from "@arden-hq/protocol/runs";
import { apiJson } from "@/api/core";

export function fetchRunDetail(runId: string, signal?: AbortSignal): Promise<RunDetail> {
  return apiJson<RunDetail>(runRoutes.detail(runId), signal === undefined ? {} : { signal });
}

export function fetchRunEvents(
  runId: string,
  afterSequence: number,
  signal: AbortSignal
): Promise<RunEventPage> {
  return apiJson<RunEventPage>(runRoutes.events(runId, { afterSequence, limit: 200 }), {
    signal
  });
}
