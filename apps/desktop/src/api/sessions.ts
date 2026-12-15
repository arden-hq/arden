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
  RUNNING_WORK,
  SESSION_LIST_NEXT,
  AGENT_WORKSPACE,
  SESSION_SPACE,
  SESSION_SUMMARY,
  SESSION_LIST_FILTER,
  SESSION_LIST_PAGE,
  sessionDecoders,
  sessionRequests,
  sessionRoutes,
  type ArchivedSession,
  type ChatRunningWork,
  type BranchSessionRequest,
  type BranchSessionResponse,
  type ChatFindResponse,
  type ChatSearchResponse,
  type ChatSearchScope,
  type CreateSessionRequest,
  type ResetSessionContextResponse,
  type RevertSessionRequest,
  type SessionChatModel,
  type SessionServiceTier,
  type SessionSpace,
  type SessionListResponse,
  type SessionTarget,
  type CreateSessionResponse,
  type SessionTriageAction,
  type SessionTriageDecision,
  type SessionListCursor,
  type ListedSession,
  type SessionListFilter,
  type SessionListOptions,
  type SessionListScope,
  type SessionListSort,
  type SessionExportFormat,
  type SessionExportResponse,
  type StartOnboardingResponse
} from "@arden-hq/protocol/sessions";
import { apiDecoded, isApiStatus } from "@/api/core";
import type { Space, SessionListItem } from "@/api/types";

export const SESSION_PAGE_SIZE = 100;

function isListedSession(session: SessionListItem): session is ListedSession {
  return "summary" in session && "agent_workspace" in session;
}

export function summaryTextOf(session: SessionListItem): string | undefined {
  if (!isListedSession(session)) return undefined;
  return session.summary.kind === SESSION_SUMMARY.summary ? session.summary.text : undefined;
}

export function agentWorkspaceOf(session: SessionListItem): string | undefined {
  if (!isListedSession(session)) return undefined;
  return session.agent_workspace.kind === AGENT_WORKSPACE.workspace
    ? session.agent_workspace.path
    : undefined;
}

export function sessionSpaceOf(spaceId: string | null): SessionSpace {
  return spaceId === null
    ? { kind: SESSION_SPACE.none }
    : { kind: SESSION_SPACE.space, space_id: spaceId };
}

export const SESSION_FIRST_PAGE_SIZE = 64;

export interface SessionPage {
  readonly sessions: SessionListItem[];
  readonly next: SessionListResponse["next"];
}

export interface SessionQuery {
  readonly scope: SessionListScope;
  readonly limit: number;
  readonly sort?: SessionListSort;
  readonly live?: boolean;
  readonly filter?: SessionListFilter;
  readonly cursor?: SessionListCursor | null;
}

function sessionListOptions(query: SessionQuery): SessionListOptions {
  return {
    scope: query.scope,
    live: query.live ?? false,
    limit: query.limit,
    sort: query.sort ?? "activity",
    filter: query.filter ?? { kind: SESSION_LIST_FILTER.all },
    page:
      query.cursor === undefined || query.cursor === null
        ? { kind: SESSION_LIST_PAGE.first }
        : { kind: SESSION_LIST_PAGE.after, cursor: query.cursor }
  };
}

export function nextCursorOf(next: SessionPage["next"]): SessionListCursor | null {
  return next.kind === SESSION_LIST_NEXT.more ? next.cursor : null;
}

export async function listSessionsPageApi(query: SessionQuery): Promise<SessionPage> {
  const response = await apiDecoded(
    sessionRoutes.list(sessionListOptions(query)),
    sessionDecoders.listResponse
  );
  return {
    sessions: [...response.sessions],
    next: response.next
  };
}

export interface SessionCollections {
  primary: SessionListItem[];
  agents: SessionListItem[];
}

export function splitSessionCollections(sessions: readonly SessionListItem[]): SessionCollections {
  return {
    primary: sessions.filter((session) => session.session_type !== "agent"),
    agents: sessions.filter((session) => session.session_type === "agent")
  };
}

export async function createSessionApi(
  input: CreateSessionRequest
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

export async function setSessionModelApi(
  sessionId: string,
  model: SessionChatModel
): Promise<{ readonly service_tier: SessionServiceTier }> {
  const response = await apiDecoded(sessionRoutes.model(sessionId), sessionDecoders.modelResponse, {
    method: "PUT",
    body: sessionRequests.setModel(model)
  });
  return { service_tier: response.service_tier };
}

export async function setSessionServiceTierApi(
  sessionId: string,
  serviceTier: SessionServiceTier
): Promise<void> {
  await apiDecoded(sessionRoutes.serviceTier(sessionId), sessionDecoders.serviceTierResponse, {
    method: "PUT",
    body: sessionRequests.setServiceTier(serviceTier)
  });
}

export async function clearSessionApi(target: SessionTarget): Promise<void> {
  await apiDecoded(sessionRoutes.clear, sessionDecoders.clearResponse, {
    method: "POST",
    body: sessionRequests.clear(target)
  });
}

export function resetSessionContextApi(
  target: SessionTarget
): Promise<ResetSessionContextResponse> {
  return apiDecoded(sessionRoutes.resetContext, sessionDecoders.resetContextResponse, {
    method: "POST",
    body: sessionRequests.resetContext(target)
  });
}

export async function revertSessionApi(input: RevertSessionRequest): Promise<void> {
  await apiDecoded(sessionRoutes.revert, sessionDecoders.revertResponse, {
    method: "POST",
    body: sessionRequests.revert(input)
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

export async function moveSessionToSpaceApi(sessionId: string, space: SessionSpace): Promise<void> {
  await apiDecoded(sessionRoutes.moveToSpace(sessionId), sessionDecoders.moveResponse, {
    method: "POST",
    body: sessionRequests.moveToSpace(space)
  });
}

export function startOnboardingApi(sessionId: string): Promise<StartOnboardingResponse> {
  return apiDecoded(sessionRoutes.onboarding(sessionId), sessionDecoders.onboardingResponse, {
    method: "POST"
  });
}

export function triageSessionApi(sessionId: string): Promise<SessionTriageDecision> {
  return apiDecoded(sessionRoutes.triage(sessionId), sessionDecoders.triageDecision, {
    method: "POST"
  });
}

export function settleTriageApi(
  sessionId: string,
  action: SessionTriageAction
): Promise<SessionTriageDecision> {
  return apiDecoded(sessionRoutes.triage(sessionId), sessionDecoders.triageDecision, {
    method: "PUT",
    body: sessionRequests.triageAction(action)
  });
}

export function exportSessionApi(
  sessionId: string,
  format: SessionExportFormat
): Promise<SessionExportResponse> {
  return apiDecoded(sessionRoutes.export(sessionId, format), sessionDecoders.exportResponse);
}

export function findInChatApi(
  sessionId: string,
  query: string,
  signal: AbortSignal
): Promise<ChatFindResponse> {
  return apiDecoded(sessionRoutes.find(sessionId, query), sessionDecoders.findResponse, { signal });
}

export function searchChatsApi(
  query: string,
  signal: AbortSignal,
  scope?: ChatSearchScope
): Promise<ChatSearchResponse> {
  return apiDecoded(sessionRoutes.search(query, scope), sessionDecoders.searchResponse, { signal });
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
  return error.data.running.kind === RUNNING_WORK.running ? error.data.running.work : undefined;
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
    body: sessionRequests.branch(payload)
  });
}
