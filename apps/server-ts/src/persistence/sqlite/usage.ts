import type { SqlClient } from "effect/unstable/sql"
import { AUTOMATION_DESTINATION } from "@arden-hq/protocol/common"
import { DateTime, Effect, Option } from "effect"
import { RUN_ORIGIN } from "@arden-hq/protocol/runs"
import { utcDay as utcDayOf } from "@arden-hq/std/time"

import type { PersistenceDeps } from "./deps.js"
import type { StoredRunUsage as RunUsage } from "../runs/stored-result.js"
import type {
  StoredSessionRun as SessionRunUsage,
  StoredUsageAutomationOutcome as UsageAutomationOutcome,
  StoredUsageAutomationRow as UsageAutomationRow,
  StoredUsageDailyCell as UsageDailyCell,
  StoredUsageReport as UsageReport
} from "../usage/report.js"
import { DAILY_COST_SUM } from "./run-authority.js"
import { countsAsRun } from "./automation-rows.js"
import { outcomeSql } from "./automation-run-outcome.js"
import { runAncestors } from "./tree-walk.js"
import {
  type StoredSessionUsage,
  USAGE_OWNER,
  UsageStore,
  UsageStoreError
} from "../usage/store.js"

interface Origin {
  readonly kind: string | null
  readonly occurrence: string | null
  readonly entity: string | null
}

interface RunRow extends Origin {
  readonly run_id: string
  readonly parent_run_id: string | null
  readonly started_at: string
  readonly accounted: number
  readonly total: number
  readonly output: number
  readonly cache_read: number
  readonly cache_write: number
  readonly automation_id: string | null
  readonly automation_name: string | null
  readonly available_job: string | null
  readonly available_task: string | null
  readonly task_name: string | null
  readonly task_space_id: string | null
  readonly available_space: string | null
}

interface UsageSource {
  readonly task_id: string | null
  readonly item_id: string | null
  readonly space_id: string | null
  readonly available_task: string | null
  readonly available_job: string | null
  readonly name: string
  readonly available_space: string | null
  readonly purpose: UsageAutomationRow["purpose"]
  readonly handler: string | null
  readonly outcome: UsageAutomationOutcome["outcome"]
}

interface AttemptRow extends Origin, UsageSource {
  readonly id: number
  readonly chat_run_id: string | null
  readonly started_at: string
}

const originKey = (origin: Origin): string | null =>
  origin.occurrence === null || origin.entity === null
    ? null
    : JSON.stringify([origin.kind, origin.entity, origin.occurrence])

export const backgroundUsage = Effect.fn("Usage.background")(function* (
  sql: SqlClient.SqlClient,
  since: string,
  until: string
) {
  const relevant = sql`WITH RECURSIVE ${runAncestors(sql, {
    name: "relevant",
    from: sql`SELECT run_id FROM chat_runs WHERE started_at >= ${since} AND started_at < ${until}`
  })}`
  const runs = yield* sql<RunRow>`${relevant}
    SELECT r.run_id, s.parent_run_id, r.started_at,
      json_extract(r.metadata_json, '$.run_context.origin.kind') AS kind,
      json_extract(r.metadata_json, '$.run_context.origin.occurrence_id') AS occurrence,
      coalesce(json_extract(r.metadata_json, '$.run_context.origin.automation_id'),
        json_extract(r.metadata_json, '$.run_context.origin.item_id')) AS entity,
      json_extract(r.metadata_json, '$.accounted_usage') IS NOT NULL AS accounted,
      coalesce(json_extract(r.metadata_json, '$.accounted_usage.total'), 0) AS total,
      coalesce(json_extract(r.metadata_json, '$.accounted_usage.completion'), 0) AS output,
      coalesce(json_extract(r.metadata_json, '$.accounted_usage.cache_read'), 0) AS cache_read,
      coalesce(json_extract(r.metadata_json, '$.accounted_usage.cache_write'), 0) AS cache_write,
      json_extract(r.metadata_json, '$.automation.task_id') AS automation_id,
      json_extract(r.metadata_json, '$.automation.name') AS automation_name,
      CASE WHEN job.purpose IN ('user_automation', 'system') THEN job.task_id END AS available_job,
      CASE WHEN (task.space_id IS NULL OR space.space_id IS NOT NULL)
        THEN task.item_id END AS available_task,
      task.text AS task_name, task.space_id AS task_space_id, space.space_id AS available_space
    FROM relevant JOIN chat_runs r ON r.run_id = relevant.run_id
    JOIN sessions s ON s.session_id = r.session_id
    LEFT JOIN scheduled_tasks job ON job.task_id = coalesce(json_extract(r.metadata_json, '$.automation.task_id'),
      json_extract(r.metadata_json, '$.run_context.origin.automation_id'))
    LEFT JOIN space_tasks task ON json_extract(r.metadata_json, '$.run_context.origin.kind') = 'task'
      AND task.item_id = json_extract(r.metadata_json, '$.run_context.origin.item_id')
    LEFT JOIN spaces space ON space.space_id = task.space_id AND space.archived_at IS NULL`
  const attempts = yield* sql<AttemptRow>`${relevant}
    SELECT a.id, a.task_id, a.item_id,
      coalesce(task.space_id, job.owner_space_id) AS space_id,
      CASE WHEN (task.space_id IS NULL OR space.space_id IS NOT NULL)
        THEN task.item_id END AS available_task,
      CASE WHEN job.purpose IN ('user_automation', 'system') THEN job.task_id END AS available_job,
      space.space_id AS available_space,
      a.chat_run_id, a.started_at, coalesce(job.handler, a.handler) AS handler, ${outcomeSql(sql, sql`a`)} AS outcome,
      coalesce(nullif(job.name, ''), nullif(task.text, ''),
        nullif(json_extract(final.metadata_json, '$.automation.name'), ''),
        nullif(session.name, ''), 'Background work') AS name,
      coalesce(a.purpose, CASE json_extract(a.origin, '$.kind')
        WHEN 'task' THEN 'task_execution' END) AS purpose,
      json_extract(a.origin, '$.kind') AS kind,
      json_extract(a.origin, '$.occurrence_id') AS occurrence,
      coalesce(json_extract(a.origin, '$.automation_id'), json_extract(a.origin, '$.item_id')) AS entity
    FROM automation_runs a
    LEFT JOIN scheduled_tasks job ON job.task_id = a.task_id
      AND job.purpose IN ('user_automation', 'system')
    LEFT JOIN space_tasks task ON task.item_id = a.item_id
    LEFT JOIN spaces space ON space.space_id = coalesce(task.space_id, job.owner_space_id)
      AND space.archived_at IS NULL
    LEFT JOIN chat_runs final ON final.run_id = a.chat_run_id
    LEFT JOIN sessions session ON session.session_id = a.chat_session_id
    -- Three ways an attempt belongs to the window, each found through its own
    -- index and then joined by id. Written as one OR across three columns,
    -- SQLite read every attempt.
    WHERE a.id IN (
        SELECT id FROM automation_runs WHERE started_at >= ${since} AND started_at < ${until}
        UNION
        SELECT id FROM automation_runs
        WHERE chat_run_id IS NOT NULL AND chat_run_id IN (SELECT run_id FROM relevant)
        UNION
        SELECT id FROM automation_runs
        WHERE task_id IS NOT NULL AND json_extract(origin, '$.occurrence_id') IN (
          SELECT json_extract(r.metadata_json, '$.run_context.origin.occurrence_id')
          FROM relevant CROSS JOIN chat_runs r ON r.run_id = relevant.run_id
        )
      )
      AND (a.task_id IS NOT NULL OR a.item_id IS NOT NULL) AND ${countsAsRun(sql, sql`a`)}`

  const byRun = new Map(runs.map((run) => [run.run_id, run]))
  const byOrigin = new Map<string, AttemptRow>()
  const direct = new Map<string, AttemptRow>()
  for (const attempt of attempts) {
    const key = originKey(attempt)
    if (attempt.task_id !== null && key !== null) byOrigin.set(key, attempt)
    if (attempt.chat_run_id !== null) direct.set(attempt.chat_run_id, attempt)
  }
  interface Owner {
    readonly source: UsageSource
    readonly attemptId: number | null
  }
  const owners = new Map<string, Owner | null>()
  const ownerOf = (runId: string, path = new Set<string>()): Owner | null => {
    if (owners.has(runId)) return owners.get(runId) ?? null
    if (path.has(runId)) return null
    path.add(runId)
    const run = byRun.get(runId)
    const parent =
      run?.parent_run_id === null || run?.parent_run_id === undefined
        ? null
        : ownerOf(run.parent_run_id, path)
    const key = run === undefined ? null : originKey(run)
    const attempt = (key === null ? undefined : byOrigin.get(key)) ?? direct.get(runId)
    const source = unrecordedSource(run)
    const historical = source === null ? null : { source, attemptId: null }
    const recorded = attempt === undefined ? null : { source: attempt, attemptId: attempt.id }
    const owner = parent ?? recorded ?? historical
    owners.set(runId, owner)
    return owner
  }
  const inWindow = (at: string) => at >= since && at < until
  type MutableOutcome = { -readonly [K in keyof UsageAutomationOutcome]: UsageAutomationOutcome[K] }
  interface Group {
    readonly attempt: UsageSource
    readonly outcomes: Map<string, MutableOutcome>
  }
  const groups = new Map<string, Group>()
  const outcomeFor = (attempt: UsageSource): MutableOutcome => {
    const groupKey = JSON.stringify([
      attempt.task_id,
      attempt.item_id,
      attempt.space_id,
      attempt.purpose
    ])
    let group = groups.get(groupKey)
    if (group === undefined) {
      group = { attempt, outcomes: new Map() }
      groups.set(groupKey, group)
    }
    const key = attempt.outcome ?? "unrecorded"
    let outcome = group.outcomes.get(key)
    if (outcome === undefined) {
      outcome = {
        outcome: attempt.outcome,
        checks: 0,
        runs: 0,
        unaccounted_runs: 0,
        total: 0,
        output: 0,
        cache_read: 0,
        cache_write: 0
      }
      group.outcomes.set(key, outcome)
    }
    return outcome
  }
  for (const attempt of attempts) {
    if (!inWindow(attempt.started_at)) continue
    const owner = attempt.chat_run_id === null ? null : ownerOf(attempt.chat_run_id)
    if (owner !== null && owner.attemptId !== attempt.id) continue
    outcomeFor(attempt).checks++
  }
  for (const run of runs) {
    if (!inWindow(run.started_at)) continue
    const owner = ownerOf(run.run_id)
    const source = owner?.source ?? null
    if (source === null) continue
    const outcome = outcomeFor(source)
    if (!run.accounted) {
      outcome.unaccounted_runs++
      continue
    }
    outcome.runs++
    outcome.total += run.total
    outcome.output += run.output
    outcome.cache_read += run.cache_read
    outcome.cache_write += run.cache_write
  }
  return [...groups.values()]
    .map(({ attempt, outcomes }): UsageAutomationRow => {
      const values = [...outcomes.values()]
      let destination: UsageAutomationRow["destination"] = null
      if (attempt.available_task !== null)
        destination = { kind: "task", item_id: attempt.available_task }
      else if (attempt.item_id === null && attempt.available_job !== null)
        destination = {
          kind: "automation",
          target: { kind: AUTOMATION_DESTINATION.automation, task_id: attempt.available_job }
        }
      return {
        task_id: attempt.task_id,
        item_id: attempt.item_id,
        space_id: attempt.space_id,
        name: attempt.name,
        purpose: attempt.purpose,
        handler: attempt.handler,
        destination,
        checks: values.reduce((sum, outcome) => sum + outcome.checks, 0),
        runs: values.reduce((sum, outcome) => sum + outcome.runs, 0),
        unaccounted_runs: values.reduce((sum, outcome) => sum + outcome.unaccounted_runs, 0),
        total: values.reduce((sum, outcome) => sum + outcome.total, 0),
        cache_read: values.reduce((sum, outcome) => sum + outcome.cache_read, 0),
        outcomes: values.sort((a, b) => b.total - a.total || b.checks - a.checks)
      }
    })
    .sort((a, b) => b.total - a.total || b.checks - a.checks || a.name.localeCompare(b.name))
})

const unrecordedSource = (run: RunRow | undefined) => {
  if (run === undefined) return null
  if (run.kind === RUN_ORIGIN.task && run.entity !== null)
    return {
      task_id: null,
      item_id: run.entity,
      space_id: run.task_space_id,
      name: run.task_name?.trim() || "Task work",
      purpose: "task_execution" as const,
      handler: null,
      outcome: null,
      available_task: run.available_task,
      available_space: run.available_space,
      available_job: null
    }
  const automationId = run.automation_id ?? (run.kind === RUN_ORIGIN.automation ? run.entity : null)
  return automationId === null
    ? null
    : {
        task_id: automationId,
        name: run.automation_name?.trim() || "Background work",
        item_id: null,
        space_id: null,
        available_task: null,
        available_job: run.available_job,
        available_space: null,
        purpose: null,
        handler: null,
        outcome: null
      }
}

const error = (
  operation: UsageStoreError["operation"],
  reason: UsageStoreError["reason"],
  message: string,
  cause?: unknown
) =>
  new UsageStoreError({
    operation,
    reason,
    message,
    ...(cause === undefined ? {} : { cause })
  })

const storage = (operation: UsageStoreError["operation"], message: string) => (cause: unknown) =>
  cause instanceof UsageStoreError ? cause : error(operation, "storage", message, cause)

interface CountRow {
  readonly rows: number
}

interface DailyRow {
  readonly day: string
  readonly space_id: string
  readonly space_name: string | null
  readonly origin: UsageDailyCell["origin"]
  readonly session_type: NonNullable<UsageDailyCell["session_type"]> | ""
  readonly model_id: string
  readonly kind: UsageDailyCell["kind"]
  readonly total: number
  readonly output: number
  readonly cache_read: number
  readonly cache_write: number
  readonly runs: number
  readonly cost: number | null
}

interface TopSessionRow {
  readonly session_id: string
  readonly name: string | null
  readonly space_id: string | null
  readonly space_name: string | null
  readonly session_type: NonNullable<UsageDailyCell["session_type"]>
  readonly total: number
  readonly output: number
  readonly cache_read: number
  readonly cache_write: number
  readonly runs: number
  readonly cost: number | null
  readonly average_last_input: number | null
}

interface SessionRunRow {
  readonly run_id: string
  readonly turn_id: string
  readonly turn_index: number | null
  readonly status: SessionRunUsage["status"]
  readonly started_at: string
  readonly ended_at: string | null
  readonly model_id: string | null
  readonly reasoning_effort: string | null
  readonly duration_ms: number | null
  readonly tool_time_ms: number | null
  readonly steps: number | null
}

interface ModelCallRow {
  readonly run_id: string
  readonly prompt: number | null
  readonly completion: number | null
  readonly cache_read: number | null
  readonly cache_write: number | null
  readonly total: number | null
  readonly cost: number | null
  readonly admitted_at: string | null
  readonly responded_at: string | null
}

const callUsage = (row: ModelCallRow): RunUsage | null =>
  row.prompt === null ||
  row.completion === null ||
  row.cache_read === null ||
  row.cache_write === null ||
  row.total === null
    ? null
    : {
        prompt: row.prompt,
        completion: row.completion,
        cache_read: row.cache_read,
        cache_write: row.cache_write,
        total: row.total,
        ...withCost(row.cost)
      }

const withCost = (cost: number | null) => (cost === null ? {} : { cost })

const knownCostSum = (column: string): string =>
  `CASE WHEN count(*) = count(${column}) THEN coalesce(sum(${column}), 0) END`

const utcDay = (now: DateTime.Utc, back: number): string =>
  utcDayOf(DateTime.toEpochMillis(DateTime.subtract(now, { days: back })))

export const makeUsageStore = Effect.fn("SqliteUsageStore.make")(function* ({
  writer
}: Pick<PersistenceDeps, "writer">) {
  const sql = writer.sql
  const counted = yield* sql<CountRow>`
    SELECT EXISTS (SELECT 1 FROM usage_daily) AS rows
  `.pipe(Effect.mapError(storage("backfill", "Could not inspect the usage rollup")))
  if (counted[0]?.rows === 0) {
    yield* writer
      .run(
        sql`
      INSERT INTO usage_daily (
        day, space_id, origin, session_type, model_id, kind,
        total_tokens, output_tokens, cache_read_tokens, cache_write_tokens, runs, cost
      )
      SELECT
        date(r.started_at),
        coalesce(s.space_id, ''),
        CASE
          WHEN s.origin_automation_id IS NOT NULL
            OR json_extract(r.metadata_json, '$.automation') IS NOT NULL
          THEN 'automation'
          ELSE 'user'
        END,
        s.session_type,
        coalesce(r.model_id, ''),
        'chat',
        sum(json_extract(r.metadata_json, '$.accounted_usage.total')),
        sum(json_extract(r.metadata_json, '$.accounted_usage.completion')),
        sum(json_extract(r.metadata_json, '$.accounted_usage.cache_read')),
        sum(json_extract(r.metadata_json, '$.accounted_usage.cache_write')),
        count(*),
        ${sql.literal(knownCostSum("json_extract(r.metadata_json, '$.accounted_usage.cost')"))}
      FROM chat_runs r
      JOIN sessions s ON s.session_id = r.session_id
      WHERE json_extract(r.metadata_json, '$.accounted_usage') IS NOT NULL
      GROUP BY 1, 2, 3, 4, 5, 6
    `
      )
      .pipe(Effect.mapError(storage("backfill", "Could not backfill the usage rollup")))
  }

  const report = Effect.fn("SqliteUsageStore.report")(function* (options: {
    readonly days: number
    readonly throughDay?: string
  }) {
    if (!Number.isInteger(options.days) || options.days < 1 || options.days > 365) {
      return yield* error("report", "invalid", "The usage window must be 1 to 365 days")
    }
    const now = yield* DateTime.now
    const throughDay = options.throughDay ?? utcDay(now, 0)
    const end = Option.getOrUndefined(DateTime.make(`${throughDay}T00:00:00.000Z`))
    if (end === undefined || utcDayOf(DateTime.toEpochMillis(end)) !== throughDay) {
      return yield* error("report", "invalid", "throughDay must be a valid UTC calendar date")
    }
    const since = utcDay(end, options.days - 1)
    const until = utcDay(end, -1)
    const untilIso = `${until}T00:00:00.000Z`
    const sinceIso = `${since}T00:00:00.000Z`

    const daily = yield* sql<DailyRow>`
      SELECT
        u.day,
        u.space_id,
        d.name AS space_name,
        u.origin,
        u.session_type,
        u.model_id,
        u.kind,
        u.total_tokens AS total,
        u.output_tokens AS output,
        u.cache_read_tokens AS cache_read,
        u.cache_write_tokens AS cache_write,
        u.runs,
        u.cost
      FROM usage_daily u
      LEFT JOIN spaces d ON d.space_id = u.space_id
      WHERE u.day >= ${since} AND u.day < ${until}
      ORDER BY u.day ASC, u.total_tokens DESC
    `.pipe(Effect.mapError(storage("report", "Could not read the usage rollup")))

    const topSessions = yield* sql<TopSessionRow>`
      SELECT
        s.session_id,
        s.name,
        d.space_id,
        d.name AS space_name,
        s.session_type,
        sum(json_extract(r.metadata_json, '$.accounted_usage.total')) AS total,
        sum(json_extract(r.metadata_json, '$.accounted_usage.completion')) AS output,
        sum(json_extract(r.metadata_json, '$.accounted_usage.cache_read')) AS cache_read,
        sum(json_extract(r.metadata_json, '$.accounted_usage.cache_write')) AS cache_write,
        count(*) AS runs,
        ${sql.literal(knownCostSum("json_extract(r.metadata_json, '$.accounted_usage.cost')"))} AS cost,
        cast(avg(json_extract(r.metadata_json, '$.terminal_result.last_input_tokens')) AS INTEGER)
          AS average_last_input
      FROM chat_runs r
      JOIN sessions s ON s.session_id = r.session_id
      LEFT JOIN spaces d ON d.space_id = s.space_id
      WHERE r.started_at >= ${sinceIso} AND r.started_at < ${untilIso}
        AND json_extract(r.metadata_json, '$.accounted_usage') IS NOT NULL
      GROUP BY s.session_id
      ORDER BY total DESC
      LIMIT 12
    `.pipe(Effect.mapError(storage("report", "Could not read per-session usage")))

    const automations = yield* backgroundUsage(sql, sinceIso, untilIso).pipe(
      Effect.mapError(storage("report", "Could not read background-work usage"))
    )

    return {
      days: options.days,
      since,
      daily: daily.map((row) => ({
        day: row.day,
        space_id: row.space_id === "" ? null : row.space_id,
        space_name: row.space_name,
        origin: row.origin,
        session_type: row.session_type === "" ? null : row.session_type,
        model_id: row.model_id === "" ? null : row.model_id,
        kind: row.kind,
        total: row.total,
        output: row.output,
        cache_read: row.cache_read,
        cache_write: row.cache_write,
        ...withCost(row.cost),
        runs: row.runs
      })),
      top_sessions: topSessions.map((row) => ({
        session_id: row.session_id,
        name: row.name,
        space_id: row.space_id,
        space_name: row.space_name,
        session_type: row.session_type,
        total: row.total,
        output: row.output,
        cache_read: row.cache_read,
        cache_write: row.cache_write,
        ...withCost(row.cost),
        runs: row.runs,
        average_last_input: row.average_last_input
      })),
      automations
    } satisfies UsageReport
  })

  const sessionUsage = Effect.fn("SqliteUsageStore.sessionUsage")(function* (options: {
    readonly sessionId: string
    readonly limit: number
  }) {
    const runs = yield* sql<SessionRunRow>`
      SELECT
        r.run_id,
        json_extract(r.metadata_json, '$.turn_id') AS turn_id,
        t.turn_index,
        r.status,
        r.started_at,
        r.ended_at,
        r.model_id,
        r.reasoning_effort,
        json_extract(r.metadata_json, '$.terminal_result.duration_ms') AS duration_ms,
        json_extract(r.metadata_json, '$.terminal_result.tool_time_ms') AS tool_time_ms,
        json_extract(r.metadata_json, '$.terminal_result.steps') AS steps
      FROM chat_runs r
      LEFT JOIN session_turns t
        ON t.session_id = r.session_id AND t.turn_id = json_extract(r.metadata_json, '$.turn_id')
      WHERE r.session_id = ${options.sessionId}
        AND json_extract(r.metadata_json, '$.turn_id') IS NOT NULL
      ORDER BY r.started_at DESC, r.run_id DESC
      LIMIT ${options.limit}
    `.pipe(Effect.mapError(storage("session", "Could not read the chat's Runs")))
    const calls =
      runs.length === 0
        ? []
        : yield* sql<ModelCallRow>`
      SELECT
        run_id,
        json_extract(usage_json, '$.prompt') AS prompt,
        json_extract(usage_json, '$.completion') AS completion,
        json_extract(usage_json, '$.cache_read') AS cache_read,
        json_extract(usage_json, '$.cache_write') AS cache_write,
        json_extract(usage_json, '$.total') AS total,
        json_extract(usage_json, '$.cost') AS cost,
        admitted_at,
        responded_at
      FROM run_model_usage
      WHERE run_id IN ${sql.in(runs.map((run) => run.run_id))}
      ORDER BY rowid
    `.pipe(Effect.mapError(storage("session", "Could not read the Runs' model calls")))
    const callsByRun = Map.groupBy(calls, (call) => call.run_id)
    return {
      session_id: options.sessionId,
      runs: runs.map((run) => ({
        run_id: run.run_id,
        turn_id: run.turn_id,
        turn_index: run.turn_index,
        status: run.status,
        started_at: run.started_at,
        ended_at: run.ended_at,
        model_id: run.model_id,
        reasoning_effort: run.reasoning_effort,
        timing:
          run.duration_ms === null || run.tool_time_ms === null || run.steps === null
            ? null
            : { duration_ms: run.duration_ms, tool_time_ms: run.tool_time_ms, steps: run.steps },
        calls: (callsByRun.get(run.run_id) ?? []).map((call) => ({
          usage: callUsage(call),
          admitted_at: call.admitted_at,
          responded_at: call.responded_at
        }))
      }))
    } satisfies StoredSessionUsage
  })

  const recordModelCall: UsageStore["Service"]["recordModelCall"] = Effect.fn(
    "SqliteUsageStore.recordModelCall"
  )(function* (input) {
    const day = utcDay(yield* DateTime.now, 0)
    const sessionId = input.owner.type === USAGE_OWNER.session ? input.owner.sessionId : null
    const spaceId = input.owner.type === USAGE_OWNER.space ? input.owner.spaceId : ""
    const { usage } = input
    yield* writer
      .run(
        sql`
      INSERT INTO usage_daily (
        day, space_id, origin, session_type, model_id, kind,
        total_tokens, output_tokens, cache_read_tokens, cache_write_tokens, runs, cost
      )
      SELECT ${day}, coalesce(s.space_id, ${spaceId}),
        CASE WHEN s.origin_automation_id IS NOT NULL THEN 'automation' ELSE 'user' END,
        coalesce(s.session_type, ''), ${input.modelId}, ${input.kind},
        ${usage.total}, ${usage.completion}, ${usage.cache_read}, ${usage.cache_write}, 1,
        ${usage.cost ?? null}
      FROM (SELECT 1) AS call LEFT JOIN sessions s ON s.session_id = ${sessionId}
      WHERE true
      ON CONFLICT (day, space_id, origin, session_type, model_id, kind) DO UPDATE SET
        total_tokens = total_tokens + excluded.total_tokens,
        output_tokens = output_tokens + excluded.output_tokens,
        cache_read_tokens = cache_read_tokens + excluded.cache_read_tokens,
        cache_write_tokens = cache_write_tokens + excluded.cache_write_tokens,
        runs = runs + excluded.runs,
        ${sql.literal(DAILY_COST_SUM)}
    `
      )
      .pipe(Effect.mapError(storage("record", "Could not record model-call usage")))
  })

  return UsageStore.of({ report, sessionUsage, recordModelCall })
})
