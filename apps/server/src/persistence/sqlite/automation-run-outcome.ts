import {
  AUTOMATION_RUN_OUTCOME,
  ranOutcome,
  runStatusOf,
  type AutomationRunOutcome
} from "@arden-hq/protocol/automations"
import { linkedChat } from "./events.js"
import { AutomationRunOutcomeSchema } from "@arden-hq/protocol/effect/automations"
import { Effect, Schema } from "effect"
import { SqlClient, type Statement } from "effect/unstable/sql"
import type { StoredAutomationRunSkip } from "../automations/store.js"
import type { JobPurpose } from "../job-classification.js"
import type { SessionLifecycleEvents } from "../sessions/events.js"
import type { Row } from "effect/unstable/sql/SqlConnection"
import type { AutomationRunStatus } from "@arden-hq/protocol/automations"
import type { JournalAppendResult } from "@arden-hq/journal/effect"
import type { SessionLifecycleEventError } from "../sessions/events.js"
import type { UnitOfWork } from "../unit-of-work.js"

export interface EndedAutomationRun {
  readonly id: number
  readonly outcome: AutomationRunOutcome
  readonly endedAt: string
  readonly result: string | null
  readonly error: string | null
  readonly chatRunId: string | null
  readonly chatSessionId: string | null
  readonly skip: StoredAutomationRunSkip | null
}

export const endAutomationRun = Effect.fn("AutomationRunOutcome.end")(function* (
  sql: SqlClient.SqlClient,
  run: EndedAutomationRun
) {
  const ended = yield* sql<{ readonly id: number }>`UPDATE automation_runs
    SET outcome = ${run.outcome}, status = ${storedStatus(run.outcome)}, ended_at = ${run.endedAt},
      result = ${run.result}, error = ${run.error},
      chat_run_id = ${run.chatRunId}, chat_session_id = ${run.chatSessionId},
      skip_json = ${run.skip === null ? null : JSON.stringify(run.skip)}
    WHERE id = ${run.id} AND status = 'running'
    RETURNING id`
  return ended.length === 1
})

export const announceEnded = (
  sessionEvents: SessionLifecycleEvents["Service"],
  input: {
    readonly automationId: string
    readonly purpose: JobPurpose
    readonly run: EndedAutomationRun
  }
): Effect.Effect<JournalAppendResult, SessionLifecycleEventError, UnitOfWork> =>
  sessionEvents.appendEventInTransaction({
    type: "automation_finished",
    task_id: input.automationId,
    outcome: input.run.outcome,
    run_chat: linkedChat(input.run.chatRunId === null ? null : input.run.chatSessionId)
  })

export const shownRunStatus = (
  outcome: string | null
): Effect.Effect<AutomationRunStatus, Schema.SchemaError, never> =>
  outcome === null
    ? Effect.succeed("running" as const)
    : Schema.decodeUnknownEffect(AutomationRunOutcomeSchema)(outcome).pipe(Effect.map(runStatusOf))

const storedStatus = (outcome: AutomationRunOutcome) => {
  if (ranOutcome(outcome)) return "completed"
  if (
    outcome === AUTOMATION_RUN_OUTCOME.cancelled ||
    outcome === AUTOMATION_RUN_OUTCOME.interrupted
  )
    return outcome
  return "failed"
}

export const outcomeSql = (
  sql: SqlClient.SqlClient,
  run: Statement.Fragment
): Statement.Statement<Row> => sql`${run}.outcome`
