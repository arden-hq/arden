import {
  terminalRequests,
  terminalRoutes,
  type SessionTerminal,
  type SessionTerminalsResponse,
  type TerminalInputResponse,
  type TerminalOutputResponse
} from "@arden-hq/protocol/sessions/terminals";
import { apiJson } from "@/api/core";

export type { SessionTerminal } from "@arden-hq/protocol/sessions/terminals";

export async function listSessionTerminalsApi(sessionId: string): Promise<SessionTerminal[]> {
  const response = await apiJson<SessionTerminalsResponse>(terminalRoutes.list(sessionId));
  return [...response.terminals];
}

export function terminalOutputApi(
  sessionId: string,
  terminalId: number,
  after: number
): Promise<TerminalOutputResponse> {
  return apiJson<TerminalOutputResponse>(terminalRoutes.output(sessionId, terminalId, after));
}

export function terminalInputApi(
  sessionId: string,
  terminalId: number,
  chars: string
): Promise<TerminalInputResponse> {
  return apiJson<TerminalInputResponse>(terminalRoutes.item(sessionId, terminalId, "/input"), {
    method: "POST",
    body: terminalRequests.input({ chars })
  });
}

export async function stopTerminalApi(sessionId: string, terminalId: number): Promise<void> {
  await apiJson(terminalRoutes.item(sessionId, terminalId, "/stop"), {
    method: "POST"
  });
}

export async function closeTerminalApi(sessionId: string, terminalId: number): Promise<void> {
  await apiJson(terminalRoutes.item(sessionId, terminalId), {
    method: "DELETE"
  });
}
