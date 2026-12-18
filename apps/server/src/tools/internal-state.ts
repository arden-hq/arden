import { addCost } from "@arden-hq/loop"
import { isActiveRunStatus, MODEL_CALL_KIND, usageGroup } from "@arden-hq/protocol/runs"
import { SESSION_TYPE } from "@arden-hq/protocol/sessions"
import { effectiveBackgroundLimit, KEEP_GOING } from "@arden-hq/protocol/settings"
import { countOf } from "@arden-hq/std/count"
import { machineTimeZone, utcDay } from "@arden-hq/std/time"
import { DateTime, Effect, Option, Schema } from "effect"

import { WorkerStatus } from "../automations/worker-status.js"
import {
  capTokens,
  currentPlanReading,
  keepGoingUntil,
  planLimitsReport,
  stopPercent
} from "../models/plan-limits.js"
import { ModelCatalog } from "../models/catalog.js"
import { ModelProviderService } from "../models/provider.js"
import { AutomationCatalog } from "../persistence/automations/catalog.js"
import { parentCompletion } from "../persistence/runs/parent-completion.js"
import { RunQueries } from "../persistence/runs/queries.js"
import { SessionQueries } from "../persistence/sessions/queries.js"
import { SpaceStore } from "../persistence/spaces/store.js"
import { IntelligenceSettingsStore, LimitSettingsStore } from "../persistence/settings/store.js"
import { UsageStore } from "../persistence/usage/store.js"
import type { StoredUsageDailyCell as UsageDailyCell } from "../persistence/usage/report.js"
import { currentIso, currentMillis } from "../runtime/clock.js"
import { defineServerTool, type ServerTool } from "./define.js"
import { seesEveryChat } from "./session-browse-scope.js"
import {
  defaultInt,
  EMPTY_PARAMS,
  optDesc,
  nonEmptyField,
  optStr,
  params,
  readToolMeta,
  runEffect
} from "./tool-kit.js"
import { toolFault, toolRefusal } from "./tool-failure.js"

export type UsageMoney =
  | { readonly state: "reported"; readonly usd: number; readonly reason: string }
  | { readonly state: "unavailable"; readonly reason: string }

export const usageMoney = (daily: ReadonlyArray<Pick<UsageDailyCell, "cost">>): UsageMoney => {
  if (daily.length === 0)
    return { state: "unavailable", reason: "No recorded calls in this window." }
  const usd = daily.reduce<number | undefined>((sum, row) => addCost(sum, row.cost), 0)
  return usd === undefined
    ? {
        state: "unavailable",
        reason:
          "Some recorded calls' providers report no cost (Codex, llama.cpp), so this report measures tokens, not billed cost or subscription limits."
      }
    : {
        state: "reported",
        usd,
        reason:
          "What the model providers reported charging for every recorded call (OpenRouter reports it). Not a subscription's limits."
      }
}

const USAGE_GROUP_BY = { model: "model", space: "space", kind: "kind", origin: "origin" } as const

const isoOrNull = (ms: number | undefined): string | null =>
  ms === undefined ? null : DateTime.formatIso(DateTime.makeUnsafe(ms))

const zeroUsageBucket = () => ({
  tokens: 0,
  input: 0,
  uncached_input: 0,
  output: 0,
  cache_read: 0,
  cache_write: 0,
  runs: 0,
  model_calls: 0
})

const cacheReadPercent = (bucket: { readonly input: number; readonly cache_read: number }) =>
  bucket.input === 0 ? null : Math.round((bucket.cache_read / bucket.input) * 1_000) / 10

const systemReadMeta = (display_name: string, approval_preview: string) =>
  readToolMeta({ display_name, approval_preview, source: "_system", destructive: false })

export const internalStateTools = Effect.gen(function* () {
  const services = {
    automations: yield* AutomationCatalog,
    usage: yield* UsageStore,
    settings: yield* IntelligenceSettingsStore,
    workerStatus: yield* WorkerStatus,
    runs: yield* RunQueries,
    sessions: yield* SessionQueries,
    spaces: yield* SpaceStore,
    limits: yield* LimitSettingsStore,
    modelCatalog: yield* ModelCatalog,
    models: Option.getOrUndefined(yield* Effect.serviceOption(ModelProviderService))
  }
  return [
    defineServerTool({
      name: "automation_diagnose",
      summary: "Checks how the automation workers and queue are running.",
      discovery: { group: "automations" },
      description:
        "Inspect live shared worker capacity, queue leases/retries, overdue schedules and active chats. Optionally focus on an exact automation_ref from automation_list or page context. Tasks, Space workers, Automations and system jobs share this pool; sub-agents use a separate limit. Diagnose before proposing a schedule reset. Overdue alone does not prove stopped dispatch; report unknown causes as unknown. Read recent outcomes with automation_list_runs and linked runs with run_inspect.",
      parameters: params({
        automation_ref: optStr(
          "Exact automation_ref from automation_list or the selected page. Omit for a pool overview.",
          1,
          200
        )
      }),
      metadata: systemReadMeta(
        "Inspect Automation State",
        "Check how agents and automations are running."
      ),
      execute: async (input, ctx) => {
        const [diagnostics, settings, paused] = await Promise.all([
          runEffect(services.automations.diagnostics(input.automation_ref), ctx.signal),
          runEffect(services.settings.settings(), ctx.signal),
          runEffect(services.runs.planLimitPauses(), ctx.signal)
        ])
        const live = services.workerStatus.read()
        const report = {
          ...diagnostics,
          waiting_on_plan_limit: paused.map((run) => ({
            automation_ref: run.automationRef,
            reason: run.reason,
            resumes_at: run.until
          })),
          configured_worker_limit: settings.maxConcurrentWorkers,
          subagent_limit: settings.maxConcurrentAgents,
          worker:
            live === undefined
              ? { state: "unavailable" }
              : {
                  state: "observed",
                  running: live.running,
                  active_count: live.activeCount,
                  effective_capacity: live.capacity ?? null,
                  last_admit_at: isoOrNull(live.lastAdmitAt),
                  last_claim_at: isoOrNull(live.lastClaimAt),
                  next_wake_at: isoOrNull(live.nextWakeAt),
                  active_queue_ids: live.activeJobIds
                },
          interpretation: [
            "Queue counts cover the whole shared pool; lists are bounded and prioritize the selected automation.",
            "Runs in waiting_on_plan_limit are paused on the user's plan limits, not stuck: they resume by themselves at resumes_at, and their jobs look again within 15 minutes. Read usage_limits for the plan and limits.",
            "A valid lease is recorded ownership, not proof of progress. Live worker observations are separate from the database snapshot.",
            "No free slots means work waits. A free slot does not prove eligibility: retry delay, same-job execution, active destination chat, disabled schedule, or a pending Task question can block admission.",
            "A manual run of a paused Automation stays queued until it is resumed. Due schedules may not have queue rows until capacity is available.",
            "The worker does not poll: it admits when work is queued or changes, and otherwise sleeps until next_wake_at (the earliest due job, at most a minute away). last_claim_at is the latest completed admission query, even if it claimed no jobs. No heartbeat or old heartbeat means state is unknown; do not invent a stopped-scheduler diagnosis."
          ]
        }
        return {
          result: JSON.stringify(report),
          preview: `${diagnostics.queue_counts.total} queued or leased jobs`
        }
      }
    }),
    defineServerTool({
      name: "usage_limits",
      summary: "Checks how much of your plan is left.",
      discovery: { group: "arden_settings" },
      description:
        "Read the model plan and available Codex credits: each window's percent used and reset time, its pace against the Arden limit, the provider-reported credit balance, the user's limits (Arden limit, background limit, keep going until, per-Automation limits) and the Runs waiting on a limit. The percent and credits are the provider's own meter, shared with Codex CLI and ChatGPT on the same account; never convert Arden's tokens into them. A waiting Run is paused, not stuck or failed, and resumes when its limit allows. Use usage_report for token history.",
      parameters: EMPTY_PARAMS,
      metadata: systemReadMeta(
        "Read Plan Limits",
        "Read the plan's limits and what waits on them."
      ),
      execute: async (_input, ctx) => {
        const now = currentMillis()
        const source = services.models?.current()?.planLimits
        const reading = source === undefined ? undefined : await currentPlanReading(source, now)
        const [settings, paused, automations] = await runEffect(
          Effect.all([
            services.limits.settings(),
            services.runs.planLimitPauses(),
            services.automations.list()
          ]),
          ctx.signal
        )
        const refOf = new Map(
          automations.map((automation) => [automation.task_id, automation.automation_ref])
        )
        const arden = stopPercent(settings.ardenLimit) ?? null
        const until = keepGoingUntil(settings)
        const report = {
          ...planLimitsReport(reading, source?.history() ?? [], arden ?? 100, now),
          limits: {
            arden_limit_percent: arden,
            background_limit_percent: stopPercent(effectiveBackgroundLimit(settings)) ?? null,
            keep_going_until:
              settings.keepGoing.kind === KEEP_GOING.until && until !== undefined && until > now
                ? settings.keepGoing.until
                : null,
            automation_limits: Object.fromEntries(
              Object.entries(settings.automationLimits).map(([id, limit]) => [
                refOf.get(id) ?? "removed automation",
                {
                  pauseAtPercent: stopPercent(limit.pause) ?? null,
                  maxTokensPerRun: capTokens(limit.cap) ?? null
                }
              ])
            )
          },
          paused_runs: paused.map((run) => ({
            session_ref: run.sessionRef,
            reason: run.reason,
            until: run.until,
            automation_ref: run.automationRef
          })),
          interpretation: [
            "Chats and Tasks stop at the Arden limit unless keep_going_until is set. Available Codex credits allow work past 100% only when its stops allow it; without available credits it waits for the reset. A null limit means Never. Background work can use credits when both the Arden and background limits are null; an Automation's own lower limit still applies. keep_going_until only bypasses the Arden limit for chats.",
            "The Arden limit, background limit and keep_going_until are the user's settings in Settings > Usage: suggest a change, never claim to have made one. One Automation's own limits (automation_limits) can be changed with automation_update.",
            "plans is empty when no provider with a plan meter is connected: say the plan cannot be read, not that it is unused."
          ]
        }
        const first = report.plans[0]?.windows[0]
        return {
          result: JSON.stringify(report),
          preview:
            first === undefined
              ? "No plan reading"
              : `${first.used_percent}% used, ${paused.length} waiting`
        }
      }
    }),
    defineServerTool({
      name: "usage_report",
      summary: "Reads how much Arden has used.",
      discovery: { group: "automations" },
      description:
        "Read Arden's recorded token usage by UTC calendar days, with totals, daily totals, the top 20 groups, the top 12 sessions, and usage for each Automation and other background work. Use through_day for historical or page-selected windows. Includes usage receipts from unfinished/failed runs when available. Tokens are not billed money or subscription quota; `money` is the dollars providers reported, only when every recorded call has them; cache reads may be cheaper but are not necessarily free. cache_read_percent_of_input is cache-read tokens divided by all recorded input tokens, not a provider cache hit rate. Arden does not record reasoning tokens separately. Use session_read and run_inspect before claiming why usage was high. Empty data means no recorded usage, not proven zero spending.",
      parameters: params({
        days: defaultInt(
          "Number of UTC calendar days ending on through_day, from 1 to 365. Defaults to 7.",
          7,
          { min: 1, max: 365 }
        ),
        through_day: optDesc(
          Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/)),
          "Inclusive final UTC date, YYYY-MM-DD. Defaults to today in UTC."
        ),
        group_by: Schema.Literals(Object.values(USAGE_GROUP_BY)).pipe(
          Schema.withDecodingDefault(Effect.succeed("space")),
          Schema.annotateEncoded({
            description:
              "Rank by model, space, kind (chats, automations, upkeep, safety), or user/automation origin. Defaults to space."
          })
        )
      }),
      metadata: systemReadMeta("Read Usage", "Read recorded token usage."),
      execute: async (input, ctx) => {
        const report = await runEffect(
          services.usage.report({
            days: input.days,
            ...(input.through_day === undefined ? {} : { throughDay: input.through_day })
          }),
          ctx.signal
        )
        const [sessionHeaders, automations, spaces] = await Promise.all([
          Promise.all(
            report.top_sessions.map((session) =>
              runEffect(services.sessions.loadHistoryHeader(session.session_id), ctx.signal)
            )
          ),
          runEffect(services.automations.list(), ctx.signal),
          runEffect(services.spaces.list(), ctx.signal)
        ])
        const spaceRefs = new Map(spaces.map((space) => [space.space_id, space.space_ref]))
        const automationRefs = new Map(
          automations.map((automation) => [automation.task_id, automation.automation_ref])
        )
        const totals = zeroUsageBucket()
        const groups = new Map<string, ReturnType<typeof zeroUsageBucket>>()
        const daily = new Map<string, number>()
        for (const row of report.daily) {
          let key: string
          if (input.group_by === USAGE_GROUP_BY.model) key = row.model_id ?? "Unknown model"
          else if (input.group_by === USAGE_GROUP_BY.space)
            key = (row.space_id === null ? undefined : spaceRefs.get(row.space_id)) ?? "Personal"
          else if (input.group_by === USAGE_GROUP_BY.kind) key = usageGroup(row.kind, row.origin)
          else key = row.origin
          const group = groups.get(key) ?? zeroUsageBucket()
          for (const target of [totals, group]) {
            target.tokens += row.total
            target.input += row.total - row.output
            target.uncached_input += row.total - row.output - row.cache_read
            target.output += row.output
            target.cache_read += row.cache_read
            target.cache_write += row.cache_write
            if (row.kind === MODEL_CALL_KIND.chat) target.runs += row.runs
            else target.model_calls += row.runs
          }
          groups.set(key, group)
          daily.set(row.day, (daily.get(row.day) ?? 0) + row.total)
        }
        const ranked = [...groups].sort((a, b) => b[1].tokens - a[1].tokens)
        return {
          result: JSON.stringify({
            observed_at: DateTime.formatIso(await runEffect(DateTime.now)),
            timezone: "UTC",
            since: report.since,
            days: report.days,
            through_day: utcDay(
              DateTime.toEpochMillis(
                DateTime.add(DateTime.makeUnsafe(`${report.since}T00:00:00Z`), {
                  days: report.days - 1
                })
              )
            ),
            money: usageMoney(report.daily),
            totals: { ...totals, cache_read_percent_of_input: cacheReadPercent(totals) },
            group_by: input.group_by,
            groups: ranked.slice(0, 20).map(([key, values]) => ({
              key,
              ...values,
              cache_read_percent_of_input: cacheReadPercent(values)
            })),
            groups_has_more: ranked.length > 20,
            daily: [...daily].map(([day, tokens]) => ({ day, tokens })),
            top_sessions: report.top_sessions.map(({ session_id: _id, ...session }, index) => ({
              session_ref: sessionHeaders[index]?.publicRef ?? null,
              ...session
            })),
            automations: report.automations.map(({ task_id, ...automation }) => ({
              automation_ref: task_id === null ? null : (automationRefs.get(task_id) ?? null),
              ...automation
            })),
            coverage:
              "Daily totals survive trace retention; session and automation breakdowns cover retained runs only, and top_sessions is limited to the top 12. average_last_input is the mean final model input per Run, not total tokens per Run or mean input across every model step. Missing provider receipts cannot be counted."
          }),
          preview: countOf(totals.tokens, "recorded token")
        }
      }
    }),
    runInspectTool({ runs: services.runs, sessions: services.sessions }),
    defineServerTool({
      name: "model_catalog",
      summary: "Looks at which models you can use.",
      discovery: { group: "arden_settings" },
      description:
        "List the model IDs and reasoning efforts currently available to Arden. Call before choosing a model for spawn_agent, a code_mode agent(), or an Automation; use an exact ID from this list. A Chat-attached Automation follows its Chat model.",
      parameters: EMPTY_PARAMS,
      metadata: systemReadMeta("List available models", "Check which models you can use."),
      execute: async (_input, ctx) => {
        const catalog = await runEffect(
          services.modelCatalog.catalog({ refresh: "fresh" }),
          ctx.signal
        ).catch((cause: unknown) => {
          if (ctx.signal.aborted) throw cause
          throw toolFault(
            "Could not refresh the model catalog. Omit model to use the default model.",
            "Model catalog unavailable"
          )
        })
        const available = catalog.providers.flatMap((provider) =>
          provider.models.map((model) => ({
            id: model.id,
            name: model.name,
            provider: provider.name,
            reasoning_efforts: [...model.reasoningEfforts]
          }))
        )
        return {
          result: JSON.stringify({ models: available }),
          preview: `${countOf(available.length, "available model")}`,
          data: { models: available }
        }
      }
    })
  ] satisfies ReadonlyArray<ServerTool>
})

const runInspectTool = (services: {
  readonly runs: RunQueries["Service"]
  readonly sessions: SessionQueries["Service"]
}): ServerTool =>
  defineServerTool({
    name: "run_inspect",
    summary: "Reads current progress and recorded run evidence.",
    discovery: { group: "automations" },
    description:
      "Inspect a chat's current work by exact session_ref: its active run, otherwise its newest started run. Returns observed progress, active approvals and pending input, the decided ending and a bounded worker report. A completed run or no_change report does not prove the assignment or external actions succeeded. Use the returned session_read actions reference for deeper evidence; missing receipts or removed traces limit diagnosis. Child inspection never acknowledges completion delivery.",
    parameters: Schema.toStandardSchemaV1(
      Schema.Struct({
        session_ref: nonEmptyField(
          "Exact session_ref from Agent family, spawn_agent or session_list. Selects the active run first, otherwise the newest started run.",
          200
        )
      })
    ),
    metadata: systemReadMeta("Inspect Run", "Read recorded work and current progress."),
    execute: async (input, ctx) => {
      const exec = <A, E>(effect: Effect.Effect<A, E>) => runEffect(effect, ctx.signal)
      const sessionId =
        (await exec(services.sessions.sessionIdForRef(input.session_ref))) ?? undefined
      if (sessionId === undefined) throw toolRefusal("Chat no longer exists")
      const [requester, owner] = await Promise.all([
        exec(services.sessions.loadHistoryHeader(ctx.run.sessionId)),
        exec(services.sessions.loadHistoryHeader(sessionId))
      ])
      if (
        requester === null ||
        owner === null ||
        (!seesEveryChat(requester, ctx.run) && requester.spaceId !== owner.spaceId)
      )
        throw toolRefusal("Run is not visible from this chat")
      const reference = (await exec(services.runs.currentForSessions([sessionId]))).get(sessionId)
      const selectedRunId = reference?.current.runId
      const run =
        selectedRunId === undefined ? undefined : await exec(services.runs.get(selectedRunId))
      if (run === undefined || run === null) throw toolRefusal("No retained run for this chat")
      const [progress, active, ending] = await Promise.all([
        exec(services.runs.progress(run.runId)),
        exec(services.runs.active(run.runId)),
        exec(services.runs.ending(run.runId))
      ])
      const report =
        owner.sessionType !== SESSION_TYPE.agent ||
        owner.parentSessionId === null ||
        (ending === undefined && isActiveRunStatus(run.status))
          ? undefined
          : parentCompletion({
              sessionRef: owner.publicRef,
              status: run.status,
              stopReason: run.stopReason,
              ending: ending?.outcome,
              noChangeReason:
                typeof run.metadata.no_change_reason === "string"
                  ? run.metadata.no_change_reason
                  : undefined
            })
      const wireEnding = (
        value:
          | {
              readonly runId: string
              readonly outcome: { readonly kind: string; readonly detail: string | null }
              readonly occurredAt: string
            }
          | undefined
      ): {
        readonly status: string
        readonly detail: string | undefined
        readonly occurred_at: string
      } | null =>
        value === undefined
          ? null
          : {
              status: value.outcome.kind,
              detail: value.outcome.detail ?? undefined,
              occurred_at: value.occurredAt
            }
      return {
        result: JSON.stringify({
          observed_at: currentIso(),
          session_ref: owner.publicRef,
          status: run.status,
          stop_reason: run.stopReason,
          error_code: run.errorCode,
          error_message: run.errorMessage,
          started_at: DateTime.formatIso(run.startedAt),
          updated_at: DateTime.formatIso(run.updatedAt),
          model: run.modelId,
          usage: run.metadata.accounted_usage ?? null,
          local_instructions: run.metadata.local_instructions ?? null,
          progress:
            progress === null
              ? null
              : {
                  status: progress.status,
                  started_at: progress.started_at,
                  through_sequence: progress.through_sequence,
                  trace_removed: progress.trace_removed,
                  active_tools: progress.active_tools.map(({ title }) => ({ title }))
                },
          activity:
            active === undefined
              ? { state: "not_active" }
              : {
                  state: "active",
                  pending_inputs: active.pendingInjections,
                  approvals_pending: active.approvalsPending,
                  message_count: active.messageCount,
                  updated_at: DateTime.formatIso(active.updatedAt)
                },
          ending: wireEnding(ending),
          report:
            report === undefined
              ? null
              : { outcome: report.outcome, state: report.reportState, text: report.text },
          latest_decided_ending: wireEnding(reference?.latestEnding ?? ending),
          evidence: {
            tool: "session_read",
            arguments: { session_ref: owner.publicRef, view: "actions" }
          }
        }),
        preview: run.status
      }
    }
  })

export const timeTools = Effect.sync(() => [
  defineServerTool({
    name: "current_time",
    summary: "Checks the date and time.",
    discovery: { group: "time" },
    description:
      "Get the current date and time in this machine's local timezone, plus the UTC time.",
    parameters: EMPTY_PARAMS,
    metadata: {
      effect: "none",
      display_name: "Current Time",
      kind: "tool",
      action: "read",
      approval_preview: "Read the current local time.",
      source: "_system",
      changes_state: false,
      concurrency_group: null,
      destructive: null
    },
    execute: async () => {
      const timestamp = new Date(currentMillis())
      const timeZone = machineTimeZone()
      const local = new Intl.DateTimeFormat("en-US", {
        dateStyle: "full",
        timeStyle: "long",
        timeZone
      }).format(timestamp)
      return {
        result: `${local} (${timeZone})`,
        preview: local,
        data: {
          timestamp: local,
          timezone: timeZone,
          utc: timestamp.toISOString()
        }
      }
    }
  })
])
