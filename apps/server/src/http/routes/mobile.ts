import { HISTORY_PAGE_LIMIT, HISTORY_WINDOW, RUNTIME_RUN } from "@arden-hq/protocol/chat"
import {
  MobileConversationSchema,
  MobileHomeSchema,
  MobileSpacesSchema
} from "@arden-hq/protocol/effect/mobile"
import { MOBILE_FILING, type MobileAsk } from "@arden-hq/protocol/mobile"
import {
  SESSION_ORIGIN,
  SESSION_PRESENTATION,
  type SessionListItem
} from "@arden-hq/protocol/sessions"
import { SPACE_KIND, type SpaceSummary } from "@arden-hq/protocol/spaces"
import { chatName } from "@arden-hq/protocol/views"
import { Array as Arr, Effect, Schema } from "effect"
import { ChatHistory } from "../../chat/history.js"
import { ChatHistoryInvalidCursor, ChatSessionNotFound } from "../../chat/history-errors.js"
import { filingOf, mobileAsks, type AskPlace } from "../../mobile/asks.js"
import { conversationLookupKeys, conversationPage } from "../../mobile/conversation.js"
import { type PhoneHome } from "../../mobile/places.js"
import { isSpaceHome, looseChats, mobileSpace } from "../../mobile/spaces.js"
import { AnswerBlockStore } from "../../persistence/answer-blocks/store.js"
import {
  HealthStore,
  MobileHealthSyncRequestSchema,
  MobileHealthSyncResponseSchema
} from "../../persistence/health/store.js"
import { InboxStore } from "../../persistence/inbox/store.js"
import type { JsonObject } from "../../persistence/json.js"
import { RunQueries } from "../../persistence/runs/queries.js"
import { SessionLifecycleEvents } from "../../persistence/sessions/events.js"
import {
  SESSION_IDS_PER_LIST,
  SessionStore,
  type SessionListQuery
} from "../../persistence/sessions/store.js"
import { SpaceStore } from "../../persistence/spaces/store.js"
import { WorkStore } from "../../persistence/work/store.js"
import { type TaskRecord } from "../../persistence/work/task-record.js"
import { nameText, runIsActive, spaceIdOf } from "../../sessions/session-states.js"
import { ServerToolRegistry } from "../../tools/registry.js"
import {
  badRequest,
  forbidden,
  HttpReplyError,
  internalError,
  notFound,
  storeErrorToHttp
} from "../errors.js"
import { LOCAL_CALLER, LocalCaller } from "../middleware/local-only.js"
import { defineRoutes } from "../route.js"
import { listedSessionToWire } from "../wire/sessions.js"

const SPACE_CHAT_LIMIT = 50
const LOOSE_CHAT_LIMIT = 100
const LIVE_SESSION_LIMIT = 500

export const mobileRoutes = defineRoutes(
  Effect.gen(function* () {
    const sessions = yield* SessionStore
    const spaces = yield* SpaceStore
    const answerBlocks = yield* AnswerBlockStore
    const health = yield* HealthStore
    const inbox = yield* InboxStore
    const runs = yield* RunQueries
    const work = yield* WorkStore
    const history = yield* ChatHistory
    const bus = yield* SessionLifecycleEvents
    const tools = yield* ServerToolRegistry

    const list = (query: SessionListQuery) =>
      sessions.list(query).pipe(Effect.map((rows) => rows.map(listedSessionToWire)))

    const chatsById = (ids: ReadonlyArray<string>) =>
      Effect.forEach(Arr.chunksOf(ids, SESSION_IDS_PER_LIST), (group) =>
        list({ sessionIds: group, scope: "all", limit: group.length })
      ).pipe(Effect.map((groups) => groups.flat()))

    const busHead = Effect.scoped(bus.open()).pipe(Effect.map((opened) => opened.initialSequence))

    const spacePlaces = Effect.fn("MobileRoutes.spacePlaces")(function* (
      linkKeys: ReadonlyArray<string>
    ) {
      const found = yield* Effect.forEach(linkKeys, (linkKey) =>
        spaces.getByRef(linkKey).pipe(
          Effect.flatMap((space) => (space === null ? spaces.get(linkKey) : Effect.succeed(space))),
          Effect.map((space): [string, PhoneHome][] =>
            space === null ? [] : [[linkKey, { kind: "space", id: space.space_id }]]
          ),
          Effect.catch(() => Effect.succeed([]))
        )
      )
      return new Map(found.flat())
    })

    const taskPlaces = Effect.fn("MobileRoutes.taskPlaces")(function* (
      linkKeys: ReadonlyArray<string>
    ) {
      const tasks = yield* Effect.forEach(linkKeys, (linkKey) =>
        work
          .get(
            linkKey.startsWith("work:")
              ? { kind: "item", itemId: linkKey }
              : { kind: "ref", taskRef: linkKey }
          )
          .pipe(
            Effect.map((task): [string, TaskRecord][] => [[linkKey, task]]),
            Effect.catch(() => Effect.succeed([]))
          )
      )
      const pairs = tasks.flat()
      const spaceIds = pairs.some(([, task]) => task.space_id !== null)
        ? new Set((yield* spaces.list()).map((space) => space.space_id))
        : new Set<string>()
      const sessionIds = [
        ...new Set(
          pairs.flatMap(([, task]) =>
            task.space_id === null && task.home_session_id !== null ? [task.home_session_id] : []
          )
        )
      ]
      const alive = new Set((yield* chatsById(sessionIds)).map((row) => row.session_id))
      return new Map(
        pairs.flatMap(([itemId, task]): [string, PhoneHome][] => {
          if (task.space_id !== null)
            return spaceIds.has(task.space_id)
              ? [[itemId, { kind: "space", id: task.space_id }]]
              : []
          return task.home_session_id !== null && alive.has(task.home_session_id)
            ? [[itemId, { kind: "session", id: task.home_session_id }]]
            : []
        })
      )
    })

    const loadAsks = Effect.fn("MobileRoutes.loadAsks")(function* () {
      const { questions, approvals } = yield* inbox.openAsks()
      const sessionIds = [
        ...new Set([...questions, ...approvals].map((ask) => ask.destination_session_id))
      ]
      const asking = yield* chatsById(sessionIds)
      const places = new Map(
        asking.map((session): [string, AskPlace] => [
          session.session_id,
          {
            name: nameText(session.name) ?? undefined,
            spaceId: spaceIdOf(session.space) ?? undefined,
            home: isSpaceHome(session),
            onboarding: session.origin === SESSION_ORIGIN.onboarding
          }
        ])
      )
      const spaceNames = new Map(
        (yield* spaces.list()).map((space) => [space.space_id, space.name])
      )
      const catalog = yield* tools.catalog()
      const displays = new Map(catalog.tools.map((tool) => [tool.name, tool.display]))
      return mobileAsks({
        questions,
        approvals,
        places,
        spaceNames,
        displayOf: (name) => displays.get(name) ?? catalog.unlisted[name]
      })
    })

    const homeView = Effect.fn("MobileRoutes.home")(function* () {
      return { asks: yield* loadAsks(), cursor: yield* busHead }
    })

    const spacesView = Effect.fn("MobileRoutes.spaces")(function* () {
      const cursor = yield* busHead
      const asks = yield* loadAsks()
      const overview = yield* spaces.overview()
      const live = yield* list({ live: true, scope: "all", limit: LIVE_SESSION_LIMIT })
      const rows = yield* Effect.forEach(
        overview.spaces,
        Effect.fn("MobileRoutes.spaceRow")(function* (space: SpaceSummary) {
          const chats = yield* list({
            spaceId: space.key,
            scope: "primary",
            limit: SPACE_CHAT_LIMIT
          })
          return mobileSpace({
            space,
            chats,
            live: live.filter((session) => spaceIdOf(session.space) === space.key),
            asks: asks.filter(
              (ask: MobileAsk) =>
                ask.space.kind === MOBILE_FILING.space && ask.space.space_id === space.key
            )
          })
        })
      )
      const main = overview.spaces.find((space) => space.kind === SPACE_KIND.main)
      return {
        spaces: rows,
        loose:
          main === undefined
            ? []
            : looseChats(
                yield* list({ spaceId: main.key, scope: "primary", limit: LOOSE_CHAT_LIMIT })
              ),
        cursor
      }
    })

    const conversationView = Effect.fn("MobileRoutes.conversation")(function* (
      sessionId: string,
      before: string | undefined
    ) {
      const page = yield* history.get({
        sessionId,
        limit: HISTORY_PAGE_LIMIT,
        window:
          before === undefined
            ? { kind: HISTORY_WINDOW.latest }
            : { kind: HISTORY_WINDOW.before, cursor: before }
      })
      const [session] = yield* list({
        sessionIds: [sessionId],
        scope: "all",
        includeArchived: true,
        limit: 1
      })
      if (session === undefined) return yield* notFound()
      const active = page.runtime.active_run
      const progress =
        active.kind === RUNTIME_RUN.idle
          ? undefined
          : ((yield* runs.progress(active.run.run_id)) ?? undefined)
      const keys = conversationLookupKeys(page)
      const resolved = yield* Effect.forEach(keys.refs, (sessionRef) =>
        list({ sessionRef, scope: "all", limit: 1 }).pipe(
          Effect.map((rows) => rows.map((row): [string, string] => [sessionRef, row.session_id]))
        )
      )
      const sessionIds = new Map(resolved.flat())
      const taskHomes = yield* taskPlaces(keys.taskIds)
      const spaceHomes = yield* spacePlaces(keys.spaceKeys)
      const named = [...new Set([...keys.sessionIds, ...sessionIds.values()])]
      const names = new Map(
        (yield* chatsById(named)).map((row): [string, string] => [
          row.session_id,
          chatName(nameText(row.name))
        ])
      )
      const savedBlocks = new Map<string, Map<number, JsonObject>>()
      for (const saved of yield* answerBlocks.list(sessionId)) {
        const blocks = savedBlocks.get(saved.messageId) ?? new Map<number, JsonObject>()
        blocks.set(saved.blockIndex, saved.state)
        savedBlocks.set(saved.messageId, blocks)
      }
      const spaceId = spaceIdOf(session.space)
      const spaceChats =
        spaceId === null ? [] : yield* list({ spaceId, scope: "primary", limit: SPACE_CHAT_LIMIT })
      return {
        session_id: sessionId,
        title: chatName(nameText(session.name)),
        space: filingOf(spaceId),
        ...conversationPage({
          history: page,
          progress,
          lookups: {
            sessionIds,
            taskPlaces: taskHomes,
            spacePlaces: spaceHomes,
            names,
            savedBlocks
          }
        }),
        chats: spaceChats
          .filter(
            (chat: SessionListItem) =>
              chat.session_id !== sessionId &&
              chat.presentation.kind === SESSION_PRESENTATION.conversation &&
              !isSpaceHome(chat)
          )
          .map((chat) => ({
            session_id: chat.session_id,
            title: chatName(nameText(chat.name)),
            updated_at: chat.last_activity,
            working: runIsActive(chat.run)
          }))
      }
    })

    const syncHealth = Effect.fn("MobileRoutes.syncHealth")(function* (
      payload: typeof MobileHealthSyncRequestSchema.Type
    ) {
      const caller = yield* LocalCaller
      if (caller !== LOCAL_CALLER.phone && caller !== LOCAL_CALLER.desktop)
        return yield* forbidden()
      const receipt = yield* health
        .upsertSync({
          deviceId: payload.device_id,
          enabled: payload.enabled,
          days: payload.days,
          syncedAt: payload.synced_at
        })
        .pipe(Effect.mapError(storeErrorToHttp))
      return {
        synced_days: receipt.syncedDays,
        last_synced_at: receipt.lastSyncedAt
      }
    })

    return { homeView, spacesView, conversationView, syncHealth }
  }),
  (r) => [
    r.get("/mobile/home", { success: MobileHomeSchema }, (_req, { homeView }) => homeView()),
    r.get("/mobile/spaces", { success: MobileSpacesSchema }, (_req, { spacesView }) =>
      spacesView()
    ),
    r.get(
      "/mobile/sessions/:sessionId/conversation",
      {
        success: MobileConversationSchema,
        params: { sessionId: Schema.NonEmptyString },
        query: Schema.Struct({ before: Schema.optionalKey(Schema.NonEmptyString) })
      },
      ({ params, query }, { conversationView }) =>
        conversationView(params.sessionId, query.before).pipe(
          Effect.mapError((error) => {
            if (error instanceof ChatSessionNotFound) return notFound()
            if (error instanceof ChatHistoryInvalidCursor) return badRequest()
            if (error instanceof HttpReplyError) return error
            return error instanceof Error ? internalError(error) : error
          })
        )
    ),
    r.post(
      "/mobile/health/sync",
      {
        success: MobileHealthSyncResponseSchema,
        payload: MobileHealthSyncRequestSchema
      },
      ({ payload }, { syncHealth }) => syncHealth(payload)
    )
  ]
)
