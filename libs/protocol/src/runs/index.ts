import { Schema } from "effect"
import { decoderFor, routeFor, strictEncoderFor } from "../common/boundary.js"
import { appendSearch, encodeSegment, routeSegment } from "../common/routes.js"
import { WorkerAttemptPageSchema } from "./attempts.js"
import {
  RUN_LIST_FILTER,
  RUN_PAGE,
  RUN_QUESTION_FILTER,
  RunEventPageOptionsSchema,
  RunListOptionsSchema,
  RunQuestionListOptionsSchema,
  SessionUsageOptionsSchema,
  UsageReportOptionsSchema,
  WorkerAttemptPageOptionsSchema,
  type RunEventPageOptions,
  type RunListFilter,
  type RunPage,
  type RunQuestionFilter,
  type SessionUsageOptions,
  type UsageReportOptions,
  type WorkerAttemptPageOptions
} from "./list-options.js"
import { OwnerPresenceInputSchema, OwnerPresenceResponseSchema } from "./presence.js"
import { RunProgressSchema } from "./progress.js"
import {
  ResolveRunQuestionInputSchema,
  RunQuestionListSchema,
  RunQuestionSchema
} from "./questions.js"
import {
  PlanLimitsReportSchema,
  RunDetailSchema,
  RunEventPageSchema,
  RunListSchema
} from "./schema.js"
import { SessionUsageReportSchema, UsageReportSchema } from "./usage-report.js"

export * from "./approval-schema.js"
export type { OwnerPresenceInput } from "./presence.js"
export * from "./run-states.js"
export * from "./memory.js"
export * from "./usage-report.js"
export * from "./context.js"
export * from "./attempts.js"
export * from "./list-options.js"
export * from "./progress.js"
export * from "./schema.js"
export * from "./status.js"
export * from "./end.js"
export * from "./usage.js"
export * from "./questions.js"

type SearchEntries = ReadonlyArray<readonly [string, string | number]>

const pageParams = <C extends string | number>(page: RunPage<C>): SearchEntries =>
  page.kind === RUN_PAGE.first
    ? [["page", page.kind]]
    : [
        ["page", page.kind],
        ["cursor", page.cursor]
      ]

const questionFilterParams = (filter: RunQuestionFilter): SearchEntries => {
  switch (filter.kind) {
    case RUN_QUESTION_FILTER.all:
      return [["filter", filter.kind]]
    case RUN_QUESTION_FILTER.space:
      return [
        ["filter", filter.kind],
        ["space_id", filter.space_id]
      ]
    case RUN_QUESTION_FILTER.session:
      return [
        ["filter", filter.kind],
        ["session_id", filter.session_id]
      ]
    case RUN_QUESTION_FILTER.task:
      return [
        ["filter", filter.kind],
        ["item_id", filter.item_id]
      ]
  }
}

const runListFilterParams = (filter: RunListFilter): SearchEntries =>
  filter.kind === RUN_LIST_FILTER.all
    ? [["filter", filter.kind]]
    : [
        ["filter", filter.kind],
        ["session_id", filter.session_id]
      ]

export const runDecoders = {
  ownerPresence: decoderFor(OwnerPresenceResponseSchema, "Invalid owner presence response"),
  attempts: decoderFor(WorkerAttemptPageSchema, "Invalid worker attempts"),
  question: decoderFor(RunQuestionSchema, "Invalid Run question"),
  questions: decoderFor(RunQuestionListSchema, "Invalid Run questions"),
  progress: decoderFor(RunProgressSchema, "Invalid Run progress"),
  detail: decoderFor(RunDetailSchema, "Invalid Run detail"),
  eventPage: decoderFor(RunEventPageSchema, "Invalid Run event page"),
  list: decoderFor(RunListSchema, "Invalid Run list"),
  usageReport: decoderFor(UsageReportSchema, "Invalid usage report"),
  sessionUsage: decoderFor(SessionUsageReportSchema, "Invalid chat usage"),
  planLimits: decoderFor(PlanLimitsReportSchema, "Invalid plan limits")
} as const

const taskAttemptsRoute = routeFor(
  Schema.Struct({ itemId: routeSegment(), options: WorkerAttemptPageOptionsSchema }),
  ({ itemId, options }) =>
    appendSearch(`/spaces/work/${encodeSegment(itemId)}/attempts`, [
      ["limit", options.limit],
      ...pageParams(options.page)
    ]),
  "Invalid Task attempts route"
)
const detailRoute = routeFor(
  routeSegment(),
  (runId) => `/chat/runs/${encodeSegment(runId)}`,
  "Invalid Run route"
)
const eventsRoute = routeFor(
  Schema.Struct({ runId: routeSegment(), options: RunEventPageOptionsSchema }),
  ({ runId, options }) =>
    appendSearch(`/chat/runs/${encodeSegment(runId)}/events`, [
      ["after_sequence", options.afterSequence],
      ["limit", options.limit]
    ]),
  "Invalid Run events route"
)
const usageRoute = routeFor(
  Schema.Struct({ options: UsageReportOptionsSchema }),
  ({ options }) => appendSearch("/usage", [["days", options.days]]),
  "Invalid usage route"
)
const sessionUsageRoute = routeFor(
  Schema.Struct({ sessionId: routeSegment(), options: SessionUsageOptionsSchema }),
  ({ sessionId, options }) =>
    appendSearch(`/usage/sessions/${encodeSegment(sessionId)}`, [["limit", options.limit]]),
  "Invalid chat usage route"
)

export const runRoutes = {
  ownerPresence: "/owner/presence",
  taskAttempts: (itemId: string, options: WorkerAttemptPageOptions): string =>
    taskAttemptsRoute({ itemId, options }),
  questions: routeFor(
    RunQuestionListOptionsSchema,
    (options) =>
      appendSearch("/chat/questions", [
        ...questionFilterParams(options.filter),
        ["state", options.state],
        ...pageParams(options.page)
      ]),
    "Invalid question route"
  ),
  answerQuestion: routeFor(
    routeSegment(),
    (id) => `/chat/questions/${encodeSegment(id)}/answer`,
    "Invalid answer route"
  ),
  progress: (runId: string): string => `${detailRoute(runId)}/progress`,
  detail: detailRoute,
  events: (runId: string, options: RunEventPageOptions): string => eventsRoute({ runId, options }),
  list: routeFor(
    RunListOptionsSchema,
    (options) =>
      appendSearch("/chat/runs", [
        ...runListFilterParams(options.filter),
        ["active", options.active],
        ["limit", options.limit],
        ...pageParams(options.page)
      ]),
    "Invalid Run list route"
  ),
  planLimits: "/usage/limits",
  usage: (options: UsageReportOptions): string => usageRoute({ options }),
  sessionUsage: (sessionId: string, options: SessionUsageOptions): string =>
    sessionUsageRoute({ sessionId, options })
} as const

export const runEncoders = {
  answerQuestion: strictEncoderFor(ResolveRunQuestionInputSchema, "Invalid question answer"),
  ownerPresence: strictEncoderFor(OwnerPresenceInputSchema, "Invalid owner presence")
} as const
