import { cliToolDecoders, cliToolRoutes, type CliToolsReport } from "@arden-hq/protocol/cli-tools";
import { apiDecoded } from "@/api/core";

const DETECTION_TIMEOUT_MS = 30_000;

export const getCliTools = (): Promise<CliToolsReport> =>
  apiDecoded(cliToolRoutes.list, cliToolDecoders.report, { timeout: DETECTION_TIMEOUT_MS });

export const refreshCliTools = (): Promise<CliToolsReport> =>
  apiDecoded(cliToolRoutes.refresh, cliToolDecoders.report, {
    method: "POST",
    timeout: DETECTION_TIMEOUT_MS
  });
