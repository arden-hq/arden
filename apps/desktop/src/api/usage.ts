import {
  runDecoders,
  runRoutes,
  type SessionUsageReport,
  type UsageReport
} from "@arden-hq/protocol/runs";

import { apiDecoded } from "@/api/core";

export const getUsageReportApi = (days: number): Promise<UsageReport> =>
  apiDecoded(runRoutes.usage({ days }), runDecoders.usageReport);

export const getSessionUsageApi = (
  sessionId: string,
  limit: number,
  signal: AbortSignal
): Promise<SessionUsageReport> =>
  apiDecoded(runRoutes.sessionUsage(sessionId, { limit }), runDecoders.sessionUsage, { signal });
