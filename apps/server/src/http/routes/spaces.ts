import { queryFlag } from "@arden-hq/protocol/common"
import { RecordedHistoryPageSchema } from "@arden-hq/protocol/effect/history"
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
import { Effect, Schema } from "effect"
import { makeSpaceInstructions } from "../../assist/space-instructions.js"
import { ChatStop, END_RESULT } from "../../chat/chat-stop.js"
import { StructuredCompletion } from "../../models/structured-completion.js"
import { CommunicationStore } from "../../persistence/continuity/store.js"
import { STORE_REASON } from "../../persistence/errors.js"
import { FocusChoiceStore } from "../../persistence/focus-choices/store.js"
import { RecordedHistoryHttpQuerySchema } from "../../persistence/history.js"
import { SessionStore } from "../../persistence/sessions/store.js"
import { publicDetail, publicSpace } from "../../persistence/spaces/public.js"
import { SpaceStore, SpaceStoreError } from "../../persistence/spaces/store.js"
import { Wiki } from "../../wiki/service.js"
import { createSpaceWithPage } from "../../wiki/space-page.js"
import { conflict, internalError, notFound, orNotFound, storeErrorToHttp } from "../errors.js"
import { defineRoutes } from "../route.js"

const spaceIdParam = { spaceId: Schema.NonEmptyString }
const focusChoiceParams = { spaceId: Schema.NonEmptyString, questionId: Schema.NonEmptyString }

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
        store
          .detailSummary(params.spaceId)
          .pipe(Effect.flatMap(orNotFound), Effect.map(publicDetail))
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
