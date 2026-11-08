import {
  contextDecoders,
  contextRequests,
  contextRoutes,
  type ContextSelection
} from "@arden-hq/protocol/context";
import { apiDecoded } from "@/api/core";

export const getContextExperiments = (sessionId: string, signal: AbortSignal) =>
  apiDecoded(contextRoutes.experiments(sessionId), contextDecoders.experiments, { signal });

export const setContextSelection = (sessionId: string, selection: ContextSelection) =>
  apiDecoded(contextRoutes.experiments(sessionId), contextDecoders.experiments, {
    method: "PUT",
    body: contextRequests.selection(selection)
  });
