import { RecordedHistoryPageSchema } from "@arden-hq/protocol/effect/history"
import {
  AutomationEventCatalogSchema,
  AutomationListSchema,
  AutomationRunListSchema,
  AutomationRunsQuerySchema,
  AutomationSchema,
  DeleteAutomationResponseSchema,
  InternalCreateAutomationRequestSchema,
  ResetAutomationSettingInputSchema,
  RunAutomationResponseSchema,
  ToggleAutomationResponseSchema,
  UpdateAutomationInputSchema
} from "@arden-hq/protocol/effect/automations"
import { Effect, Schema, Stream } from "effect"
import { makeAutomationDescription } from "../../assist/automation-description.js"
import { availableAutomationEvents } from "../../automations/event-producers.js"
import { AutomationRuntime } from "../../automations/runtime.js"
import { withKeepalives } from "../../chat/events.js"
import { GoogleConnections } from "../../google/service.js"
import { McpConnections } from "../../mcp/service.js"
import { StructuredCompletion } from "../../models/structured-completion.js"
import { AutomationCatalog, type PromptWriter } from "../../persistence/automations/catalog.js"
import { AutomationId } from "../../persistence/automations/model.js"
import { SignalSwitchStore } from "../../persistence/connections/switches.js"
import { RecordedHistoryHttpQuerySchema } from "../../persistence/history.js"
import { ChatEventStore } from "../../persistence/events/store.js"
import {
  SESSION_LIFECYCLE_STREAM_ID,
  SessionLifecycleEvents
} from "../../persistence/sessions/events.js"
import { SignalsService } from "../../signals/control.js"
import { forApp, lifecycleSse, sessionRunActivitySse } from "../automations/lifecycle-sse.js"
import { badRequest, notFound, orNotFound } from "../errors.js"
import { LOCAL_CALLER, LocalCaller } from "../middleware/local-only.js"
import { defineRoutes, RawResponse, sseResponse } from "../route.js"

const promptWriter = Effect.gen(function* () {
  const writer: PromptWriter = (yield* LocalCaller) === LOCAL_CALLER.desktop ? "owner" : "agent"
  return writer
})

const LastEventIdSchema = Schema.NumberFromString.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0)
)

const decodeLastEventId = (value: string | undefined) =>
  value === undefined
    ? Effect.succeed(undefined)
    : Schema.decodeUnknownEffect(LastEventIdSchema)(value).pipe(Effect.mapError(badRequest))

const taskIdParam = { taskId: Schema.NonEmptyString }
const automationEventQuery = Schema.Struct({
  after_seq: Schema.optionalKey(
    Schema.NumberFromString.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0))
  )
})

export const automationRoutes = defineRoutes(
  Effect.gen(function* () {
    const events = yield* SessionLifecycleEvents
    const chatEvents = yield* ChatEventStore
    const google = yield* GoogleConnections
    const mcp = yield* McpConnections
    const signals = yield* SignalsService
    const switches = yield* SignalSwitchStore
    const completion = yield* StructuredCompletion
    const store = yield* AutomationCatalog
    const runtime = yield* AutomationRuntime
    const describe = makeAutomationDescription({ completion, store })
    const openEvents = Effect.fn("AutomationRoutes.events")(function* (
      afterSeq: number | undefined,
      lastEventId: string | undefined
    ) {
      const headerSequence = yield* decodeLastEventId(lastEventId)
      let afterSequence = headerSequence
      if (afterSeq !== undefined) {
        afterSequence = headerSequence === undefined ? afterSeq : Math.max(afterSeq, headerSequence)
      }
      const opened = yield* events.open(afterSequence)
      const activityUpdates = yield* chatEvents.openActivityUpdates()
      const stream = Stream.merge(
        opened.stream.pipe(Stream.filter(forApp), Stream.map(lifecycleSse)),
        activityUpdates.pipe(Stream.map(sessionRunActivitySse)),
        { haltStrategy: "left" }
      )
      return sseResponse(
        withKeepalives(stream, SESSION_LIFECYCLE_STREAM_ID, opened.initialSequence)
      )
    })
    return { openEvents, google, mcp, signals, switches, store, runtime, describe }
  }),
  (r) => [
    r.get(
      "/automations/:taskId/configuration-history",
      {
        success: RecordedHistoryPageSchema,
        params: taskIdParam,
        query: RecordedHistoryHttpQuerySchema
      },
      ({ params, query }, { store }) => store.history({ id: params.taskId, ...query })
    ),
    r.get("/automations", { success: AutomationListSchema }, (_req, { store, runtime }) =>
      runtime.awaitReady.pipe(
        Effect.andThen(store.list()),
        Effect.map((automations) => ({ automations }))
      )
    ),
    r.post(
      "/automations",
      { success: AutomationSchema, payload: InternalCreateAutomationRequestSchema },
      ({ payload }, { store }) =>
        promptWriter.pipe(Effect.flatMap((writer) => store.create(payload, writer)))
    ),
    r.get(
      "/automations/event-catalog",
      { success: AutomationEventCatalogSchema },
      (_req, { google, mcp, signals, switches }) =>
        availableAutomationEvents(google, mcp, { signals, switches }).pipe(
          Effect.map((events) => ({ events }))
        )
    ),
    r.get(
      "/automations/events",
      { success: RawResponse, query: automationEventQuery },
      ({ query, request }, { openEvents }) =>
        openEvents(query.after_seq, request.headers["last-event-id"])
    ),
    r.get(
      "/automations/:taskId",
      { success: AutomationSchema, params: taskIdParam },
      ({ params }, { store }) =>
        store.get(AutomationId.make(params.taskId)).pipe(Effect.flatMap(orNotFound))
    ),
    r.post(
      "/automations/:taskId/description/generate",
      { success: AutomationSchema, params: taskIdParam },
      ({ params }, { describe }) =>
        describe(AutomationId.make(params.taskId)).pipe(Effect.flatMap(orNotFound))
    ),
    r.get(
      "/automations/:taskId/runs",
      { success: AutomationRunListSchema, params: taskIdParam, query: AutomationRunsQuerySchema },
      ({ params, query }, { store }) =>
        store.runs(AutomationId.make(params.taskId), query.limit).pipe(
          Effect.flatMap(orNotFound),
          Effect.map((runs) => ({ runs }))
        )
    ),
    r.post(
      "/automations/:taskId/toggle",
      { success: ToggleAutomationResponseSchema, params: taskIdParam },
      ({ params }, { store }) =>
        store.toggle(AutomationId.make(params.taskId)).pipe(
          Effect.flatMap(orNotFound),
          Effect.map((enabled) => ({ enabled }))
        )
    ),
    r.post(
      "/automations/:taskId/run",
      { success: RunAutomationResponseSchema, params: taskIdParam },
      ({ params }, { runtime }) =>
        runtime
          .runNow(AutomationId.make(params.taskId))
          .pipe(
            Effect.flatMap((started) =>
              started ? Effect.succeed({ status: "started" as const }) : Effect.fail(notFound())
            )
          )
    ),
    r.post(
      "/automations/:taskId/runs/:runId/run-with-event",
      {
        success: RunAutomationResponseSchema,
        params: {
          taskId: Schema.NonEmptyString,
          runId: Schema.NumberFromString.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(1))
        }
      },
      ({ params }, { runtime }) =>
        runtime
          .runWithEvent(AutomationId.make(params.taskId), params.runId)
          .pipe(
            Effect.flatMap((started) =>
              started ? Effect.succeed({ status: "started" as const }) : Effect.fail(notFound())
            )
          )
    ),
    r.post(
      "/automations/:taskId/reset",
      {
        success: AutomationSchema,
        params: taskIdParam,
        payload: ResetAutomationSettingInputSchema
      },
      ({ params, payload }, { store }) =>
        store
          .resetSystemSetting(AutomationId.make(params.taskId), payload.setting)
          .pipe(Effect.flatMap(orNotFound))
    ),
    r.patch(
      "/automations/:taskId",
      { success: AutomationSchema, params: taskIdParam, payload: UpdateAutomationInputSchema },
      ({ params, payload }, { store }) =>
        promptWriter.pipe(
          Effect.flatMap((writer) =>
            store.update(AutomationId.make(params.taskId), payload, writer)
          ),
          Effect.flatMap(orNotFound)
        )
    ),
    r.delete(
      "/automations/:taskId",
      { success: DeleteAutomationResponseSchema, params: taskIdParam },
      ({ params }, { store }) =>
        store
          .delete(AutomationId.make(params.taskId))
          .pipe(Effect.flatMap(orNotFound), Effect.as({ status: "deleted" as const }))
    )
  ]
)
