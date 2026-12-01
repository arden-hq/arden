import { queryFlag } from "@arden-hq/protocol/common"
import { RecordedHistoryPageSchema } from "@arden-hq/protocol/effect/history"
import {
  ResolveTaskProposalInputSchema,
  ResolveTaskProposalResponseSchema,
  TaskProposalListQuerySchema,
  TaskProposalListSchema
} from "@arden-hq/protocol/effect/proposals"
import { SessionEndQuerySchema } from "@arden-hq/protocol/effect/sessions"
import {
  FocusChoiceSchema,
  ResolveFocusChoiceInputSchema,
  ResolveFocusChoiceResponseSchema
} from "@arden-hq/protocol/effect/sessions/focus-choices"
import {
  CreateSpaceInputSchema,
  PinnedSpacesInputSchema,
  SpaceArchiveResponseSchema,
  SpaceConversationResponseSchema,
  SpaceDetailSchema,
  SpaceListResponseSchema,
  SpacePermanentDeleteResponseSchema,
  SpaceSchema,
  SpacesOverviewSchema,
  UpdateSpaceInputSchema
} from "@arden-hq/protocol/effect/spaces"
import {
  AcknowledgeSpaceContinuityRequestSchema,
  SpaceContinuitySeenStateSchema,
  SpaceContinuityStateResponseSchema
} from "@arden-hq/protocol/effect/spaces/continuity"
import {
  TASK_PROPOSAL_DECISION,
  TASK_PROPOSAL_PLACEMENT,
  TASK_PROPOSAL_STATUS,
  type TaskProposalScope
} from "@arden-hq/protocol/proposals"
import { SOURCE_KIND } from "@arden-hq/protocol/spaces/work"
import { WIKI_PAGE_LIFECYCLE } from "@arden-hq/protocol/wiki"
import { Effect, Schema } from "effect"
import { makeSpaceInstructions } from "../../assist/space-instructions.js"
import { ChatStop, END_RESULT } from "../../chat/chat-stop.js"
import { StructuredCompletion } from "../../models/structured-completion.js"
import { CommunicationStore } from "../../persistence/continuity/store.js"
import { STORE_REASON } from "../../persistence/errors.js"
import { FocusChoiceStore } from "../../persistence/focus-choices/store.js"
import { RecordedHistoryHttpQuerySchema } from "../../persistence/history.js"
import { TaskProposalConflictError } from "../../persistence/proposals/conflict.js"
import { TaskProposalStore, TaskProposalStoreError } from "../../persistence/proposals/store.js"
import { SessionStore } from "../../persistence/sessions/store.js"
import { publicDetail, publicSpace } from "../../persistence/spaces/public.js"
import { SpaceStore, SpaceStoreError } from "../../persistence/spaces/store.js"
import { Wiki } from "../../wiki/service.js"
import { spaceOwnsPath } from "../../wiki/space-index.js"
import { createSpaceWithPage } from "../../wiki/space-page.js"
import { conflict, internalError, notFound, orNotFound, storeErrorToHttp } from "../errors.js"
import { defineRoutes } from "../route.js"

const spaceIdParam = { spaceId: Schema.NonEmptyString }
const focusChoiceParams = { spaceId: Schema.NonEmptyString, questionId: Schema.NonEmptyString }
const proposalIdParam = { proposalId: Schema.NonEmptyString }

const proposalScopeOf = (
  query:
    | { readonly place: "space"; readonly space_id: string }
    | { readonly place: "chat"; readonly session_id: string }
): TaskProposalScope =>
  query.place === TASK_PROPOSAL_PLACEMENT.space
    ? { place: "space", spaceId: query.space_id }
    : { place: "chat", sessionId: query.session_id }

export const focusChoiceRoutes = defineRoutes(
  Effect.gen(function* () {
    return { choices: yield* FocusChoiceStore }
  }),
  (r) => [
    r.get(
      "/spaces/:spaceId/focus-choices/:questionId",
      { success: FocusChoiceSchema, params: focusChoiceParams },
      ({ params }, { choices }) => choices.get(params.spaceId, params.questionId)
    ),
    r.post(
      "/spaces/:spaceId/focus-choices/:questionId/resolve",
      {
        success: ResolveFocusChoiceResponseSchema,
        params: focusChoiceParams,
        payload: ResolveFocusChoiceInputSchema
      },
      ({ params, payload }, { choices }) =>
        choices.resolve(params.spaceId, params.questionId, payload)
    )
  ]
)

export const taskProposalRoutes = defineRoutes(
  Effect.gen(function* () {
    const proposals = yield* TaskProposalStore
    const spaces = yield* SpaceStore
    const wiki = yield* Wiki
    const resolve = Effect.fn("TaskProposalRoutes.resolve")(function* (
      proposalId: string,
      payload: typeof ResolveTaskProposalInputSchema.Type
    ) {
      return yield* Effect.gen(function* () {
        const proposal = yield* proposals.get(proposalId)
        if (
          proposal?.status === TASK_PROPOSAL_STATUS.offered &&
          proposal.revision !== payload.expected_revision
        ) {
          return yield* new TaskProposalConflictError({
            kind: "proposal_changed",
            message: "This suggestion changed. Review the updated instructions before starting."
          })
        }
        const memorySources =
          proposal?.status === TASK_PROPOSAL_STATUS.offered &&
          payload.decision === TASK_PROPOSAL_DECISION.accept
            ? proposal.sources.filter((source) => source.kind === SOURCE_KIND.memory)
            : []
        const spaceId =
          memorySources.length === 0 ? undefined : yield* proposals.memoryScope(proposalId)
        if (spaceId === undefined) {
          return yield* proposals.resolve(proposalId, payload, { memory: [] })
        }
        const space = yield* spaces.get(spaceId).pipe(
          Effect.mapError(
            (cause) =>
              new TaskProposalStoreError({
                reason: "storage",
                message: "Could not validate Task proposal Memory evidence",
                cause
              })
          )
        )
        if (space === null || space.archived_at !== null) {
          return yield* new TaskProposalConflictError({
            kind: "space_unavailable",
            message: "This Space is archived or unavailable. Restore it before starting."
          })
        }
        if (space.page_path === null) {
          return yield* new TaskProposalConflictError({
            kind: "space_unavailable",
            message:
              "This Space has no current Memory boundary. Restore its Memory page before starting."
          })
        }
        const boundaryPath = space.page_path
        const snapshot = yield* wiki.snapshot().pipe(
          Effect.mapError(
            (cause) =>
              new TaskProposalStoreError({
                reason: "storage",
                message: "Could not read current Memory evidence",
                cause
              })
          )
        )
        const memory = yield* Effect.forEach(memorySources, (source) => {
          const current = snapshot.pages.find((record) => record.page.pageId === source.page_ref)
          if (
            current === undefined ||
            current.page.lifecycle !== WIKI_PAGE_LIFECYCLE.active ||
            !spaceOwnsPath(boundaryPath, current.resource.path)
          ) {
            return Effect.fail(
              new TaskProposalConflictError({
                kind: "source_unavailable",
                message:
                  "A source is no longer available on this Space. Recheck the suggestion before starting."
              })
            )
          }
          if (current.resource.versionId !== source.revision) {
            return Effect.fail(
              new TaskProposalConflictError({
                kind: "source_changed",
                message:
                  "A source changed since this was suggested. Recheck the suggestion before starting."
              })
            )
          }
          return Effect.succeed({
            page_ref: current.page.pageId,
            revision: current.resource.versionId
          })
        })
        return yield* proposals.resolve(proposalId, payload, { memory })
      }).pipe(
        Effect.catchTag("TaskProposalConflictError", (error) =>
          Effect.fail(conflict({ kind: error.kind, message: error.message }))
        )
      )
    })
    return { proposals, resolve }
  }),
  (r) => [
    r.get(
      "/proposals/:proposalId/history",
      {
        success: RecordedHistoryPageSchema,
        params: proposalIdParam,
        query: RecordedHistoryHttpQuerySchema
      },
      ({ params, query }, { proposals }) => proposals.history({ id: params.proposalId, ...query })
    ),
    r.get(
      "/proposals",
      { success: TaskProposalListSchema, query: TaskProposalListQuerySchema },
      ({ query }, { proposals }) => proposals.list(proposalScopeOf(query))
    ),
    r.post(
      "/proposals/:proposalId/resolve",
      {
        success: ResolveTaskProposalResponseSchema,
        params: proposalIdParam,
        payload: ResolveTaskProposalInputSchema
      },
      ({ params, payload }, { resolve }) => resolve(params.proposalId, payload)
    )
  ]
)

export const spaceRoutes = defineRoutes(
  Effect.gen(function* () {
    const sessions = yield* SessionStore
    const store = yield* SpaceStore
    const chatStop = yield* ChatStop
    const wiki = yield* Wiki
    const completion = yield* StructuredCompletion
    const communication = yield* CommunicationStore
    const draftInstructions = makeSpaceInstructions({ completion, store, wiki })
    const archiveSpace = Effect.fn("SpaceRoutes.archive")(function* (
      spaceId: string,
      stop: (typeof SessionEndQuerySchema.Type)["stop"]
    ) {
      const ended = yield* chatStop.endSpace({ spaceId, stop: queryFlag(stop) }).pipe(
        Effect.mapError((error) => {
          if (!(error instanceof SpaceStoreError)) return internalError(error)
          if (error.reason === STORE_REASON.conflict)
            return conflict({ detail: error.message, chats: [] })
          return storeErrorToHttp(error)
        })
      )
      switch (ended.kind) {
        case END_RESULT.ended:
          return { status: "archived" as const, space_id: spaceId }
        case END_RESULT.not_found:
          return yield* notFound()
        case END_RESULT.running:
          return yield* conflict({
            detail: "The Space's chats still have work running",
            chats: ended.chats
          })
      }
    })
    return { sessions, store, wiki, communication, draftInstructions, archiveSpace }
  }),
  (r) => [
    r.get(
      "/spaces/:spaceId/history",
      {
        success: RecordedHistoryPageSchema,
        params: spaceIdParam,
        query: RecordedHistoryHttpQuerySchema
      },
      ({ params, query }, { store }) => store.history({ id: params.spaceId, ...query })
    ),
    r.get("/spaces", { success: SpaceListResponseSchema }, (_req, { store }) =>
      store.list().pipe(Effect.map((spaces) => ({ spaces: spaces.map(publicSpace) })))
    ),
    r.post(
      "/spaces",
      { success: SpaceSchema, payload: CreateSpaceInputSchema },
      ({ payload }, { store, wiki }) =>
        createSpaceWithPage({ spaces: store, wiki }, payload).pipe(Effect.map(publicSpace))
    ),
    r.patch(
      "/spaces/:spaceId",
      { success: SpaceSchema, params: spaceIdParam, payload: UpdateSpaceInputSchema },
      ({ params, payload }, { store }) =>
        store
          .update(params.spaceId, payload)
          .pipe(Effect.flatMap(orNotFound), Effect.map(publicSpace))
    ),
    r.post(
      "/spaces/:spaceId/page",
      { success: SpaceSchema, params: spaceIdParam },
      ({ params }, { wiki }) =>
        wiki.ensureSpacePage({ spaceId: params.spaceId }).pipe(
          Effect.flatMap(orNotFound),
          Effect.map(({ space }) => publicSpace(space))
        )
    ),
    r.post(
      "/spaces/:spaceId/restore",
      { success: SpaceSchema, params: spaceIdParam },
      ({ params }, { wiki }) =>
        wiki.restoreSpace(params.spaceId).pipe(
          Effect.flatMap(orNotFound),
          Effect.map(({ space }) => publicSpace(space))
        )
    ),
    r.post(
      "/spaces/:spaceId/instructions/generate",
      { success: SpaceSchema, params: spaceIdParam },
      ({ params }, { draftInstructions }) =>
        draftInstructions(params.spaceId).pipe(Effect.flatMap(orNotFound), Effect.map(publicSpace))
    ),
    r.get("/spaces/overview", { success: SpacesOverviewSchema }, (_req, { store }) =>
      store.overview()
    ),
    r.put(
      "/spaces/pinned",
      { success: SpacesOverviewSchema, payload: PinnedSpacesInputSchema },
      ({ payload }, { store }) =>
        store.setPinned(payload.space_ids).pipe(Effect.andThen(store.overview()))
    ),
    r.get("/spaces/archived", { success: SpaceListResponseSchema }, (_req, { store }) =>
      store.listArchived().pipe(Effect.map((spaces) => ({ spaces: spaces.map(publicSpace) })))
    ),
    r.post(
      "/spaces/:spaceId/conversation",
      { success: SpaceConversationResponseSchema, params: spaceIdParam },
      ({ params }, { sessions }) =>
        sessions
          .ensureSpaceConversation(params.spaceId)
          .pipe(Effect.map((sessionId) => ({ session_id: sessionId })))
    ),
    r.get(
      "/spaces/by-ref/:spaceRef",
      { success: SpaceSchema, params: { spaceRef: Schema.NonEmptyString } },
      ({ params }, { store }) =>
        store.getByRef(params.spaceRef).pipe(Effect.flatMap(orNotFound), Effect.map(publicSpace))
    ),
    r.get(
      "/spaces/:spaceId",
      { success: SpaceDetailSchema, params: spaceIdParam },
      ({ params }, { store }) =>
        store.detail(params.spaceId).pipe(Effect.flatMap(orNotFound), Effect.map(publicDetail))
    ),
    r.delete(
      "/spaces/:spaceId",
      { success: SpaceArchiveResponseSchema, params: spaceIdParam, query: SessionEndQuerySchema },
      ({ params, query }, { archiveSpace }) => archiveSpace(params.spaceId, query.stop)
    ),
    r.delete(
      "/spaces/:spaceId/permanent",
      { success: SpacePermanentDeleteResponseSchema, params: spaceIdParam },
      ({ params }, { store }) =>
        store
          .permanentDelete(params.spaceId)
          .pipe(
            Effect.flatMap((deleted) =>
              deleted
                ? Effect.succeed({ status: "deleted" as const, space_id: params.spaceId })
                : Effect.fail(notFound())
            )
          )
    ),
    r.get(
      "/spaces/:spaceId/continuity/state",
      { success: SpaceContinuityStateResponseSchema, params: spaceIdParam },
      ({ params }, { communication }) => communication.state(params.spaceId)
    ),
    r.post(
      "/spaces/:spaceId/continuity/acknowledge",
      {
        success: SpaceContinuitySeenStateSchema,
        params: spaceIdParam,
        payload: AcknowledgeSpaceContinuityRequestSchema
      },
      ({ params, payload }, { communication }) => communication.acknowledge(params.spaceId, payload)
    )
  ]
)
