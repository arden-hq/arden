import { randomBytes } from "node:crypto"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { createTool, PauseRequested, type ModelRequestProjection, type Tool } from "@arden-hq/loop"
import { Effect, Predicate, Schema } from "effect"

import { BrowserProcedures } from "../browser/procedures/service.js"
import {
  BROWSER_AFTER_SETTLE,
  BROWSER_DISPOSITION,
  BROWSER_SNAPSHOT_MODE,
  BROWSER_TOOL,
  BrowserClient
} from "../browser/service.js"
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
  StepsParametersSchema,
  WaitParametersSchema
} from "./browser-parameters.js"
import {
  attachExistingPage,
  browserOutput,
  browserReadMeta,
  findBrowserTab,
  learningOption,
  ProfileRefSchema,
  readPage,
  reportedTab,
  runBrowserForRun,
  tabInUse,
  TabRefSchema,
  webUrl,
  withPageAfter,
  withPageRead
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
  'You carry out one browser goal on one tab for the agent that called you, through browser_open, browser_steps, browser_act, browser_snapshot, and browser_wait, then call finish once. The initial message already includes the current interactive page and its Snapshot ref when available: act on it right away without calling browser_snapshot first. Each browser_open, browser_act, and browser_steps result ends with the page after it and its new Snapshot ref; act on that next. Use browser_open to navigate this tab to another web URL when the goal needs another page. Use browser_snapshot(mode: "interactive") only when no initial page was provided, or to recover if a step reports a stale snapshot, missing ref, or unknown outcome. Use browser_snapshot(mode: "text") when reading page text is needed to accomplish the goal. On a page with two or more actions (such as a form), use browser_steps: every field, every answer, then the button, in one call built from that page. Use browser_act for a single action or when filling a saved secret. When signing in or filling a form that has both non-secret fields (such as email or username) and a saved secret, ALWAYS fill every non-secret field first before calling browser_act with secret: once a saved secret is typed on a page, Arden blocks further text typing on that page until it navigates. Type only the values you were given, exactly; never invent a name, an answer, or any other value. When a field needs a value you do not have, finish with decide and name the field. Stay on the goal: do not submit, pay, send, delete, or accept anything the goal does not say to. Stop at the point the goal names. If a call is refused because it needs the user\'s approval, or the page asks for a person (a captcha, a sign-in, a code), call finish immediately with blocked and name that step in one sentence. If an action fails twice, finish with blocked. Do not repeat a failed action unchanged. If browser control belongs to the user (they took control), finish with blocked at once.'

const ParametersSchema = Schema.Struct({
  tab_ref: opt(
    TabRefSchema.annotate({
      description:
        "Existing tab from browser_tabs or browser_open. Omit if url is provided to open a new tab."
    })
  ),
  url: optStr(
    "HTTP(S) URL to open in a new tab (when tab_ref is omitted) or navigate tab_ref to before starting.",
    1,
    4_096
  ),
  profile_ref: optDesc(
    ProfileRefSchema,
    "Profile for a new tab opened from url. Defaults to default; ignored when tab_ref is set."
  ),
  goal: Schema.Trimmed.check(Schema.isMinLength(1), Schema.isMaxLength(4_000)).annotate({
    description:
      'What to do in the browser, in plain words, and where to stop: "Open the linked thread, read the replies, and summarize them" or "Fill the application form and stop before Submit."'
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
}).check(
  Schema.makeFilter((input) => {
    const issues: Array<Schema.FilterIssue> = []
    if (input.tab_ref === undefined && input.url === undefined)
      issues.push({ path: [], issue: "provide either tab_ref or url" })
    if (input.url !== undefined && webUrl(input.url) === undefined)
      issues.push({ path: ["url"], issue: "must be an HTTP or HTTPS URL" })
    return issues
  })
)

const WorkerOpenParametersSchema = Schema.Struct({
  tab_ref: TabRefSchema.annotate({
    description: "The leased tab ref for this task."
  }),
  url: strField("HTTP(S) URL to navigate this tab to (1-4,096 characters).", 1, 4_096),
  read: optDesc(
    Schema.Literals([BROWSER_SNAPSHOT_MODE.interactive, BROWSER_SNAPSHOT_MODE.text] as const),
    "Page view returned after loading. Defaults to interactive."
  )
}).check(
  Schema.makeFilter((input) =>
    webUrl(input.url) === undefined
      ? [{ path: ["url"], issue: "must be an HTTP or HTTPS URL" }]
      : []
  )
)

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

type WorkerSchema = Schema.ConstraintDecoder<{ readonly tab_ref: string }>
type TaskCtx = {
  readonly run: ServerRunContext
  readonly signal: AbortSignal
  readonly toolCallId: string
  readonly messages: Parameters<ServerRunContext["codeMode"]["call"]>[0]["messages"]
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
  readonly hasSensitiveInputs: boolean
  readonly rule: ReturnType<typeof typingRule>
  readonly secrets: ReadonlyArray<string>
  readonly mint: (name: string, args: Schema.Json) => string
  readonly trail: ReturnType<typeof makeTrail>
  readonly halt: (cause: PauseRequested) => void
  readonly spend: (
    count: number
  ) => { readonly ok: true } | { readonly ok: false; readonly left: number }
  readonly signal: AbortSignal
}

const nestedArgs = (name: string, rawArgs: JsonObject): JsonObject => {
  if (name === BROWSER_TOOL.open)
    return {
      ...rawArgs,
      disposition: BROWSER_DISPOSITION.current,
      read: rawArgs["read"] ?? BROWSER_SNAPSHOT_MODE.interactive
    }
  if (name === BROWSER_TOOL.snapshot && rawArgs["max_chars"] === undefined)
    return { ...rawArgs, max_chars: WORKER_PAGE_CHARS }
  if (
    (name === BROWSER_TOOL.act || name === BROWSER_TOOL.steps) &&
    rawArgs["snapshot"] === undefined
  )
    return { ...rawArgs, snapshot: { max_chars: WORKER_PAGE_CHARS } }
  return rawArgs
}

const runNested = async (
  ctx: TaskCtx,
  task: TaskState,
  name: string,
  given: { readonly tab_ref: string }
): Promise<string> => {
  const refusal = refusalOf({ ...given }, task, (nodeRef) =>
    ctx.run.browserObservations.describe(task.tabRef, nodeRef)
  )
  const rawArgs = jsonArguments({ ...given })
  const args = nestedArgs(name, rawArgs)
  const toolCallId = task.mint(name, args)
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
  const cost =
    name === BROWSER_TOOL.steps && Array.isArray(rawArgs["steps"])
      ? Math.max(1, rawArgs["steps"].length)
      : 1
  const spent = task.spend(cost)
  if (!spent.ok) {
    const message =
      spent.left <= 0
        ? "This task has used all its browser calls; finish now with what the page shows."
        : `Only ${spent.left} browser calls remain in this task; send fewer steps or finish now.`
    throw toolRefusal(message, "No browser calls left")
  }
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
      summary: "Hands a browsing, research, or multi-page browser goal to the Background model.",
      discovery: { group: "web_browser_tasks" },
      description:
        "Hand a browsing, web research, or multi-page goal to the faster Background worker model: opening a URL to explore and summarize, following links across pages, multi-screen forms, paging through results, or search-and-inspect loops. Pass url directly to open a new tab (or navigate tab_ref), or pass tab_ref for an existing tab. For quick actions on an already-open single page, use browser_steps directly. It runs the steps itself (each call passes the same approval gate and is recorded) and returns done, blocked, or decide with a short report and the current page with a Snapshot ref. Give every value it must type in values (it types nothing else). Matching saved browser procedures run first. Each step keeps its normal approval and recovery path.",
      parameters: Schema.toStandardSchemaV1(ParametersSchema),
      metadata: browserReadMeta({
        action: "execute",
        code_mode: false,
        foreground_budget_ms: 60_000,
        display_name: "Browser task",
        approval_preview: "Let the Background model run these browser steps.",
        destructive: false,
        idempotent: false
      }),
      execute: async (input, ctx) => {
        const modelUsage = ctx.run.modelUsage
        if (modelUsage === undefined)
          throw toolRefusal(
            "A browser task runs only inside a chat run. Do the steps directly with browser_steps or browser_act.",
            "Worker unavailable"
          )
        const trail = makeTrail(ctx, `Browser task: ${input.goal.slice(0, 60)}`)
        const stop = new AbortController()
        let halted: PauseRequested | undefined
        let refusedAdmission: { readonly cause: unknown } | undefined
        const signal = AbortSignal.any([ctx.signal, stop.signal])
        const state = ctx.run.browserObservations
        const learning = await learningOption(procedures)
        let tabRef: string
        let release: (() => void) | undefined
        let tab:
          | {
              readonly url: string
              readonly origin: string
              readonly profile: string
              readonly revision: number
            }
          | undefined
        let openedPageText: string | undefined
        if (input.tab_ref === undefined) {
          const url = input.url
          if (url === undefined)
            throw toolRefusal("Provide either tab_ref or url for browser_task.", "Target missing")
          const openedRaw = await runBrowserForRun(
            browser,
            ctx,
            {
              type: "open",
              url,
              disposition: BROWSER_DISPOSITION.new,
              profileRef: input.profile_ref ?? "default",
              after: {
                mode: BROWSER_SNAPSHOT_MODE.interactive,
                maxChars: WORKER_PAGE_CHARS,
                settle: BROWSER_AFTER_SETTLE.load
              },
              ...learning
            },
            ctx.signal
          )
          const openedInfo = reportedTab(openedRaw.data)
          if (openedInfo?.tab_ref === undefined)
            throw toolRefusal(
              "Arden opened the page but could not identify the new tab. Call browser_tabs and retry.",
              "Tab unknown"
            )
          tabRef = openedInfo.tab_ref
          state.opened(tabRef)
          release = state.lease(tabRef, ctx.toolCallId)
          if (release === undefined) throw tabInUse()
          const opened = await withPageRead(browser, ctx, openedRaw, {
            tabRef,
            read: BROWSER_SNAPSHOT_MODE.interactive,
            captureLearning: learning.captureLearning
          })
          const finalTab = reportedTab(opened.data) ?? openedInfo
          const finalUrl = finalTab.url ?? url
          const origin = webUrl(finalUrl)?.origin ?? webUrl(url)?.origin
          if (origin === undefined) {
            release()
            throw toolRefusal(
              "Arden cannot tell which site this tab is on. Open the page first, then hand over the task.",
              "Site unknown"
            )
          }
          tab = {
            url: finalUrl,
            origin,
            profile: finalTab.profile_ref ?? input.profile_ref ?? "default",
            revision: finalTab.revision ?? 0
          }
          openedPageText = state.latest(tabRef)?.text ?? opened.result
        } else {
          tabRef = input.tab_ref
          release = state.lease(tabRef, ctx.toolCallId)
          if (release === undefined) throw tabInUse()
          if (input.url !== undefined) {
            const navigatedRaw = await runBrowserForRun(
              browser,
              ctx,
              {
                type: "open",
                url: input.url,
                disposition: BROWSER_DISPOSITION.current,
                tabRef,
                profileRef: input.profile_ref ?? "default",
                after: {
                  mode: BROWSER_SNAPSHOT_MODE.interactive,
                  maxChars: WORKER_PAGE_CHARS,
                  settle: BROWSER_AFTER_SETTLE.load
                },
                ...learning
              },
              ctx.signal
            ).catch((cause: unknown) => {
              release?.()
              throw cause
            })
            const navigated = await withPageRead(browser, ctx, navigatedRaw, {
              tabRef,
              read: BROWSER_SNAPSHOT_MODE.interactive,
              captureLearning: learning.captureLearning
            }).catch((cause: unknown) => {
              release?.()
              throw cause
            })
            const finalTab = reportedTab(navigated.data)
            const finalUrl = finalTab?.url ?? input.url
            const origin = webUrl(finalUrl)?.origin ?? webUrl(input.url)?.origin
            if (origin === undefined) {
              release()
              throw toolRefusal(
                "Arden cannot tell which site this tab is on. Open the page first, then hand over the task.",
                "Site unknown"
              )
            }
            tab = {
              url: finalUrl,
              origin,
              profile: finalTab?.profile_ref ?? input.profile_ref ?? "default",
              revision: finalTab?.revision ?? 0
            }
            openedPageText = state.latest(tabRef)?.text ?? navigated.result
          } else {
            const found = await findBrowserTab(browser, ctx, tabRef, ctx.signal).catch(
              (cause: unknown) => {
                release?.()
                throw cause
              }
            )
            if (found === undefined) {
              release()
              throw toolRefusal(
                "Arden cannot tell which site this tab is on. Open the page first, then hand over the task.",
                "Site unknown"
              )
            }
            tab = found
          }
        }
        const activeTab = tab
        const callerView = state.view(tabRef)
        const brief = [
          `Tab: ${tabRef}`,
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
        const hasSensitiveInputs =
          (input.values !== undefined && input.values.trim() !== "") ||
          (input.secrets !== undefined && input.secrets.length > 0)
        const maxSteps = input.max_steps ?? DEFAULT_STEPS
        let ran = 0
        const task: TaskState = {
          spend: (count) => {
            if (ran + count > maxSteps) return { ok: false, left: Math.max(0, maxSteps - ran) }
            ran += count
            return { ok: true }
          },
          tabRef,
          origin: activeTab.origin,
          hasSensitiveInputs,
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
            BROWSER_TOOL.open,
            "Navigate this leased tab to an HTTP(S) URL and return its page (defaults to interactive with a fresh Snapshot ref, or set read: 'text' for reading only).",
            WorkerOpenParametersSchema
          ),
          bound(
            BROWSER_TOOL.steps,
            "Run 1 to 20 actions in order on the current page in one call: fill fields, choose answers, then press the button, all built from the latest page and its Snapshot ref. Stops on navigation, detached target, or failure, and returns the fresh page and Snapshot ref.",
            StepsParametersSchema
          ),
          bound(
            BROWSER_TOOL.act,
            "One action built from the latest page and its Snapshot ref; returns the page after it. Use for a single action or when filling a saved secret.",
            ActParametersSchema
          ),
          bound(
            BROWSER_TOOL.snapshot,
            "Read the tab: interactive (refs and a Snapshot ref) when recovering from a stale or failed step or when no initial page was shown, or text when reading page text is needed for the goal.",
            SnapshotParametersSchema
          ),
          bound(BROWSER_TOOL.wait, "Wait for one condition, then read again.", WaitParametersSchema)
        ]
        const finished = await (async () => {
          const saved = await procedures.tryRun(
            {
              tab: tabRef,
              url: activeTab.url,
              origin: activeTab.origin,
              profile: activeTab.profile,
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
          const existing = state.latest(tabRef)
          let initialPageText = openedPageText
          if (initialPageText === undefined) {
            if (
              existing?.text !== undefined &&
              existing.url === activeTab.url &&
              existing.revision === activeTab.revision &&
              existing.scoped !== true &&
              existing.text.length <= WORKER_PAGE_CHARS
            ) {
              initialPageText = existing.text
            } else {
              initialPageText = (
                await readPage(
                  browser,
                  ctx,
                  {
                    tabRef,
                    mode: "interactive",
                    maxChars: WORKER_PAGE_CHARS
                  },
                  { captureLearning: learning.captureLearning }
                ).catch((cause: unknown) => {
                  if (ctx.signal.aborted) throw cause
                  return undefined
                })
              )?.result
            }
          }
          const workerUser =
            initialPageText === undefined ? brief : `${brief}\n\nCurrent page:\n${initialPageText}`
          const worked = await runEffect(
            completion
              .runTool({
                role: "background",
                cacheScope: `browser-task:${ctx.run.sessionId}`,
                maxReasoningEffort: "low",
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
                user: workerUser,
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
                          `${error.message}. Do the steps directly with browser_steps or browser_act.`,
                          "Worker unavailable"
                        )
                      )
                )
              ),
            ctx.signal
          )
          return { finished: worked }
        })().finally(() => {
          release?.()
          state.remember(tabRef, callerView)
        })
        if (halted !== undefined) throw halted
        if (refusedAdmission !== undefined) throw refusedAdmission.cause
        if ("saved" in finished) return finished.saved
        const outcome = finished.finished
        const base = {
          result: `Browser task ${outcome.status} after ${ran} browser calls (Tab: ${tabRef}).\n${outcome.report}`,
          preview: `Browser task ${outcome.status}`,
          data: { ...trail.data(), status: outcome.status, tab_ref: tabRef }
        }
        const latest = state.latest(tabRef)
        if (latest?.text !== undefined && latest.truncated !== true && latest.scoped !== true) {
          return browserOutput(
            attachExistingPage(ctx, base, {
              result: latest.text,
              preview: base.preview,
              ...(latest.data === undefined ? {} : { data: latest.data })
            })
          )
        }
        return browserOutput(
          await withPageAfter(browser, ctx, base, {
            tabRef,
            after: undefined,
            navigates: false,
            captureLearning: learning.captureLearning
          })
        )
      }
    })
  ]
})
