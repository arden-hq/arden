import {
  AutomationRunsQuerySchema,
  InternalCreateAutomationRequestSchema,
  ResetAutomationSettingInputSchema,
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
import { RecordedHistoryHttpQuerySchema } from "../../persistence/history.js"
import {
  SESSION_LIFECYCLE_STREAM_ID,
  SessionLifecycleEvents
} from "../../persistence/sessions/events.js"
import { forApp, lifecycleSse } from "../automations/lifecycle-sse.js"
import { badRequest, notFound, orNotFound } from "../errors.js"
import { LOCAL_CALLER, LocalCaller } from "../middleware/local-only.js"
import { defineRoutes, sseResponse } from "../route.js"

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
    const google = yield* GoogleConnections
    const mcp = yield* McpConnections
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
      return sseResponse(
        withKeepalives(
          opened.stream.pipe(Stream.filter(forApp), Stream.map(lifecycleSse)),
          SESSION_LIFECYCLE_STREAM_ID,
          opened.initialSequence
        )
      )
    })
    return { openEvents, google, mcp, store, runtime, describe }
  }),
  (r) => [
    r.get(
      "/automations/:taskId/configuration-history",
      { params: taskIdParam, query: RecordedHistoryHttpQuerySchema },
      ({ params, query }, { store }) => store.history({ id: params.taskId, ...query })
    ),
    r.get("/automations", (_req, { store }) =>
      store.list().pipe(Effect.map((automations) => ({ automations })))
    ),
    r.post(
      "/automations",
      { payload: InternalCreateAutomationRequestSchema },
      ({ payload }, { store }) =>
        promptWriter.pipe(Effect.flatMap((writer) => store.create(payload, writer)))
    ),
    r.get("/automations/event-catalog", (_req, { google, mcp }) =>
      availableAutomationEvents(google, mcp).pipe(Effect.map((events) => ({ events })))
    ),
    r.get(
      "/automations/events",
      { query: automationEventQuery },
      ({ query, request }, { openEvents }) =>
        openEvents(query.after_seq, request.headers["last-event-id"])
    ),
    r.get("/automations/:taskId", { params: taskIdParam }, ({ params }, { store }) =>
      store.get(AutomationId.make(params.taskId)).pipe(Effect.flatMap(orNotFound))
    ),
    r.post(
      "/automations/:taskId/description/generate",
      { params: taskIdParam },
      ({ params }, { describe }) =>
        describe(AutomationId.make(params.taskId)).pipe(Effect.flatMap(orNotFound))
    ),
    r.get(
      "/automations/:taskId/runs",
      { params: taskIdParam, query: AutomationRunsQuerySchema },
      ({ params, query }, { store }) =>
        store.runs(AutomationId.make(params.taskId), query.limit).pipe(
          Effect.flatMap(orNotFound),
          Effect.map((runs) => ({ runs }))
        )
    ),
    r.post("/automations/:taskId/toggle", { params: taskIdParam }, ({ params }, { store }) =>
      store.toggle(AutomationId.make(params.taskId)).pipe(
        Effect.flatMap(orNotFound),
        Effect.map((enabled) => ({ enabled }))
      )
    ),
    r.post("/automations/:taskId/run", { params: taskIdParam }, ({ params }, { runtime }) =>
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
      { params: taskIdParam, payload: ResetAutomationSettingInputSchema },
      ({ params, payload }, { store }) =>
        store
          .resetSystemSetting(AutomationId.make(params.taskId), payload.setting)
          .pipe(Effect.flatMap(orNotFound))
    ),
    r.patch(
      "/automations/:taskId",
      { params: taskIdParam, payload: UpdateAutomationInputSchema },
      ({ params, payload }, { store }) =>
        promptWriter.pipe(
          Effect.flatMap((writer) =>
            store.update(AutomationId.make(params.taskId), payload, writer)
          ),
          Effect.flatMap(orNotFound)
        )
    ),
    r.delete("/automations/:taskId", { params: taskIdParam }, ({ params }, { store }) =>
      store
        .delete(AutomationId.make(params.taskId))
        .pipe(Effect.flatMap(orNotFound), Effect.as({ status: "deleted" as const }))
    )
  ]
)
