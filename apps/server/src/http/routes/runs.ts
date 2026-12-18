import {
  RunEventPageQuerySchema,
  RunListQuerySchema,
  runListOptions,
  SessionUsageQuerySchema,
  UsageQuerySchema,
  PlanLimitsReportSchema,
  RunDetailSchema,
  RunEventPageSchema,
  RunListSchema,
  RunProgressSchema,
  SessionUsageReportSchema,
  UsageReportSchema
} from "@arden-hq/protocol/effect/runs"
import {
  LOCAL_INSTRUCTION_STATUS,
  RUN_CLIENT,
  RUN_EVENTS_SEEN,
  RUN_FAILURE,
  RUN_LIST_FILTER,
  RUN_MODEL,
  RUN_PAGE,
  RUN_PAGE_NEXT,
  RUN_PURPOSE,
  RUN_REASONING,
  RUN_RESULT,
  RUN_STOP_REASON,
  RUN_TRACE,
  isActiveRunStatus,
  type RunDetail,
  type RunLocalInstructionSource,
  type RunMemoryContext,
  type RunProgress,
  type RunResultState,
  type RunTerminalResult,
  type SessionUsageReport
} from "@arden-hq/protocol/runs"
import { RunsStatusSchema } from "@arden-hq/protocol/effect/chat"
import { DateTime, Effect, Schema } from "effect"
import { currentPlanReading, planLimitsReport, stopPercent } from "../../models/plan-limits.js"
import { ModelProviderService } from "../../models/provider.js"
import { ChatEventStore } from "../../persistence/events/store.js"
import { ModelStore } from "../../persistence/models/store.js"
import type { ChatRunRecord } from "../../persistence/runs/model.js"
import { RunQueries } from "../../persistence/runs/queries.js"
import {
  StoredRunTerminalResultSchema,
  wireRunTerminalResult
} from "../../persistence/runs/stored-result.js"
import { LimitSettingsStore } from "../../persistence/settings/store.js"
import { UsageStore } from "../../persistence/usage/store.js"
import { currentMillis } from "../../runtime/clock.js"
import { TerminalNoticeStore } from "../../persistence/terminals/store.js"
import { TerminalSessions } from "../../terminals/service.js"
import { TERMINAL_PHASE } from "../../terminals/store.js"
import { failInternal, forbidden, type HttpReplyError, notFound } from "../errors.js"
import { LOCAL_CALLER, LocalCaller } from "../middleware/local-only.js"
import { defineRoutes } from "../route.js"
import { wirePlanLimits } from "../runs/plan-limits-wire.js"
import { wireSessionRun, wireUsageReport } from "../runs/usage-wire.js"

const storedPlace = { root: Schema.String, path: Schema.String, scope: Schema.String }
const StoredLocalInstructionsSchema = Schema.Array(
  Schema.Union([
    Schema.Struct({
      ...storedPlace,
      status: Schema.Literals([
        LOCAL_INSTRUCTION_STATUS.loaded,
        LOCAL_INSTRUCTION_STATUS.truncated
      ]),
      digest: Schema.String
    }),
    Schema.Struct({
      ...storedPlace,
      status: Schema.Literals([LOCAL_INSTRUCTION_STATUS.empty, LOCAL_INSTRUCTION_STATUS.unreadable])
    })
  ])
)

const decodeStored = <S extends Schema.Top & { readonly DecodingServices: never }>(
  schema: S,
  value: unknown
): Effect.Effect<S["Type"], HttpReplyError> =>
  Schema.decodeUnknownEffect(schema)(value).pipe(Effect.catch(failInternal))

const resultState = (
  result: RunTerminalResult | undefined,
  lateAt: string | undefined
): RunResultState => {
  if (result === undefined) return { kind: RUN_RESULT.none }
  return lateAt === undefined
    ? { kind: RUN_RESULT.on_time, result }
    : { kind: RUN_RESULT.late, result, at: lateAt }
}

const runDetail = Effect.fn("RunHandlers.runDetail")(function* (
  run: ChatRunRecord,
  memoryContext: ReadonlyArray<RunMemoryContext>
): Effect.fn.Return<RunDetail, HttpReplyError> {
  const storedResult = run.metadata.terminal_result
  const result =
    storedResult === undefined || storedResult === null
      ? undefined
      : wireRunTerminalResult(yield* decodeStored(StoredRunTerminalResultSchema, storedResult))
  const storedLate = run.metadata.late_result_at
  const lateAt =
    storedLate === undefined || storedLate === null
      ? undefined
      : yield* decodeStored(Schema.String, storedLate)
  const localInstructions =
    run.metadata.local_instructions === undefined
      ? []
      : (yield* decodeStored(StoredLocalInstructionsSchema, run.metadata.local_instructions)).map(
          (source): RunLocalInstructionSource => source
        )
  const fields = {
    version: 1 as const,
    run_id: run.runId,
    session_id: run.sessionId,
    turn_id: run.turnId,
    started_at: DateTime.formatIso(run.startedAt),
    updated_at: DateTime.formatIso(run.updatedAt),
    events:
      run.lastSequence === null
        ? { kind: RUN_EVENTS_SEEN.none }
        : { kind: RUN_EVENTS_SEEN.through, sequence: run.lastSequence },
    model:
      run.modelId === null
        ? { kind: RUN_MODEL.unrecorded }
        : { kind: RUN_MODEL.model, model_id: run.modelId },
    reasoning:
      run.reasoningEffort === null
        ? { kind: RUN_REASONING.default }
        : { kind: RUN_REASONING.effort, effort: run.reasoningEffort },
    client:
      run.clientId === null
        ? { kind: RUN_CLIENT.none }
        : { kind: RUN_CLIENT.client, client_id: run.clientId },
    local_instructions: localInstructions,
    memory_context: memoryContext
  } as const
  if (isActiveRunStatus(run.status)) return { ...fields, status: run.status }
  if (run.endedAt === null) return yield* failInternal(new Error("Ended Run without end"))
  return {
    ...fields,
    status: run.status,
    ended_at: DateTime.formatIso(run.endedAt),
    stop_reason:
      run.stopReason === null
        ? { kind: RUN_STOP_REASON.unstated }
        : { kind: RUN_STOP_REASON.stated, reason: run.stopReason },
    result: resultState(result, lateAt),
    failure:
      run.errorCode === null || run.errorMessage === null
        ? { kind: RUN_FAILURE.none }
        : { kind: RUN_FAILURE.failed, code: run.errorCode, message: run.errorMessage }
  }
})

const RUN_LIST_CURSOR_SEPARATOR = "|"

const runPurpose = (purpose: string | null | undefined): RunProgress["purpose"] =>
  purpose === null || purpose === undefined
    ? { kind: RUN_PURPOSE.none }
    : { kind: RUN_PURPOSE.stated, text: purpose }

const elapsedSeconds = (now: DateTime.Utc, then: DateTime.Utc): number =>
  Math.max(0, Math.floor((DateTime.toEpochMillis(now) - DateTime.toEpochMillis(then)) / 1_000))

const idSchema = Schema.NonEmptyString.check(Schema.isMaxLength(1_024))
const runIdParam = { runId: idSchema }
const sessionIdParam = { sessionId: idSchema }

export const runRoutes = defineRoutes(
  Effect.gen(function* () {
    const queries = yield* RunQueries
    const events = yield* ChatEventStore
    const usage = yield* UsageStore
    const models = yield* ModelProviderService
    const modelSettings = yield* ModelStore
    const limitSettings = yield* LimitSettingsStore
    const terminals = yield* TerminalSessions
    const terminalNotices = yield* TerminalNoticeStore

    const hasPendingTerminalWork = (): Effect.Effect<boolean> =>
      terminals
        .all()
        .some(
          (terminal) =>
            terminal.phase === TERMINAL_PHASE.detached &&
            (terminal.exit === undefined || terminals.peekExitNotice(terminal.id) !== undefined)
        )
        ? Effect.succeed(true)
        : terminalNotices.hasPending().pipe(Effect.orElseSucceed(() => true))

    const contextWindows = (modelIds: ReadonlyArray<string | null>) =>
      Effect.forEach([...new Set(modelIds.filter((id) => id !== null))], (modelId) =>
        modelSettings.contextBudget({ modelId, inputTokens: 0, messageCount: 0 }).pipe(
          Effect.map((budget) => [modelId, budget.hard_limit] as const),
          Effect.orElseSucceed(() => [modelId, null] as const)
        )
      ).pipe(Effect.map((pairs) => new Map<string, number | null>(pairs)))

    const listRuns = Effect.fn("RunRoutes.list")(function* (query: typeof RunListQuerySchema.Type) {
      if ((yield* LocalCaller) === LOCAL_CALLER.cli) return yield* forbidden()
      const options = runListOptions(query)
      const cut =
        options.page.kind === RUN_PAGE.after
          ? options.page.cursor.indexOf(RUN_LIST_CURSOR_SEPARATOR)
          : -1
      const snapshot = yield* queries.list({
        ...(options.page.kind === RUN_PAGE.first || cut < 0
          ? {}
          : {
              after: {
                startedAt: options.page.cursor.slice(0, cut),
                runId: options.page.cursor.slice(cut + 1)
              }
            }),
        ...(options.filter.kind === RUN_LIST_FILTER.all
          ? {}
          : { sessionId: options.filter.session_id }),
        activeOnly: options.active,
        limit: options.limit
      })
      const last = snapshot.runs.at(-1)
      return {
        runs: snapshot.runs.map((run) => ({
          run_id: run.runId,
          session_id: run.sessionId,
          status: run.status,
          active: run.active,
          started_at: run.startedAt
        })),
        next:
          snapshot.more && last !== undefined
            ? {
                kind: RUN_PAGE_NEXT.more,
                cursor: `${last.startedAt}${RUN_LIST_CURSOR_SEPARATOR}${last.runId}`
              }
            : { kind: RUN_PAGE_NEXT.end },
        idle:
          snapshot.pendingDeliveries === 0 &&
          snapshot.runningScripts === 0 &&
          !snapshot.anyActive &&
          !(yield* hasPendingTerminalWork())
      }
    })

    const status = Effect.fn("RunRoutes.status")(function* () {
      const snapshot = yield* queries.listActive()
      const observedAt = yield* DateTime.now
      return {
        observed_at: DateTime.formatIso(observedAt),
        total_retained: snapshot.totalRetained,
        active_runs: snapshot.runs.map((run) => ({
          run_id: run.runId,
          turn_id: run.turnId,
          session_id: run.sessionId,
          status: run.status,
          created_at: DateTime.formatIso(run.startedAt),
          updated_at: DateTime.formatIso(run.updatedAt),
          age_seconds: elapsedSeconds(observedAt, run.startedAt),
          idle_seconds: elapsedSeconds(observedAt, run.updatedAt),
          message_count: run.messageCount,
          pending_injections: run.pendingInjections,
          approvals_pending: run.approvalsPending
        }))
      }
    })

    const detail = Effect.fn("RunRoutes.detail")(function* (runId: string) {
      const run = yield* queries.get(runId)
      if (run === null) return yield* notFound()
      const memory = yield* queries.memoryContext(run.runId)
      return yield* runDetail(run, memory)
    })

    const progress = Effect.fn("RunRoutes.progress")(function* (runId: string) {
      const found = yield* queries.progress(runId)
      if (found === null) return yield* notFound()
      return {
        ...found,
        purpose: runPurpose(events.currentActivity(found.session_id, found.run_id)?.purpose)
      }
    })

    const runEvents = Effect.fn("RunRoutes.events")(function* (
      runId: string,
      query: typeof RunEventPageQuerySchema.Type
    ) {
      const page = yield* queries.events({
        runId,
        afterSequence: query.after_sequence,
        limit: query.limit
      })
      if (page === null) return yield* notFound()
      return {
        run_id: page.runId,
        session_id: page.sessionId,
        trace:
          page.traceRemovedAt === null
            ? { kind: RUN_TRACE.kept }
            : { kind: RUN_TRACE.removed, at: page.traceRemovedAt },
        events: page.events.map((record) => ({
          sequence: record.sequence,
          created_at: record.createdAt,
          event: record.event
        })),
        next_after_sequence: page.nextAfterSequence,
        has_more: page.hasMore
      }
    })

    const planLimits = Effect.fn("RunRoutes.planLimits")(function* () {
      const settings = yield* limitSettings.settings()
      const source = models.current()?.planLimits
      const now = currentMillis()
      const reading =
        source === undefined
          ? undefined
          : yield* Effect.promise(() => currentPlanReading(source, now))
      return wirePlanLimits(
        planLimitsReport(
          reading,
          source?.history() ?? [],
          stopPercent(settings.ardenLimit) ?? 100,
          now
        )
      )
    })

    const sessionUsage = Effect.fn("RunRoutes.sessionUsage")(function* (
      sessionId: string,
      limit: number
    ) {
      const stored = yield* usage.sessionUsage({ sessionId, limit })
      const windows = yield* contextWindows(stored.runs.map((run) => run.model_id))
      return {
        session_id: stored.session_id,
        runs: stored.runs.map((run) =>
          wireSessionRun(run, run.model_id === null ? null : (windows.get(run.model_id) ?? null))
        )
      } satisfies SessionUsageReport
    })

    return { usage, listRuns, status, detail, progress, runEvents, planLimits, sessionUsage }
  }),
  (r) => [
    r.get("/chat/runs/status", { success: RunsStatusSchema }, (_req, { status }) => status()),
    r.get(
      "/chat/runs",
      { success: RunListSchema, query: RunListQuerySchema },
      ({ query }, { listRuns }) => listRuns(query)
    ),
    r.get(
      "/chat/runs/:runId",
      { success: RunDetailSchema, params: runIdParam },
      ({ params }, { detail }) => detail(params.runId)
    ),
    r.get(
      "/chat/runs/:runId/progress",
      { success: RunProgressSchema, params: runIdParam },
      ({ params }, { progress }) => progress(params.runId)
    ),
    r.get(
      "/chat/runs/:runId/events",
      { success: RunEventPageSchema, params: runIdParam, query: RunEventPageQuerySchema },
      ({ params, query }, { runEvents }) => runEvents(params.runId, query)
    ),
    r.get("/usage/limits", { success: PlanLimitsReportSchema }, (_req, { planLimits }) =>
      planLimits()
    ),
    r.get(
      "/usage",
      { success: UsageReportSchema, query: UsageQuerySchema },
      ({ query }, { usage }) => usage.report({ days: query.days }).pipe(Effect.map(wireUsageReport))
    ),
    r.get(
      "/usage/sessions/:sessionId",
      { success: SessionUsageReportSchema, params: sessionIdParam, query: SessionUsageQuerySchema },
      ({ params, query }, { sessionUsage }) => sessionUsage(params.sessionId, query.limit)
    )
  ]
)
