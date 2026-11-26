import { chatDecoders, chatRoutes, type ReadResponse } from "@arden-hq/protocol/chat";
import {
  spaceDecoders,
  spaceRequests,
  spaceRoutes,
  isSpaceEndConflict,
  type CreateSpaceInput,
  type SpaceEndConflict
} from "@arden-hq/protocol/spaces";
import {
  isSessionEndConflict,
  sessionDecoders,
  sessionRequests,
  sessionRoutes,
  type ArchivedSession,
  type ChatRunningWork,
  type BranchSessionRequest,
  type BranchSessionResponse,
  type ChatFindResponse,
  type ChatSearchResponse,
  type CreateSessionRequest,
  type CreateSessionResponse,
  type HandCaptureRequest,
  type HandCaptureResponse,
  type SessionTriageAction,
  type SessionTriageDecision,
  type SessionListCursor,
  type SessionListOptions,
  type SessionExportFormat,
  type SessionExportResponse,
  type StartOnboardingResponse
} from "@arden-hq/protocol/sessions";
import { apiDecoded, isApiStatus } from "@/api/core";
import type { Space, SessionListItem } from "@/api/types";
import { SESSION_TYPE } from "@/lib/protocolValues/sessions";

export const SESSION_PAGE_SIZE = 100;

export const SESSION_FIRST_PAGE_SIZE = 64;

export interface SessionPage {
  readonly sessions: SessionListItem[];
  readonly nextCursor: SessionListCursor | null;
}

export async function listSessionsPageApi(options: SessionListOptions): Promise<SessionPage> {
  const response = await apiDecoded(sessionRoutes.list(options), sessionDecoders.listResponse);
  return {
    sessions: [...response.sessions],
    nextCursor: response.next_cursor
  };
}

export interface SessionCollections {
  primary: SessionListItem[];
  agents: SessionListItem[];
}

export function splitSessionCollections(sessions: readonly SessionListItem[]): SessionCollections {
  return {
    primary: sessions.filter((session) => session.session_type !== SESSION_TYPE.agent),
    agents: sessions.filter((session) => session.session_type === SESSION_TYPE.agent)
  };
}

export async function listRecentPrimarySessionsApi(limit: number): Promise<SessionListItem[]> {
  const response = await apiDecoded(
    sessionRoutes.list({ limit, scope: "primary" }),
    sessionDecoders.listResponse
  );
  return [...response.sessions];
}

export async function createSessionApi(
  input: CreateSessionRequest = {}
): Promise<CreateSessionResponse> {
  return apiDecoded(sessionRoutes.collection, sessionDecoders.createResponse, {
    method: "POST",
    body: sessionRequests.create(input)
  });
}

export async function renameSessionApi(sessionId: string, name: string): Promise<void> {
  await apiDecoded(sessionRoutes.item(sessionId), sessionDecoders.renameResponse, {
    method: "PATCH",
    body: sessionRequests.rename(name)
  });
}

export async function setSessionModelApi(sessionId: string, model: string | null): Promise<void> {
  await apiDecoded(sessionRoutes.model(sessionId), sessionDecoders.modelResponse, {
    method: "PUT",
    body: sessionRequests.setModel(model)
  });
}

export async function clearSessionApi(sessionId: string): Promise<void> {
  await apiDecoded(sessionRoutes.clear, sessionDecoders.clearResponse, {
    method: "POST",
    body: sessionRequests.clear(sessionId)
  });
}

export async function revertSessionApi(
  sessionId: string,
  input: { turns: number } | { messageId: string }
): Promise<void> {
  await apiDecoded(sessionRoutes.revert, sessionDecoders.revertResponse, {
    method: "POST",
    body: sessionRequests.revert({
      session_id: sessionId,
      ...("turns" in input ? { turns: input.turns } : { message_id: input.messageId })
    })
  });
}

export function markSessionReadApi(sessionId: string): Promise<ReadResponse> {
  return apiDecoded(chatRoutes.markRead({ sessionId }), chatDecoders.read, { method: "POST" });
}

export async function listSpacesApi(): Promise<Space[]> {
  const response = await apiDecoded(spaceRoutes.collection, spaceDecoders.list);
  return [...response.spaces];
}

export function createSpaceApi(payload: CreateSpaceInput): Promise<Space> {
  return apiDecoded(spaceRoutes.collection, spaceDecoders.space, {
    method: "POST",
    body: spaceRequests.create(payload)
  });
}

export async function archiveSpaceApi(
  spaceId: string,
  { stop }: { readonly stop: boolean }
): Promise<void> {
  await apiDecoded(spaceRoutes.archive(spaceId, { stop }), spaceDecoders.archived, {
    method: "DELETE"
  });
}

export function busySpaceChatsOf(error: unknown): SpaceEndConflict["chats"] | undefined {
  if (!isApiStatus(error, 409)) return undefined;
  if (!isSpaceEndConflict(error.data) || error.data.chats.length === 0) return undefined;
  return error.data.chats;
}

export async function moveSessionToSpaceApi(
  sessionId: string,
  spaceId: string | null
): Promise<void> {
  await apiDecoded(sessionRoutes.moveToSpace(sessionId), sessionDecoders.moved, {
    method: "POST",
    body: sessionRequests.moveToSpace(spaceId)
  });
}

export function startOnboardingApi(sessionId: string): Promise<StartOnboardingResponse> {
  return apiDecoded(sessionRoutes.onboarding(sessionId), sessionDecoders.onboardingResponse, {
    method: "POST"
  });
}

export function triageSessionApi(sessionId: string): Promise<SessionTriageDecision> {
  return apiDecoded(sessionRoutes.triage(sessionId), sessionDecoders.triage, {
    method: "POST"
  });
}

export function settleTriageApi(
  sessionId: string,
  action: SessionTriageAction
): Promise<SessionTriageDecision> {
  return apiDecoded(sessionRoutes.triage(sessionId), sessionDecoders.triage, {
    method: "PUT",
    body: sessionRequests.triageAction(action)
  });
}

export function exportSessionApi(
  sessionId: string,
  format: SessionExportFormat
): Promise<SessionExportResponse> {
  return apiDecoded(sessionRoutes.export(sessionId, format), sessionDecoders.exported);
}

export function findInChatApi(
  sessionId: string,
  query: string,
  signal: AbortSignal
): Promise<ChatFindResponse> {
  return apiDecoded(sessionRoutes.find(sessionId, query), sessionDecoders.find, { signal });
}

export function searchChatsApi(query: string, signal: AbortSignal): Promise<ChatSearchResponse> {
  return apiDecoded(sessionRoutes.search(query), sessionDecoders.search, { signal });
}

export async function archiveSessionApi(
  sessionId: string,
  { stop }: { readonly stop: boolean }
): Promise<void> {
  await apiDecoded(sessionRoutes.archive(sessionId, { stop }), sessionDecoders.lifecycleResponse, {
    method: "DELETE"
  });
}

export function runningWorkOf(error: unknown): ChatRunningWork | undefined {
  if (!isApiStatus(error, 409)) return undefined;
  if (!isSessionEndConflict(error.data)) return undefined;
  return error.data.running ?? undefined;
}

export type { ArchivedSession };

export async function listArchivedSessionsApi(): Promise<ArchivedSession[]> {
  const response = await apiDecoded(sessionRoutes.archived, sessionDecoders.archivedResponse);
  return [...response.sessions];
}

export async function restoreSessionApi(sessionId: string): Promise<void> {
  await apiDecoded(sessionRoutes.restore(sessionId), sessionDecoders.lifecycleResponse, {
    method: "POST"
  });
}

export async function continueRunApi(sessionId: string): Promise<void> {
  await apiDecoded(sessionRoutes.continueRun(sessionId), sessionDecoders.lifecycleResponse, {
    method: "POST"
  });
}

export async function permanentlyDeleteSessionApi(
  sessionId: string,
  { stop }: { readonly stop: boolean }
): Promise<void> {
  await apiDecoded(
    sessionRoutes.permanentDelete(sessionId, { stop }),
    sessionDecoders.lifecycleResponse,
    { method: "DELETE" }
  );
}

export function branchSessionApi(
  sessionId: string,
  payload: BranchSessionRequest
): Promise<BranchSessionResponse> {
  return apiDecoded(sessionRoutes.branch(sessionId), sessionDecoders.branchResponse, {
    method: "POST",
    body: sessionRequests.branch({
      ...payload,
      request_id: payload.request_id ?? crypto.randomUUID()
    })
  });
}

export function handCaptureApi(input: HandCaptureRequest): Promise<HandCaptureResponse> {
  return apiDecoded(sessionRoutes.capture, sessionDecoders.capture, {
    method: "POST",
    body: sessionRequests.capture(input)
  });
}
