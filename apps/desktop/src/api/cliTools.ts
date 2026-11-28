import { cliToolRoutes, type CliToolsReport } from "@arden-hq/protocol/cli-tools";
import { apiJson } from "@/api/core";

const DETECTION_TIMEOUT_MS = 30_000;

export const getCliTools = (): Promise<CliToolsReport> =>
  apiJson<CliToolsReport>(cliToolRoutes.list, { timeout: DETECTION_TIMEOUT_MS });

export const refreshCliTools = (): Promise<CliToolsReport> =>
  apiJson<CliToolsReport>(cliToolRoutes.refresh, {
    method: "POST",
    timeout: DETECTION_TIMEOUT_MS
  });
