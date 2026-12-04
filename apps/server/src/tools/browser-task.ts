import { randomBytes } from "node:crypto"
import { errorMessage } from "@arden-hq/std/errors"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { createTool, PauseRequested, type ModelRequestProjection, type Tool } from "@arden-hq/loop"
import { Effect, Predicate, Schema } from "effect"

import { BrowserProcedures } from "../browser/procedures/service.js"
import { BROWSER_TOOL, BrowserClient } from "../browser/service.js"
import {
  STRUCTURED_COMPLETION_FAILURE,
  StructuredCompletion,
  StructuredCompletionError
} from "../models/structured-completion.js"
import type { JsonObject } from "../persistence/json.js"
import { BROWSER_TASK_TOOL, NESTED_CALL_MARKERS, NESTING } from "../persistence/tools/tool-roles.js"
import { APPROVAL_CONTINUATION } from "../workflows/runtime/contract.js"
import {
  nestedCallIds,
  PREVIEW_CHARS,
  resultPreview,
  SCRIPT_PROGRESS_STATUS,
  trimmedArgs,
  type ScriptProgressTool
} from "../workflows/runtime/nested-trace.js"
import {
  ActParametersSchema,
  SnapshotParametersSchema,
  WaitParametersSchema
} from "./browser-parameters.js"
import {
  atNodeRef,
  browserOutput,
  browserReadMeta,
  findBrowserTab,
  tabInUse,
  TabRefSchema,
  webUrl,
  withPageAfter
} from "./browser-support.js"
import { refusalOf, typingRule } from "./browser-task-rules.js"
import { defineServerTool } from "./define.js"
import type { ServerRunContext } from "./run-context.js"
import { toolRefusal } from "./tool-failure.js"
import {
  jsonArguments,
  opt,
  optDesc,
  optInt,
  optStr,
  optTrim,
  runEffect,
  strField
} from "./tool-kit.js"

const DEFAULT_STEPS = 25
const MAX_STEPS = 60
const WORKER_PAGE_CHARS = 8_000
const PAGE_BUDGET_CHARS = 120_000
const DROPPED_PAGE =
  "[An earlier page, dropped to keep this context small. Act on the latest page.]"
const WORKER_SYSTEM =
  "You carry out one browser goal on one tab for the agent that called you, through browser_snapshot, browser_act and browser_wait, then call finish once. Start with one browser_snapshot of the tab (mode interactive). After that, never call browser_snapshot to look again: each browser_act result ends with the page after it and its new Snapshot ref, and that is the page you act on next. On a page with several things to do (a form), use browser_steps: every field, every answer, then the button, in one call built from that page. Use browser_act for a single action. Type only the values you were given, exactly; never invent a name, an answer or any other value. When a field needs a value you do not have, finish with decide and name the field. Stay on the goal: do not submit, pay, send, delete or accept anything the goal does not say to. Stop at the point the goal names. If a call is refused because it needs the user's approval, or the page asks for a person (a captcha, a sign-in, a code), finish with blocked and say which step. If an action fails twice, finish with blocked. Do not repeat a failed action unchanged. If browser control belongs to the user (they took control), finish with blocked at once."

const ParametersSchema = Schema.Struct({
  tab_ref: TabRefSchema.annotate({
    description: "The one tab the worker works in, from browser_tabs or browser_open."
  }),
  goal: Schema.Trimmed.check(Schema.isMinLength(1), Schema.isMaxLength(4_000)).annotate({
    description:
      'What to do on this page, in plain words, and where to stop: "Fill the application form and stop before Submit."'
  }),
  values: optStr(
    "Every fact the worker may type (names, answers, a cover letter), as label: value lines. It types nothing else.",
    0,
    20_000
  ),
  secrets: optDesc(
    Schema.Array(Schema.Trimmed.check(Schema.isMinLength(1), Schema.isMaxLength(100))).check(
      Schema.isMaxLength(10)
    ),
    "Names of saved site secrets (from browser_ask_secret) the worker may fill. It fills no other."
  ),
  done_when: optTrim(
    'Text the page shows, word for word, once the goal is met: "Review your application". The worker checks this alongside the goal.',
    1,
    1_000
  ),
  max_steps: optInt(
    `Browser calls the task may make, 1-${MAX_STEPS}, each step of a batch counted. Defaults to ${DEFAULT_STEPS}.`,
    1,
    MAX_STEPS
  )
})

const ResultSchema = Schema.Struct({
  status: Schema.Literals(["done", "blocked", "decide"]).annotate({
    description:
      "done: the goal is met. blocked: it cannot go on (an approval, a missing value, an error page, a check for a person). decide: a choice the caller must make."
  }),
  report: strField(
    "What you did and what the page shows now, in a few short lines. For blocked or decide, the exact step or question.",
    1,
    4_000
  )
})

const StepsSchema = Schema.Struct({
  tab_ref: ActParametersSchema.fields.tab_ref,
  profile_ref: ActParametersSchema.fields.profile_ref,
  origin: ActParametersSchema.fields.origin,
  snapshot_ref: ActParametersSchema.fields.snapshot_ref,
  steps: Schema.Array(
    ActParametersSchema.mapFields(
      ({ tab_ref: _t, profile_ref: _p, origin: _o, snapshot_ref: _r, snapshot: _a, ...step }) =>
        step
    )
  )
    .check(Schema.isMinLength(1), Schema.isMaxLength(20))
    .annotate({
      description:
        "The actions, in order, all built from that one page: each field, then the button."
    })
})

type WorkerSchema = Schema.ConstraintDecoder<{ readonly tab_ref: string }>
type TaskCtx = {
  readonly run: ServerRunContext
  readonly signal: AbortSignal
  readonly toolCallId: string
  readonly messages: Parameters<ServerRunContext["codeMode"]["call"]>[0]["messages"]
}
type StepsPlan = {
  readonly holds: (input: Readonly<Record<string, unknown>>) => boolean
  readonly cover: (toolCallId: string) => void
  readonly ran: (onPlan: boolean) => void
  readonly close: () => void
}

const isRefAct = Schema.is(
  Schema.Struct({
    snapshot_ref: Schema.String,
    target: opt(Schema.Struct({ node_ref: opt(Schema.String) }))
  })
)

const sameTarget = (
  planned: Readonly<Record<string, string>>,
  now: Readonly<Record<string, string>>,
  input: Readonly<Record<string, unknown>>
): boolean => {
  if (!isRefAct(input)) return false
  if (input.target === undefined)
    return JSON.stringify(Object.entries(planned)) === JSON.stringify(Object.entries(now))
  const nodeRef = input.target.node_ref
  if (nodeRef === undefined) return false
  const label = planned[atNodeRef(nodeRef)]
  return label !== undefined && now[atNodeRef(nodeRef)] === label
}

const stepsPlan = (
  ctx: TaskCtx,
  page: Omit<typeof StepsSchema.Type, "steps">,
  steps: (typeof StepsSchema.Type)["steps"]
): StepsPlan => {
  const state = ctx.run.browserObservations
  const basis = state.latest(page.tab_ref)
  const url = basis?.ref === page.snapshot_ref ? basis.url : undefined
  const origin = url === undefined ? undefined : webUrl(url)?.origin
  let expected: string | undefined = origin === page.origin ? page.snapshot_ref : undefined
  const opened = ctx.run.reviewPlans.open({
    name: "browser_steps",
    description:
      "Several browser actions on one page, judged together: each runs only while it stays on this page and origin.",
    args: {
      tab_ref: page.tab_ref,
      origin: page.origin,
      url: url ?? null,
      steps: steps.map((step) => {
        const nodeRef = step.target?.node_ref
        const element =
          nodeRef === undefined ? undefined : state.describe(page.tab_ref, atNodeRef(nodeRef))
        return jsonArguments({ ...step, ...(element === undefined ? {} : { element }) })
      })
    },
    preview: `${steps.length} browser actions on ${page.origin}: ${steps.map((step) => step.action).join(", ")}`
  })
  return {
    holds: (input) => {
      const latest = state.latest(page.tab_ref)
      return (
        expected !== undefined &&
        input["tab_ref"] === page.tab_ref &&
        input["origin"] === page.origin &&
        input["snapshot_ref"] === expected &&
        latest?.url !== undefined &&
        latest.url === url &&
        basis !== undefined &&
        sameTarget(basis.targets, latest.targets, input)
      )
    },
    cover: opened.cover,
    ran: (onPlan) => {
      expected = onPlan ? state.latest(page.tab_ref)?.ref : undefined
    },
    close: opened.close
  }
}

const keepRecentPages = (): ModelRequestProjection => {
  const dropped = new Set<string>()
  return (request) => {
    const kept = request.messages.flatMap((m) =>
      m.role === ROLE.tool && !dropped.has(m.tool_call_id) ? [m] : []
    )
    const size = kept.reduce((total, m) => total + m.content.length, 0)
    const latestPage = kept.findLastIndex((m) => m.content.includes("Snapshot: snap-"))
    if (size > PAGE_BUDGET_CHARS && latestPage > 0)
      for (const m of kept.slice(0, latestPage)) dropped.add(m.tool_call_id)
    return {
      ...request,
      messages: request.messages.map((m) =>
        m.role === ROLE.tool && dropped.has(m.tool_call_id) ? { ...m, content: DROPPED_PAGE } : m
      )
    }
  }
}

const makeTrail = (ctx: TaskCtx, title: string) => {
  const tools = new Map<string, ScriptProgressTool>()
  const data = (): JsonObject => ({
    kind: "code_mode",
    phase_entries: [],
    phases: [title],
    agents: [],
    tools: [...tools.values()].map(({ source_refs: _s, change_evidence: _c, ...tool }) => ({
      ...tool
    })),
    logs: []
  })
  return {
    data,
    set: (entry: ScriptProgressTool): void => {
      tools.set(entry.tool_call_id, entry)
      const done = [...tools.values()].filter(
        (t) => t.status !== SCRIPT_PROGRESS_STATUS.running
      ).length
      void ctx.run
        .emitToolProgress({
          toolCallId: ctx.toolCallId,
          message: `${title}: ${done} browser calls done`,
          data: { ...data(), tools: [...tools.values()].map((tool) => ({ ...tool })) }
        })
        .catch(() => undefined)
    }
  }
}

type TaskState = {
  readonly tabRef: string
  readonly origin: string
  readonly rule: ReturnType<typeof typingRule>
  readonly secrets: ReadonlyArray<string>
  readonly mint: (name: string, args: Schema.Json) => string
  readonly trail: ReturnType<typeof makeTrail>
  readonly halt: (cause: PauseRequested) => void
  readonly spend: () => boolean
  readonly signal: AbortSignal
}

const runNested = async (
  ctx: TaskCtx,
  task: TaskState,
  name: string,
  given: { readonly tab_ref: string },
  plan?: StepsPlan
): Promise<string> => {
  const carriedRef =
    name === BROWSER_TOOL.act && isRefAct(given)
      ? ctx.run.browserObservations.carryOver(
          task.tabRef,
          given.snapshot_ref,
          given.target?.node_ref === undefined ? undefined : atNodeRef(given.target.node_ref)
        )
      : undefined
  const input = carriedRef === undefined ? given : { ...given, snapshot_ref: carriedRef }
  const refusal = refusalOf({ ...input }, task, (nodeRef) =>
    ctx.run.browserObservations.describe(task.tabRef, nodeRef)
  )
  const rawArgs = jsonArguments({ ...input })
  let args: JsonObject = rawArgs
  if (name === BROWSER_TOOL.snapshot && rawArgs["max_chars"] === undefined)
    args = { ...rawArgs, max_chars: WORKER_PAGE_CHARS }
  else if (name === BROWSER_TOOL.act && rawArgs["snapshot"] === undefined)
    args = { ...rawArgs, snapshot: { max_chars: WORKER_PAGE_CHARS } }
  const toolCallId = task.mint(name, args)
  const onPlan = refusal === undefined && plan?.holds(input) === true
  if (onPlan) plan?.cover(toolCallId)
  const entry: ScriptProgressTool = {
    phase_id: null,
    tool_call_id: toolCallId,
    name,
    phase: null,
    status: "running",
    changes_state: ctx.run.codeMode.changesState(name),
    args: trimmedArgs(args),
    preview: null
  }
  if (refusal !== undefined) {
    task.trail.set({ ...entry, status: "failed", preview: refusal.slice(0, PREVIEW_CHARS) })
    throw toolRefusal(refusal, "Not in this task")
  }
  if (!task.spend())
    throw toolRefusal(
      "This task has used all its browser calls; finish now with what the page shows.",
      "No browser calls left"
    )
  task.trail.set(entry)
  let facts = {}
  try {
    const result = await ctx.run.codeMode.call({
      approvalContinuation: APPROVAL_CONTINUATION.caller,
      parent: { toolCallId: ctx.toolCallId, nesting: { kind: NESTING.task } },
      toolCallId,
      name,
      args,
      signal: task.signal,
      detached: false,
      messages: ctx.messages,
      onSettled: (settled) => {
        facts = settled
      }
    })
    task.trail.set({ ...entry, ...facts, status: "completed", preview: resultPreview(result) })
    plan?.ran(onPlan)
    const content = Predicate.isObject(result) ? result.content : undefined
    return typeof content === "string" ? content : "Done."
  } catch (cause) {
    task.trail.set({
      ...entry,
      ...facts,
      status: "failed",
      preview: cause instanceof Error ? cause.message.slice(0, PREVIEW_CHARS) : null
    })
    if (cause instanceof PauseRequested) task.halt(cause)
    throw cause
  }
}

export const browserTaskTools = Effect.gen(function* () {
  const browser = yield* BrowserClient
  const completion = yield* StructuredCompletion
  const procedures = yield* BrowserProcedures
  return [
    defineServerTool({
      name: BROWSER_TASK_TOOL,
      summary: "Hands several steps on a browser page to a faster model.",
      discovery: { group: "web_browser_tasks" },
      description:
        "Hand a bounded goal on one browser tab to a fast worker model: fill a form, go through a list, page through results. It runs the steps itself (each call passes the same approval gate and is recorded) and returns done, blocked or decide with a short report, and the page as it is now with a Snapshot ref for your next browser_act. Use it for three or more steps toward one goal; give every value it must type in values (it types nothing else). Do a single step, or one that needs judgment at every move, yourself. Matching saved browser procedures run first. Each step keeps its normal approval and recovery path.",
      parameters: Schema.toStandardSchemaV1(ParametersSchema),
      metadata: browserReadMeta({
        action: "execute",
        code_mode: false,
        display_name: "Browser task",
        approval_preview: "Let a fast model do these steps in the browser.",
        destructive: false,
        idempotent: false
      }),
      execute: async (input, ctx) => {
        const modelUsage = ctx.run.modelUsage
        if (modelUsage === undefined)
          throw toolRefusal(
            "A browser task runs only inside a chat run. Do the steps directly with browser_act.",
            "Worker unavailable"
          )
        const brief = [
          `Tab: ${input.tab_ref}`,
          `Goal: ${input.goal}`,
          ...(input.done_when === undefined ? [] : [`Done when: ${input.done_when}`]),
          input.values === undefined || input.values.trim() === ""
            ? "Values: none given; type nothing."
            : `Values (type only these):\n${input.values}`,
          ...(input.secrets === undefined || input.secrets.length === 0
            ? []
            : [
                `Saved secrets you may fill by name (fill with secret, never value): ${input.secrets.join(", ")}`
              ])
        ].join("\n")
        const trail = makeTrail(ctx, `Browser task: ${input.goal.slice(0, 60)}`)
        const stop = new AbortController()
        let halted: PauseRequested | undefined
        let refusedAdmission: { readonly cause: unknown } | undefined
        const signal = AbortSignal.any([ctx.signal, stop.signal])
        const state = ctx.run.browserObservations
        const release = state.lease(input.tab_ref, ctx.toolCallId)
        if (release === undefined) throw tabInUse()
        const callerView = state.view(input.tab_ref)
        const tab = await findBrowserTab(browser, ctx, input.tab_ref, ctx.signal).catch(
          (cause: unknown) => {
            release()
            throw cause
          }
        )
        if (tab === undefined) {
          release()
          throw toolRefusal(
            "Arden cannot tell which site this tab is on. Open the page first, then hand over the task.",
            "Site unknown"
          )
        }
        const maxSteps = input.max_steps ?? DEFAULT_STEPS
        let ran = 0
        const task: TaskState = {
          spend: () => {
            if (ran >= maxSteps) return false
            ran += 1
            return true
          },
          tabRef: input.tab_ref,
          origin: tab.origin,
          rule: typingRule(brief, input.values ?? ""),
          secrets: input.secrets ?? [],
          mint: nestedCallIds(
            ctx.toolCallId,
            `${NESTED_CALL_MARKERS[BROWSER_TASK_TOOL]}${randomBytes(4).toString("hex")}-`
          ),
          trail,
          signal,
          halt: (cause) => {
            halted ??= cause
            stop.abort(cause)
          }
        }
        const workerMeta = {
          kind: "browser" as const,
          action: "read" as const,
          source: "_browser",
          changes_state: false
        }
        const bound = (
          name: string,
          description: string,
          schema: WorkerSchema
        ): Tool<void | undefined> =>
          createTool({
            name,
            description,
            parameters: Schema.toStandardSchemaV1(schema),
            metadata: workerMeta,
            execute: async (given: { readonly tab_ref: string }) => ({
              result: await runNested(ctx, task, name, given),
              preview: name
            })
          })
        const tools: Array<Tool<void | undefined>> = [
          bound(
            "browser_snapshot",
            "Read the tab once at the start: interactive (refs and a Snapshot ref for browser_act) or text. Not after an act: its result already is the new page.",
            SnapshotParametersSchema
          ),
          bound(
            "browser_act",
            "One action built from the latest page and its Snapshot ref; returns the page after it.",
            ActParametersSchema
          ),
          bound("browser_wait", "Wait for one condition, then read again.", WaitParametersSchema),
          createTool({
            name: "browser_steps",
            description:
              "Do several actions on the current page in one call: fill each field, choose each answer, then press the button, all built from the latest page and its Snapshot ref. Stops at the first action that fails, and returns the page after the last one that ran.",
            parameters: Schema.toStandardSchemaV1(StepsSchema),
            metadata: workerMeta,
            execute: async ({ steps, ...page }: typeof StepsSchema.Type) => {
              const plan = stepsPlan(ctx, page, steps)
              let last = ""
              try {
                for (const [index, step] of steps.entries()) {
                  try {
                    last = await runNested(ctx, task, "browser_act", { ...page, ...step }, plan)
                  } catch (cause) {
                    if (cause instanceof PauseRequested) throw cause
                    return {
                      result: `Step ${index + 1} of ${steps.length} failed: ${errorMessage(cause)}${last === "" ? "" : `\n\nThe page after step ${index}:\n${last}`}`,
                      preview: "Steps stopped"
                    }
                  }
                }
              } finally {
                plan.close()
              }
              return { result: `All ${steps.length} steps done.\n\n${last}`, preview: "Steps done" }
            }
          })
        ]
        const finished = await (async () => {
          const saved = await procedures.tryRun(
            {
              tab: input.tab_ref,
              url: tab.url,
              origin: tab.origin,
              profile: tab.profile,
              goal: input.goal,
              values: input.values ?? "",
              secrets: input.secrets ?? [],
              maxSteps,
              lifecycle: "caller"
            },
            ctx
          )
          if (saved !== undefined) return { saved }
          ran = await runEffect(procedures.spent(ctx.run.runId, ctx.toolCallId))
          if (ran >= maxSteps)
            return {
              finished: {
                status: "blocked" as const,
                report:
                  "The saved steps used this task's browser-call budget. Inspect the current page before continuing."
              }
            }
          const worked = await runEffect(
            completion
              .runTool({
                role: "helper",
                usage: {
                  kind: "run",
                  run: {
                    ...modelUsage,
                    admit: (sampleId) =>
                      modelUsage.admit(sampleId).catch((cause: unknown) => {
                        refusedAdmission ??= { cause }
                        throw cause
                      })
                  }
                },
                system: WORKER_SYSTEM,
                user: brief,
                maxOutputTokens: 4_000,
                signal,
                result: {
                  schema: ResultSchema,
                  name: "finish",
                  displayName: "Browser task finished",
                  description: "End the task once: done, blocked or decide, with a short report."
                },
                steps: {
                  tools,
                  maxIterations: maxSteps + 1,
                  maxToolCalls: maxSteps + 1,
                  projectModelRequest: [keepRecentPages()]
                }
              })
              .pipe(
                Effect.catchTag("StructuredCompletionError", (error: StructuredCompletionError) =>
                  error.reason === STRUCTURED_COMPLETION_FAILURE.invalid_output ||
                  halted !== undefined ||
                  refusedAdmission !== undefined
                    ? Effect.succeed({
                        status: "blocked" as const,
                        report: `The worker stopped after ${ran} browser calls without finishing.`
                      })
                    : Effect.fail(
                        toolRefusal(
                          `${error.message}. Do the steps directly with browser_act.`,
                          "Worker unavailable"
                        )
                      )
                )
              ),
            ctx.signal
          )
          return { finished: worked }
        })().finally(() => {
          release()
          state.remember(input.tab_ref, callerView)
        })
        if (halted !== undefined) throw halted
        if (refusedAdmission !== undefined) throw refusedAdmission.cause
        if ("saved" in finished) return finished.saved
        const outcome = finished.finished
        return browserOutput(
          await withPageAfter(
            browser,
            ctx,
            {
              result: `Browser task ${outcome.status} after ${ran} browser calls.\n${outcome.report}`,
              preview: `Browser task ${outcome.status}`,
              data: { ...trail.data(), status: outcome.status }
            },
            { tabRef: input.tab_ref, after: undefined, navigates: false }
          )
        )
      }
    })
  ]
})
