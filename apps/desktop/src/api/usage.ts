import { runRoutes, type SessionUsageReport, type UsageReport } from "@arden-hq/protocol/runs";

import { apiJson } from "@/api/core";

export const getUsageReportApi = (days: number): Promise<UsageReport> =>
  apiJson<UsageReport>(runRoutes.usage({ days }));

export const getSessionUsageApi = (
  sessionId: string,
  limit: number,
  signal: AbortSignal
): Promise<SessionUsageReport> =>
  apiJson<SessionUsageReport>(runRoutes.sessionUsage(sessionId, { limit }), { signal });
