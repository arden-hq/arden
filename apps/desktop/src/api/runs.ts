import { runDecoders, runRoutes, type RunDetail, type RunEventPage } from "@arden-hq/protocol/runs";
import { apiDecoded } from "@/api/core";

export function fetchRunDetail(runId: string, signal?: AbortSignal): Promise<RunDetail> {
  return apiDecoded(
    runRoutes.detail(runId),
    runDecoders.detail,
    signal === undefined ? {} : { signal }
  );
}

export function fetchRunEvents(
  runId: string,
  afterSequence: number,
  signal: AbortSignal
): Promise<RunEventPage> {
  return apiDecoded(runRoutes.events(runId, { afterSequence, limit: 200 }), runDecoders.eventPage, {
    signal
  });
}
