import {
  contextDecoders,
  contextRequests,
  contextRoutes,
  type ContextExperimentReport,
  type ContextSelection
} from "@arden-hq/protocol/context";
import { apiDecoded } from "@/api/core";

export const getContextExperiments = (
  sessionId: string,
  signal: AbortSignal
): Promise<ContextExperimentReport> =>
  apiDecoded(contextRoutes.experiments(sessionId), contextDecoders.experiments, { signal });

export const setContextSelection = (
  sessionId: string,
  selection: ContextSelection
): Promise<ContextExperimentReport> =>
  apiDecoded(contextRoutes.experiments(sessionId), contextDecoders.experiments, {
    method: "PUT",
    body: contextRequests.selection(selection)
  });
