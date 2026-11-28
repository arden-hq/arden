import {
  terminalDecoders,
  terminalRequests,
  terminalRoutes,
  type SessionTerminal,
  type TerminalInputResponse,
  type TerminalOutputResponse
} from "@arden-hq/protocol/sessions/terminals";
import { apiDecoded } from "@/api/core";

export type { SessionTerminal } from "@arden-hq/protocol/sessions/terminals";

export async function listSessionTerminalsApi(sessionId: string): Promise<SessionTerminal[]> {
  const response = await apiDecoded(terminalRoutes.list(sessionId), terminalDecoders.list);
  return [...response.terminals];
}

export function terminalOutputApi(
  sessionId: string,
  terminalId: number,
  after: number
): Promise<TerminalOutputResponse> {
  return apiDecoded(terminalRoutes.output(sessionId, terminalId, after), terminalDecoders.output);
}

export function terminalInputApi(
  sessionId: string,
  terminalId: number,
  chars: string
): Promise<TerminalInputResponse> {
  return apiDecoded(terminalRoutes.item(sessionId, terminalId, "/input"), terminalDecoders.input, {
    method: "POST",
    body: terminalRequests.input({ chars })
  });
}

export async function stopTerminalApi(sessionId: string, terminalId: number): Promise<void> {
  await apiDecoded(terminalRoutes.item(sessionId, terminalId, "/stop"), terminalDecoders.action, {
    method: "POST"
  });
}

export async function closeTerminalApi(sessionId: string, terminalId: number): Promise<void> {
  await apiDecoded(terminalRoutes.item(sessionId, terminalId), terminalDecoders.action, {
    method: "DELETE"
  });
}
