import {
  type BrowserProcedureDetail,
  type BrowserProcedureList,
  browserProcedureRequests,
  browserProcedureRoutes
} from "@arden-hq/protocol/browser-procedures";
import { apiJson } from "@/api/core";

export function listBrowserProcedures(signal: AbortSignal): Promise<BrowserProcedureList> {
  return apiJson<BrowserProcedureList>(browserProcedureRoutes.list, { signal });
}

export function fetchBrowserProcedure(
  id: string,
  signal: AbortSignal
): Promise<BrowserProcedureDetail> {
  return apiJson<BrowserProcedureDetail>(browserProcedureRoutes.detail(id), { signal });
}

export async function setBrowserProcedureEnabled(input: {
  id: string;
  enabled: boolean;
}): Promise<void> {
  await apiJson(browserProcedureRoutes.procedure(input.id), {
    method: "PATCH",
    body: browserProcedureRequests.setEnabled({ enabled: input.enabled })
  });
}

export async function setBrowserProceduresEnabled(input: { enabled: boolean }): Promise<void> {
  await apiJson(browserProcedureRoutes.settings, {
    method: "PATCH",
    body: browserProcedureRequests.setEnabled(input)
  });
}
