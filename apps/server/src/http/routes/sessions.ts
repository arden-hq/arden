import { queryFlag } from "@arden-hq/protocol/common"
import {
  BrowserScopeInputSchema,
  BrowserScopeSnapshotSchema
} from "@arden-hq/protocol/effect/browser-scope"
import { ReadResponseSchema } from "@arden-hq/protocol/effect/chat"
import { RecordedHistoryPageSchema } from "@arden-hq/protocol/effect/history"
import {
  ArchivedSessionsResponseSchema,
  BranchSessionRequestSchema,
  BranchSessionResponseSchema,
  ChatFindQuerySchema,
  ChatFindResponseSchema,
  ChatSearchQuerySchema,
  ChatSearchResponseSchema,
  ClearSessionRequestSchema,
  ClearSessionResponseSchema,
  CreateSessionRequestSchema,
  CreateSessionResponseSchema,
  MoveSessionToSpaceRequestSchema,
  MoveSessionToSpaceResponseSchema,
  RenameSessionRequestSchema,
  RenameSessionResponseSchema,
  ResetSessionContextRequestSchema,
  ResetSessionContextResponseSchema,
  RevertSessionRequestSchema,
  RevertSessionResponseSchema,
  SessionEndQuerySchema,
  SessionExportQuerySchema,
  SessionExportResponseSchema,
  SessionLifecycleResponseSchema,
  SessionListQuerySchema,
  SessionListResponseSchema,
  SessionTriageActionRequestSchema,
  SessionTriageDecisionSchema,
  StartOnboardingResponseSchema,
  UpdateSessionModelRequestSchema,
  UpdateSessionModelResponseSchema,
  UpdateSessionServiceTierRequestSchema,
  UpdateSessionServiceTierResponseSchema
} from "@arden-hq/protocol/effect/sessions"
import {
  VisualizationManifestListSchema,
  VisualizationManifestResponseSchema,
  VisualizationRefSchema
} from "@arden-hq/protocol/effect/visualizations"
import {
  BRANCH_REQUEST,
  CHAT_SEARCH_MATCH,
  CLEARED,
  CONTEXT_RESET,
  PARENT_MESSAGE,
  REVERT_TO,
  RUNNING_WORK,
  SEARCH_PREVIEW,
  SESSION_LIST_FILTER,
  SESSION_LIST_NEXT,
  SESSION_LIST_PAGE,
  SESSION_LIST_SORT,
  SESSION_ORIGIN,
  SESSION_TARGET,
  type SessionListCursor,
  type SessionListSort,
  type SessionTarget
} from "@arden-hq/protocol/sessions"
import { DateTime, Effect, Match, Schema } from "effect"
import { HttpServerResponse } from "effect/unstable/http"
import {
  CONVERSATION_ERROR_REASON,
  ConversationArtifactError
} from "../../artifacts/conversation-model.js"
import { ConversationArtifacts } from "../../artifacts/conversation.js"
import {
  makeSessionTriage,
  makeSessionTriageAction,
  type SessionTriageConflict
} from "../../assist/session-triage.js"
import { ChatStop, END_RESULT, type ChatEnd } from "../../chat/chat-stop.js"
import { ChatMessage } from "../../chat/message.js"
import { CHAT_MESSAGE_FAILURE, type ChatMessageFailure } from "../../chat/message-errors.js"
import { onboardingKickoff } from "../../chat/message-input.js"
import { makeOnboardingStart } from "../../chat/onboarding-start.js"
import { makeForkPreparation } from "../../chat/session-fork.js"
import { Memory } from "../../memory/service.js"
import { StructuredCompletion } from "../../models/structured-completion.js"
import { STORE_REASON } from "../../persistence/errors.js"
import { RecordedHistoryHttpQuerySchema } from "../../persistence/history.js"
import { ModelStore } from "../../persistence/models/store.js"
import { RunQueries, type RunQueryError } from "../../persistence/runs/queries.js"
import { type ScriptStoreError } from "../../persistence/scripts/store.js"
import { sessionLineage } from "../../persistence/sessions/lineage.js"
import { SessionQueries, type SessionQueryFailure } from "../../persistence/sessions/queries.js"
import { SessionReadState } from "../../persistence/sessions/read-state.js"
import {
  SessionStore,
  SessionStoreError,
  type SessionListEntry,
  type SessionListQuery
} from "../../persistence/sessions/store.js"
import { SpaceStore, type SpaceStoreError } from "../../persistence/spaces/store.js"
import {
  TranscriptQueries,
  TranscriptSearchError,
  type ChatSearchHit
} from "../../persistence/transcript/queries.js"
import { type WorkStoreError } from "../../persistence/work/store.js"
import { makeSessionCreation } from "../../sessions/create.js"
import {
  makeSessionExportModel,
  readSessionExportTranscript,
  renderSessionExport
} from "../../sessions/export.js"
import {
  modelIdOf,
  nameText,
  serviceTierIdOf,
  sessionChatModel,
  sessionName,
  sessionServiceTier,
  sessionSpace,
  spaceIdOf
} from "../../sessions/session-states.js"
import { SessionFileCleanup } from "../../storage/session-file-cleanup.js"
import { Wiki } from "../../wiki/service.js"
import {
  badRequest,
  conflict,
  failInternal,
  internalError,
  notFound,
  orNotFound,
  StoreConflict,
  storeErrorToHttp
} from "../errors.js"
import { LOCAL_CALLER, LocalCaller } from "../middleware/local-only.js"
import { defineRoutes, RawResponse } from "../route.js"
import { NO_TURNS, visualizationToWire } from "../sessions/visualization-wire.js"
import {
  archivedSessionToWire,
  branchedSessionToWire,
  createdSessionToWire,
  listedSessionToWire,
  sessionListCursorToWire
} from "../wire/sessions.js"

const CHAT_SEARCH_LIMIT = 20
const sessionIdParam = { sessionId: Schema.NonEmptyString }
const vizParams = { sessionId: Schema.NonEmptyString, artifactRef: VisualizationRefSchema }
const targetSessionId = (target: SessionTarget): string | undefined =>
  target.kind === SESSION_TARGET.session ? target.session_id : undefined

const idList = (ids: string): ReadonlyArray<string> => ids.split(",").filter((id) => id.length > 0)

const listOptions = (query: typeof SessionListQuerySchema.Type): SessionListQuery => {
  let filter: SessionListQuery = {}
  if (query.filter === SESSION_LIST_FILTER.space) filter = { spaceId: query.space_id }
  else if (query.filter === SESSION_LIST_FILTER.children)
    filter = { parentSessionIds: idList(query.parent_session_ids) }
  else if (query.filter === SESSION_LIST_FILTER.sessions)
    filter = { sessionIds: idList(query.session_ids) }
  else if (query.filter === SESSION_LIST_FILTER.ref) filter = { sessionRef: query.session_ref }
  let page: SessionListQuery = {}
  if (query.page === SESSION_LIST_PAGE.offset) page = { offset: query.offset }
  else if (query.page === SESSION_LIST_PAGE.after)
    page = { cursor: { at: query.cursor_at, sessionId: query.cursor_id } }
  return {
    ...filter,
    ...page,
    scope: query.scope,
    live: queryFlag(query.live),
    limit: query.limit,
    sort: query.sort
  }
}

const sessionCursor = (session: SessionListEntry, sort: SessionListSort): SessionListCursor =>
  sessionListCursorToWire({
    at:
      sort === SESSION_LIST_SORT.accessed
        ? (session.lastAccessedAt ?? session.lastActivity)
        : session.lastActivity,
    sessionId: session.sessionId
  })

const artifactHttpError = (error: ConversationArtifactError) =>
  error.reason === CONVERSATION_ERROR_REASON.quota
    ? internalError(error)
    : storeErrorToHttp({ reason: error.reason, message: error.message })

const triageActionError = (
  error: SessionTriageConflict | SessionStoreError | SpaceStoreError | SessionQueryFailure
) =>
  Match.value(error).pipe(
    Match.tag("SessionTriageConflict", (item) => new StoreConflict({ detail: item.message })),
    Match.tag("SessionQueryError", "SessionDataCorruptionError", (failure) =>
      internalError(failure)
    ),
    Match.orElse((other) => storeErrorToHttp(other))
  )

const endRefusal = (
  error: SessionStoreError | RunQueryError | ScriptStoreError | WorkStoreError | ChatMessageFailure
) =>
  Match.valueTags(error, {
    SessionStoreError: (failure) =>
      failure.reason === STORE_REASON.conflict
        ? conflict({ detail: failure.message, running: { kind: RUNNING_WORK.none } })
        : storeErrorToHttp(failure),
    RunQueryError: (failure) => internalError(failure),
    ScriptStoreError: (failure) => internalError(failure),
    WorkStoreError: (failure) => internalError(failure),
    ChatMessageError: (failure) => internalError(failure),
    ChatMessageConflictError: (failure) => internalError(failure)
  })

export const sessionRoutes = defineRoutes(
  Effect.gen(function* () {
    const store = yield* SessionStore
    const sessions = yield* SessionQueries
    const transcript = yield* TranscriptQueries
    const readState = yield* SessionReadState
    const memory = yield* Memory
    const models = yield* ModelStore
    const spaces = yield* SpaceStore
    const completion = yield* StructuredCompletion
    const artifacts = yield* ConversationArtifacts
    const runs = yield* RunQueries
    const fileCleanup = yield* SessionFileCleanup
    const chat = yield* ChatMessage
    const wiki = yield* Wiki
    const chatStop = yield* ChatStop

    const creation = makeSessionCreation({ store, models })
    const startOnboarding = yield* makeOnboardingStart({ store, send: chat.send })
    const triage = makeSessionTriage({ completion, sessions, spaces, store, wiki })
    const settleTriage = makeSessionTriageAction({ completion, sessions, spaces, store, wiki })
    const forkPreparation = makeForkPreparation({
      store,
      artifacts,
      stop: chatStop,
      cleanup: fileCleanup
    })

    const kickoff = (sessionId: string) =>
      chat.send(onboardingKickoff(sessionId)).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Onboarding chat opened without Arden's first message", {
            sessionId,
            cause
          })
        )
      )

    const artifactLineage = Effect.fn("SessionRoutes.artifactLineage")(function* (
      sessionId: string
    ) {
      const header = yield* sessions.loadHistoryHeader(sessionId)
      if (header === null) return null
      return yield* sessionLineage(sessions, sessionId).pipe(
        Effect.map((lineage) => lineage.map((entry) => entry.sessionId)),
        Effect.tapError((error) =>
          Effect.logWarning("Artifact lineage failed", { sessionId, error })
        ),
        Effect.orElseSucceed((): ReadonlyArray<string> => [sessionId])
      )
    })

    const readInLineage = (lineage: ReadonlyArray<string>, ref: string) =>
      lineage
        .slice(1)
        .reduce(
          (found, owner) =>
            found.pipe(
              Effect.catchIf(
                (error) => error.reason === CONVERSATION_ERROR_REASON.notFound,
                () => artifacts.read(owner, ref)
              )
            ),
          artifacts.read(lineage[0] ?? "", ref)
        )
        .pipe(Effect.mapError(artifactHttpError))

    const endChat = Effect.fn("SessionRoutes.endChat")(function* (
      sessionId: string,
      action: ChatEnd,
      stop: (typeof SessionEndQuerySchema.Type)["stop"]
    ) {
      const ended = yield* chatStop.end({ sessionId, action, stop: queryFlag(stop) }).pipe(
        Effect.tapError((error) =>
          error instanceof SessionStoreError
            ? Effect.void
            : Effect.logWarning("Could not stop a chat's work", { sessionId, action, error })
        ),
        Effect.mapError(endRefusal)
      )
      switch (ended.kind) {
        case END_RESULT.ended:
          return
        case END_RESULT.not_found:
          return yield* notFound()
        case END_RESULT.running:
          return yield* conflict({
            detail: "The chat still has work running",
            running: { kind: RUNNING_WORK.running, work: ended.running }
          })
      }
    })

    const branchSession = Effect.fn("SessionRoutes.branch")(function* (
      sessionId: string,
      payload: typeof BranchSessionRequestSchema.Type
    ) {
      const branched = yield* store.branch(sessionId, {
        name: nameText(payload.name) ?? undefined,
        upToMessageId:
          payload.up_to.kind === PARENT_MESSAGE.message ? payload.up_to.message_id : undefined,
        requestId:
          payload.request.kind === BRANCH_REQUEST.keyed ? payload.request.request_id : undefined,
        shareResources: payload.share_resources
      })
      if (branched === undefined) return yield* notFound()
      const ready = yield* forkPreparation
        .finishOrDiscard({
          sourceSessionId: sessionId,
          childSessionId: branched.sessionId
        })
        .pipe(
          Effect.catchTag("ConversationArtifactError", (error) =>
            Effect.fail(artifactHttpError(error))
          )
        )
      if (!ready) return yield* notFound()
      return branchedSessionToWire(branched)
    })

    const listVisualizations = Effect.fn("SessionRoutes.visualizations")(function* (
      sessionId: string
    ) {
      const lineage = yield* artifactLineage(sessionId)
      const root = lineage?.at(-1)
      if (root === undefined) return yield* notFound()
      const manifests = yield* artifacts.list(root).pipe(Effect.mapError(artifactHttpError))
      const turns = yield* runs
        .turnsOfRuns(manifests.flatMap((manifest) => manifest.producer_run_id ?? []))
        .pipe(
          Effect.tapError((error) => Effect.logError("Output turns failed", { sessionId, error })),
          Effect.orElseSucceed(() => new Map<string, string>())
        )
      return manifests.map((manifest) => visualizationToWire(manifest, turns))
    })

    const getVisualization = Effect.fn("SessionRoutes.visualization")(function* (
      sessionId: string,
      artifactRef: string
    ) {
      const lineage = yield* artifactLineage(sessionId)
      if (lineage === null) return yield* notFound()
      const { manifest } = yield* readInLineage(lineage, artifactRef)
      return visualizationToWire(manifest, NO_TURNS)
    })

    const getVisualizationContent = Effect.fn("SessionRoutes.visualizationContent")(function* (
      sessionId: string,
      artifactRef: string
    ) {
      const lineage = yield* artifactLineage(sessionId)
      if (lineage === null) return yield* notFound()
      const { manifest, bytes } = yield* readInLineage(lineage, artifactRef)
      return HttpServerResponse.uint8Array(bytes, {
        headers: { "content-type": manifest.media_type }
      })
    })

    const setSessionModel = Effect.fn("SessionRoutes.model")(function* (
      sessionId: string,
      payload: typeof UpdateSessionModelRequestSchema.Type
    ) {
      const selection = yield* models.setSessionModel(sessionId, modelIdOf(payload.chat_model))
      const header = yield* sessions.loadHistoryHeader(sessionId)
      if (header === null) return yield* notFound()
      const budget = yield* models.contextBudget({
        modelId: selection.modelId,
        inputTokens: header.lastInputTokens ?? 0,
        messageCount: header.activeMessageCount
      })
      return {
        session_id: sessionId,
        chat_model: sessionChatModel(selection.overrideModelId),
        service_tier: sessionServiceTier(selection.overrideServiceTier),
        context_budget: budget
      }
    })

    const setSessionServiceTier = Effect.fn("SessionRoutes.serviceTier")(function* (
      sessionId: string,
      payload: typeof UpdateSessionServiceTierRequestSchema.Type
    ) {
      const selection = yield* models.setSessionServiceTier(
        sessionId,
        serviceTierIdOf(payload.service_tier)
      )
      return {
        session_id: sessionId,
        service_tier: sessionServiceTier(selection.overrideServiceTier)
      }
    })

    const exportSession = Effect.fn("SessionRoutes.export")(function* (
      sessionId: string,
      format: (typeof SessionExportQuerySchema.Type)["format"]
    ) {
      const snapshot = yield* sessions.load(sessionId)
      if (snapshot === null) return yield* notFound()
      const records = yield* readSessionExportTranscript(transcript, sessionId)
      const exportedAt = DateTime.formatIso(yield* DateTime.now)
      return renderSessionExport(makeSessionExportModel(snapshot, records, exportedAt), format)
    })

    const permanentDelete = Effect.fn("SessionRoutes.permanentDelete")(function* (
      sessionId: string,
      stop: (typeof SessionEndQuerySchema.Type)["stop"]
    ) {
      yield* endChat(sessionId, "delete", stop)
      yield* fileCleanup.drainAfterDelete()
      return { status: "deleted" as const, session_id: sessionId }
    })

    return {
      store,
      sessions,
      transcript,
      readState,
      memory,
      creation,
      startOnboarding,
      kickoff,
      triage,
      settleTriage,
      endChat,
      branchSession,
      setSessionModel,
      setSessionServiceTier,
      exportSession,
      permanentDelete,
      listVisualizations,
      getVisualization,
      getVisualizationContent
    }
  }),
  (r) => [
    r.post(
      "/browser/scope",
      { success: BrowserScopeSnapshotSchema, payload: BrowserScopeInputSchema },
      ({ payload }, { sessions }) => sessions.browserScope(payload).pipe(Effect.flatMap(orNotFound))
    ),
    r.get(
      "/sessions/:sessionId/configuration-history",
      {
        success: RecordedHistoryPageSchema,
        params: sessionIdParam,
        query: RecordedHistoryHttpQuerySchema
      },
      ({ params, query }, { store }) => store.history({ id: params.sessionId, ...query })
    ),
    r.post(
      "/session/clear",
      { success: ClearSessionResponseSchema, payload: ClearSessionRequestSchema },
      ({ payload }, { store }) =>
        store.clear(targetSessionId(payload.target)).pipe(
          Effect.map((sessionId) => ({
            status: "cleared" as const,
            cleared:
              sessionId === undefined
                ? { kind: CLEARED.none }
                : { kind: CLEARED.session, session_id: sessionId }
          }))
        )
    ),
    r.post(
      "/session/reset-context",
      { success: ResetSessionContextResponseSchema, payload: ResetSessionContextRequestSchema },
      ({ payload }, { store }) =>
        store.resetContext(targetSessionId(payload.target)).pipe(
          Effect.map((result) => ({
            status: "reset" as const,
            reset:
              result === undefined
                ? { kind: CONTEXT_RESET.none }
                : {
                    kind: CONTEXT_RESET.session,
                    session_id: result.sessionId,
                    messages_cleared: result.messagesCleared
                  }
          }))
        )
    ),
    r.post(
      "/session/revert",
      { success: RevertSessionResponseSchema, payload: RevertSessionRequestSchema },
      ({ payload }, { store }) =>
        store
          .revert({
            sessionId: targetSessionId(payload.target),
            ...(payload.to.kind === REVERT_TO.turns
              ? { turns: payload.to.turns }
              : { messageId: payload.to.message_id })
          })
          .pipe(
            Effect.flatMap((reverted) =>
              reverted === undefined
                ? Effect.fail(badRequest())
                : Effect.succeed({
                    user_message: reverted.userMessage,
                    reverted_count: reverted.revertedCount
                  })
            )
          )
    ),
    r.get(
      "/sessions",
      { success: SessionListResponseSchema, query: SessionListQuerySchema },
      ({ query }, { store }) => {
        const { sort, limit } = query
        return store.list({ ...listOptions(query), limit: limit + 1 }).pipe(
          Effect.map((rows) => {
            const listed = rows.slice(0, limit)
            const last = listed.at(-1)
            return {
              sessions: listed.map(listedSessionToWire),
              next:
                rows.length > limit && last !== undefined
                  ? { kind: SESSION_LIST_NEXT.more, cursor: sessionCursor(last, sort) }
                  : { kind: SESSION_LIST_NEXT.end }
            }
          })
        )
      }
    ),
    r.post(
      "/sessions",
      { success: CreateSessionResponseSchema, payload: CreateSessionRequestSchema },
      ({ payload }, { creation, kickoff }) =>
        LocalCaller.pipe(
          Effect.flatMap((caller) =>
            creation({
              name: nameText(payload.name) ?? undefined,
              spaceId: spaceIdOf(payload.space) ?? undefined,
              chatModel: modelIdOf(payload.chat_model) ?? undefined,
              origin: payload.origin === SESSION_ORIGIN.ordinary ? undefined : payload.origin,
              ...(caller === LOCAL_CALLER.cli ? { commandLine: true as const } : {})
            })
          ),
          Effect.tap((created) =>
            payload.origin === SESSION_ORIGIN.onboarding ? kickoff(created.sessionId) : Effect.void
          ),
          Effect.map(createdSessionToWire)
        )
    ),
    r.get("/sessions/archived", { success: ArchivedSessionsResponseSchema }, (_req, { store }) =>
      store
        .listArchived()
        .pipe(Effect.map((sessions) => ({ sessions: sessions.map(archivedSessionToWire) })))
    ),
    r.get(
      "/sessions/search",
      { success: ChatSearchResponseSchema, query: ChatSearchQuerySchema },
      ({ query }, { transcript }) => {
        const scope = query.scope === "archived" ? "archived" : "active"
        return transcript
          .searchChats({
            query: query.q,
            limit: scope === "archived" ? 100 : CHAT_SEARCH_LIMIT,
            scope
          })
          .pipe(
            Effect.map((page) => ({
              chats: page.chats.map((chat) => {
                const base = {
                  session_id: chat.sessionId,
                  session_name: sessionName(chat.sessionName),
                  name_ranges: chat.nameRanges,
                  last_activity: chat.lastActivity
                }
                const line = (hit: ChatSearchHit) => ({
                  message_id: hit.messageId,
                  snippet: hit.snippet,
                  ranges: hit.ranges,
                  created_at: hit.createdAt
                })
                return chat.match === CHAT_SEARCH_MATCH.message
                  ? { ...base, match: "message" as const, hit: line(chat.hit) }
                  : {
                      ...base,
                      match: "name" as const,
                      preview:
                        chat.preview === undefined
                          ? { kind: SEARCH_PREVIEW.none }
                          : { kind: SEARCH_PREVIEW.message, hit: line(chat.preview) }
                    }
              }),
              has_more: page.hasMore
            })),
            Effect.mapError((error) =>
              error instanceof TranscriptSearchError && error.reason === STORE_REASON.invalid
                ? badRequest()
                : internalError(error)
            )
          )
      }
    ),
    r.post(
      "/sessions/:sessionId/branch",
      {
        success: BranchSessionResponseSchema,
        params: sessionIdParam,
        payload: BranchSessionRequestSchema
      },
      ({ params, payload }, { branchSession }) => branchSession(params.sessionId, payload)
    ),
    r.patch(
      "/sessions/:sessionId",
      {
        success: RenameSessionResponseSchema,
        params: sessionIdParam,
        payload: RenameSessionRequestSchema
      },
      ({ params, payload }, { store }) =>
        store.rename(params.sessionId, payload.name).pipe(
          Effect.flatMap(orNotFound),
          Effect.map((name) => ({ session_id: params.sessionId, name }))
        )
    ),
    r.put(
      "/sessions/:sessionId/model",
      {
        success: UpdateSessionModelResponseSchema,
        params: sessionIdParam,
        payload: UpdateSessionModelRequestSchema
      },
      ({ params, payload }, { setSessionModel }) => setSessionModel(params.sessionId, payload)
    ),
    r.put(
      "/sessions/:sessionId/service-tier",
      {
        success: UpdateSessionServiceTierResponseSchema,
        params: sessionIdParam,
        payload: UpdateSessionServiceTierRequestSchema
      },
      ({ params, payload }, { setSessionServiceTier }) =>
        setSessionServiceTier(params.sessionId, payload)
    ),
    r.post(
      "/sessions/:sessionId/space",
      {
        success: MoveSessionToSpaceResponseSchema,
        params: sessionIdParam,
        payload: MoveSessionToSpaceRequestSchema
      },
      ({ params, payload }, { store }) =>
        store
          .moveToSpace(params.sessionId, spaceIdOf(payload.space) ?? undefined)
          .pipe(
            Effect.flatMap((spaceId) =>
              spaceId === undefined
                ? Effect.fail(notFound())
                : Effect.succeed({ session_id: params.sessionId, space: sessionSpace(spaceId) })
            )
          )
    ),
    r.get(
      "/sessions/:sessionId/export",
      {
        success: SessionExportResponseSchema,
        params: sessionIdParam,
        query: SessionExportQuerySchema
      },
      ({ params, query }, { exportSession }) => exportSession(params.sessionId, query.format)
    ),
    r.get(
      "/sessions/:sessionId/find",
      { success: ChatFindResponseSchema, params: sessionIdParam, query: ChatFindQuerySchema },
      ({ params, query }, { transcript }) =>
        transcript.findInConversation(params.sessionId, query.q).pipe(
          Effect.map((found) => ({
            hits: found.hits.map((hit) => ({
              message_id: hit.messageId,
              seq: hit.sequence,
              count: hit.count
            })),
            truncated: found.truncated
          }))
        )
    ),
    r.post(
      "/sessions/:sessionId/triage",
      { success: SessionTriageDecisionSchema, params: sessionIdParam },
      ({ params }, { triage }) => triage(params.sessionId).pipe(Effect.flatMap(orNotFound))
    ),
    r.put(
      "/sessions/:sessionId/triage",
      {
        success: SessionTriageDecisionSchema,
        params: sessionIdParam,
        payload: SessionTriageActionRequestSchema
      },
      ({ params, payload }, { settleTriage }) =>
        settleTriage(params.sessionId, payload.action).pipe(
          Effect.tapError((error) =>
            Effect.logWarning("Triage action refused", {
              sessionId: params.sessionId,
              action: payload.action,
              error: error._tag,
              reason: "reason" in error ? error.reason : undefined,
              message: error.message
            })
          ),
          Effect.mapError(triageActionError),
          Effect.flatMap(orNotFound)
        )
    ),
    r.get(
      "/sessions/:sessionId/visualizations",
      { success: VisualizationManifestListSchema, params: sessionIdParam },
      ({ params }, { listVisualizations }) => listVisualizations(params.sessionId)
    ),
    r.get(
      "/sessions/:sessionId/visualizations/:artifactRef",
      { success: VisualizationManifestResponseSchema, params: vizParams },
      ({ params }, { getVisualization }) => getVisualization(params.sessionId, params.artifactRef)
    ),
    r.get(
      "/sessions/:sessionId/visualizations/:artifactRef/content",
      { success: RawResponse, params: vizParams },
      ({ params }, { getVisualizationContent }) =>
        getVisualizationContent(params.sessionId, params.artifactRef)
    ),
    r.delete(
      "/sessions/:sessionId",
      {
        success: SessionLifecycleResponseSchema,
        params: sessionIdParam,
        query: SessionEndQuerySchema
      },
      ({ params, query }, { endChat }) =>
        endChat(params.sessionId, "archive", query.stop).pipe(
          Effect.as({ status: "archived" as const, session_id: params.sessionId })
        )
    ),
    r.post(
      "/sessions/:sessionId/restore",
      { success: SessionLifecycleResponseSchema, params: sessionIdParam },
      ({ params }, { store }) =>
        store.restore(params.sessionId).pipe(
          Effect.filterOrFail((found) => found, notFound),
          Effect.as({ status: "restored" as const, session_id: params.sessionId })
        )
    ),
    r.post(
      "/sessions/:sessionId/onboarding",
      { success: StartOnboardingResponseSchema, params: sessionIdParam },
      ({ params }, { startOnboarding }) =>
        startOnboarding(params.sessionId).pipe(
          Effect.map((started) => ({ session_id: params.sessionId, started })),
          Effect.catchTags({
            ChatMessageConflictError: (error) =>
              Effect.fail(new StoreConflict({ detail: error.message })),
            ChatMessageError: (error) =>
              error.reason === CHAT_MESSAGE_FAILURE.not_found
                ? Effect.fail(notFound())
                : failInternal(error)
          })
        )
    ),
    r.post(
      "/sessions/:sessionId/continue",
      { success: SessionLifecycleResponseSchema, params: sessionIdParam },
      ({ params }, { store }) =>
        store.continueRun(params.sessionId).pipe(
          Effect.filterOrFail((found) => found, notFound),
          Effect.as({ status: "continued" as const, session_id: params.sessionId })
        )
    ),
    r.delete(
      "/sessions/:sessionId/permanent",
      {
        success: SessionLifecycleResponseSchema,
        params: sessionIdParam,
        query: SessionEndQuerySchema
      },
      ({ params, query }, { permanentDelete }) => permanentDelete(params.sessionId, query.stop)
    ),
    r.post(
      "/sessions/:sessionId/read",
      { success: ReadResponseSchema, params: sessionIdParam },
      ({ params }, { readState, memory }) =>
        readState.mark(params.sessionId).pipe(
          Effect.flatMap(orNotFound),
          Effect.tap(() => memory.prepare()),
          Effect.map((marked) => ({
            session_id: params.sessionId,
            has_unread: marked.hasUnread
          }))
        )
    )
  ]
)
