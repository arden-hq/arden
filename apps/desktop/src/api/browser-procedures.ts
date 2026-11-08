import {
  type BrowserProcedureDetail,
  type BrowserProcedureList,
  browserProcedureDecoders,
  browserProcedureRequests,
  browserProcedureRoutes
} from "@arden-hq/protocol/browser-procedures";
import { apiDecoded } from "@/api/core";

export function listBrowserProcedures(signal: AbortSignal): Promise<BrowserProcedureList> {
  return apiDecoded(browserProcedureRoutes.list, browserProcedureDecoders.list, { signal });
}

export function fetchBrowserProcedure(
  id: string,
  signal: AbortSignal
): Promise<BrowserProcedureDetail> {
  return apiDecoded(browserProcedureRoutes.detail(id), browserProcedureDecoders.detail, { signal });
}

export async function setBrowserProcedureEnabled(input: {
  id: string;
  enabled: boolean;
}): Promise<void> {
  await apiDecoded(browserProcedureRoutes.procedure(input.id), browserProcedureDecoders.mutation, {
    method: "PATCH",
    body: browserProcedureRequests.setEnabled({ enabled: input.enabled })
  });
}

export async function setBrowserProceduresEnabled(input: { enabled: boolean }): Promise<void> {
  await apiDecoded(browserProcedureRoutes.settings, browserProcedureDecoders.mutation, {
    method: "PATCH",
    body: browserProcedureRequests.setEnabled(input)
  });
}
