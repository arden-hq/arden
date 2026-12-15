import { Schema } from "effect"
import { decoderFor, routeFor, strictEncoderFor } from "../common/boundary.js"
import { appendSearch, encodeSegment, routeSegment } from "../common/routes.js"
import {
  BranchSessionRequestSchema,
  BranchSessionResponseSchema,
  ArchivedSessionsResponseSchema,
  CHAT_SEARCH_SCOPE,
  ChatFindResponseSchema,
  ChatSearchResponseSchema,
  ChatSearchScopeSchema,
  ClearSessionRequestSchema,
  ClearSessionResponseSchema,
  ResetSessionContextRequestSchema,
  ResetSessionContextResponseSchema,
  CreateSessionRequestSchema,
  CreateSessionResponseSchema,
  FindQueryTextSchema,
  HandCaptureRequestSchema,
  HandCaptureResponseSchema,
  MoveSessionToSpaceResponseSchema,
  RenameSessionResponseSchema,
  RevertSessionResponseSchema,
  SessionExportResponseSchema,
  SessionLifecycleResponseSchema,
  StartOnboardingResponseSchema,
  UpdateSessionModelResponseSchema,
  UpdateSessionServiceTierRequestSchema,
  UpdateSessionServiceTierResponseSchema,
  MoveSessionToSpaceRequestSchema,
  RenameSessionRequestSchema,
  RevertSessionRequestSchema,
  SESSION_LIST_FILTER,
  SESSION_LIST_PAGE,
  SessionEndConflictSchema,
  SessionExportFormatSchema,
  SessionListOptionsSchema,
  SessionListResponseSchema,
  SessionTriageActionRequestSchema,
  SessionTriageDecisionSchema,
  UpdateSessionModelRequestSchema,
  type ChatSearchScope,
  type SessionChatModel,
  type SessionExportFormat,
  type SessionListFilter,
  type SessionListPage,
  type SessionServiceTier,
  type SessionSpace,
  type SessionTarget,
  type SessionTriageAction
} from "./schema.js"

export * from "./schema.js"
export * from "./presentation.js"

export const isSessionEndConflict = Schema.is(SessionEndConflictSchema)

export const sessionDecoders = {
  listResponse: decoderFor(SessionListResponseSchema, "Invalid session-list response"),
  createResponse: decoderFor(CreateSessionResponseSchema, "Invalid create-session response"),
  branchResponse: decoderFor(BranchSessionResponseSchema, "Invalid branch-session response"),
  renameResponse: decoderFor(RenameSessionResponseSchema, "Invalid rename-session response"),
  modelResponse: decoderFor(UpdateSessionModelResponseSchema, "Invalid session-model response"),
  serviceTierResponse: decoderFor(
    UpdateSessionServiceTierResponseSchema,
    "Invalid session-service-tier response"
  ),
  clearResponse: decoderFor(ClearSessionResponseSchema, "Invalid clear-session response"),
  resetContextResponse: decoderFor(
    ResetSessionContextResponseSchema,
    "Invalid reset-session-context response"
  ),
  revertResponse: decoderFor(RevertSessionResponseSchema, "Invalid revert-session response"),
  moveResponse: decoderFor(MoveSessionToSpaceResponseSchema, "Invalid move-session response"),
  lifecycleResponse: decoderFor(
    SessionLifecycleResponseSchema,
    "Invalid session-lifecycle response"
  ),
  archivedResponse: decoderFor(
    ArchivedSessionsResponseSchema,
    "Invalid archived-sessions response"
  ),
  onboardingResponse: decoderFor(StartOnboardingResponseSchema, "Invalid onboarding response"),
  triageDecision: decoderFor(SessionTriageDecisionSchema, "Invalid session-triage decision"),
  exportResponse: decoderFor(SessionExportResponseSchema, "Invalid session-export response"),
  findResponse: decoderFor(ChatFindResponseSchema, "Invalid chat-find response"),
  searchResponse: decoderFor(ChatSearchResponseSchema, "Invalid chat-search response"),
  captureResponse: decoderFor(HandCaptureResponseSchema, "Invalid hand-capture response")
} as const

const renameRequest = strictEncoderFor(RenameSessionRequestSchema, "Invalid rename-session request")
const modelRequest = strictEncoderFor(
  UpdateSessionModelRequestSchema,
  "Invalid session-model request"
)
const serviceTierRequest = strictEncoderFor(
  UpdateSessionServiceTierRequestSchema,
  "Invalid session-service-tier request"
)
const clearRequest = strictEncoderFor(ClearSessionRequestSchema, "Invalid clear-session request")
const resetContextRequest = strictEncoderFor(
  ResetSessionContextRequestSchema,
  "Invalid reset-session-context request"
)
const triageActionRequest = strictEncoderFor(
  SessionTriageActionRequestSchema,
  "Invalid session-triage action request"
)
const moveRequest = strictEncoderFor(
  MoveSessionToSpaceRequestSchema,
  "Invalid move-session request"
)

export const sessionRequests = {
  create: strictEncoderFor(CreateSessionRequestSchema, "Invalid create-session request"),
  branch: strictEncoderFor(BranchSessionRequestSchema, "Invalid branch-session request"),
  rename: (name: string): string => renameRequest({ name }),
  setModel: (chatModel: SessionChatModel): string => modelRequest({ chat_model: chatModel }),
  setServiceTier: (serviceTier: SessionServiceTier): string =>
    serviceTierRequest({ service_tier: serviceTier }),
  clear: (target: SessionTarget): string => clearRequest({ target }),
  resetContext: (target: SessionTarget): string => resetContextRequest({ target }),
  revert: strictEncoderFor(RevertSessionRequestSchema, "Invalid revert-session request"),
  moveToSpace: (space: SessionSpace): string => moveRequest({ space }),
  triageAction: (action: SessionTriageAction): string => triageActionRequest({ action }),
  capture: strictEncoderFor(HandCaptureRequestSchema, "Invalid capture request")
} as const

const filterParams = (filter: SessionListFilter): ReadonlyArray<readonly [string, string]> => {
  switch (filter.kind) {
    case SESSION_LIST_FILTER.all:
      return []
    case SESSION_LIST_FILTER.space:
      return [["space_id", filter.space_id]]
    case SESSION_LIST_FILTER.children:
      return [["parent_session_ids", filter.parent_session_ids.join(",")]]
    case SESSION_LIST_FILTER.sessions:
      return [["session_ids", filter.session_ids.join(",")]]
    case SESSION_LIST_FILTER.ref:
      return [["session_ref", filter.session_ref]]
  }
}

const pageParams = (page: SessionListPage): ReadonlyArray<readonly [string, string | number]> => {
  switch (page.kind) {
    case SESSION_LIST_PAGE.first:
      return []
    case SESSION_LIST_PAGE.offset:
      return [["offset", page.offset]]
    case SESSION_LIST_PAGE.after:
      return [
        ["cursor_at", page.cursor.at],
        ["cursor_id", page.cursor.session_id]
      ]
  }
}

const sessionPath = (sessionId: string): string => `/sessions/${encodeSegment(sessionId)}`
const sessionRoute = (suffix: string, message: string) =>
  routeFor(routeSegment(), (sessionId) => `${sessionPath(sessionId)}${suffix}`, message)

const exportRoute = routeFor(
  Schema.Struct({ sessionId: routeSegment(), format: SessionExportFormatSchema }),
  ({ sessionId, format }) => appendSearch(`${sessionPath(sessionId)}/export`, [["format", format]]),
  "Invalid session-export route"
)
const findRoute = routeFor(
  Schema.Struct({ sessionId: routeSegment(), query: FindQueryTextSchema }),
  ({ sessionId, query }) => appendSearch(`${sessionPath(sessionId)}/find`, [["q", query]]),
  "Invalid chat-find route"
)
const searchRoute = routeFor(
  Schema.Struct({
    query: FindQueryTextSchema,
    scope: ChatSearchScopeSchema
  }),
  ({ query, scope }) =>
    appendSearch("/sessions/search", [
      ["q", query],
      ["scope", scope]
    ]),
  "Invalid chat-search route"
)
const endRoute = (suffix: string, message: string) => {
  const encode = routeFor(
    Schema.Struct({ sessionId: routeSegment(), stop: Schema.Boolean }),
    ({ sessionId, stop }) => appendSearch(`${sessionPath(sessionId)}${suffix}`, [["stop", stop]]),
    message
  )
  return (sessionId: string, { stop }: { readonly stop: boolean }): string =>
    encode({ sessionId, stop })
}

export const sessionRoutes = {
  collection: "/sessions",
  capture: "/captures",
  list: routeFor(
    SessionListOptionsSchema,
    (options) =>
      appendSearch("/sessions", [
        ["scope", options.scope],
        ["live", options.live],
        ["limit", options.limit],
        ["sort", options.sort],
        ["filter", options.filter.kind],
        ...filterParams(options.filter),
        ["page", options.page.kind],
        ...pageParams(options.page)
      ]),
    "Invalid session-list route"
  ),
  archived: "/sessions/archived",
  clear: "/session/clear",
  resetContext: "/session/reset-context",
  revert: "/session/revert",
  item: sessionRoute("", "Invalid session route"),
  branch: sessionRoute("/branch", "Invalid session-branch route"),
  model: sessionRoute("/model", "Invalid session-model route"),
  serviceTier: sessionRoute("/service-tier", "Invalid session-service-tier route"),
  moveToSpace: sessionRoute("/space", "Invalid move-session route"),
  export: (sessionId: string, format: SessionExportFormat): string =>
    exportRoute({ sessionId, format }),
  restore: sessionRoute("/restore", "Invalid session-restore route"),
  onboarding: sessionRoute("/onboarding", "Invalid onboarding route"),
  continueRun: sessionRoute("/continue", "Invalid session-continue route"),
  triage: sessionRoute("/triage", "Invalid session-triage route"),
  find: (sessionId: string, query: string): string => findRoute({ sessionId, query }),
  search: (query: string, scope: ChatSearchScope = CHAT_SEARCH_SCOPE.active): string =>
    searchRoute({ query, scope }),
  archive: endRoute("", "Invalid session-archive route"),
  permanentDelete: endRoute("/permanent", "Invalid permanent-delete route")
} as const
