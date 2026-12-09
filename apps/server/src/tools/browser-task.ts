import { randomBytes } from "node:crypto"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import {
  createTool,
  PauseRequested,
  ToolExecutionError,
  type ModelRequestProjection,
  type Tool
} from "@arden-hq/loop"
import { Effect, Predicate, Schema } from "effect"

import { BrowserProcedures } from "../browser/procedures/service.js"
import {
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
import { isJsonObject, type JsonObject } from "../persistence/json.js"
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
  atNodeRef,
  attachExistingPage,
  browserOutput,
  browserReadMeta,
  findBrowserTab,
  learningOption,
  ProfileRefSchema,
  readPage,
  reportedTab,
  tabInUse,
  TabRefSchema,
  webUrl,
  withPageAfter
} from "./browser-support.js"
import { refusalOf, typingRule } from "./browser-task-rules.js"
import { defineServerTool } from "./define.js"
import type { BrowserPageView, ServerRunContext } from "./run-context.js"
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
  'You carry out one browser goal on one tab for the agent that called you, through browser_open, browser_steps, browser_act, browser_snapshot, and browser_wait, then call finish once. The initial message already includes the current interactive page and its Snapshot ref when available: act on it right away without calling browser_snapshot first. Each browser_open, browser_act, and browser_steps result ends with the page after it and its new Snapshot ref; act on that next. Use browser_open to navigate this tab to another web URL when the goal needs another page. Use browser_snapshot(mode: "interactive") only when no initial page was provided, or to recover if a step reports a stale snapshot, missing ref, or unknown outcome. Use browser_snapshot(mode: "text") when reading page text is needed to accomplish the goal. On a page with two or more actions (such as a form), use browser_steps: every field, every answer, then the button, in one call built from that page. Use browser_act for a single action or when filling a saved secret. When signing in on a page that shows both the email or username field and the password field together, pass both target (the password field) and username_target (the email or username field) with secret in a single browser_act fill call to fill both saved credentials atomically. If there are other non-secret fields on the same page, ALWAYS fill them first before calling browser_act with secret: once a saved secret is typed on a page, Arden blocks further text typing on that page until it navigates. Type only the values you were given, exactly; never invent a name, an answer, or any other value. When a field needs a value you do not have, finish with decide and name the field. Stay on the goal: do not submit, pay, send, delete, or accept anything the goal does not say to. Stop at the point the goal names. If a call is refused because it needs the user\'s approval, or the page asks for a person (a captcha, a sign-in, a code), call finish immediately with blocked and name that step in one sentence. Do not repeat a failed action unchanged; if you cannot make progress, finish with blocked. If browser control belongs to the user (they took control), finish with blocked at once.'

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

type BlockedApprovalCall = {
  readonly name: string
  readonly args: JsonObject
  readonly reason: string
  readonly strippedRefs: boolean
}

type RefDescriber = (nodeRef: string) => string | undefined

const isApprovalRequiredRefusal = (cause: unknown): cause is Error =>
  cause instanceof Error && cause.message.includes("requires approval. Make this call directly")

const sanitizeTarget = (
  value: JsonObject,
  describe: RefDescriber | undefined
): { readonly value: JsonObject | undefined; readonly stripped: boolean } => {
  const rawNodeRef = value["node_ref"]
  if (typeof rawNodeRef !== "string") return { value, stripped: false }
  const { node_ref: _dropped, ...rest } = value
  const description = describe?.(atNodeRef(rawNodeRef))
  const sanitized: JsonObject = {
    ...rest,
    ...(description === undefined ? {} : { target_description: description })
  }
  return {
    value: Object.keys(sanitized).length === 0 ? undefined : sanitized,
    stripped: true
  }
}

const sanitizeBlockedArgs = (
  args: JsonObject,
  describe?: RefDescriber
): { readonly args: JsonObject; readonly strippedRefs: boolean } => {
  let strippedRefs = false
  const out: Record<string, Schema.Json> = {}
  for (const [key, value] of Object.entries(args)) {
    if (key === "snapshot_ref") continue
    if (key === "node_ref" && typeof value === "string") {
      strippedRefs = true
      const description = describe?.(atNodeRef(value))
      if (description !== undefined) out["target_description"] = description
      continue
    }
    if ((key === "target" || key === "username_target") && isJsonObject(value)) {
      const sanitized = sanitizeTarget(value, describe)
      if (sanitized.stripped) strippedRefs = true
      if (sanitized.value !== undefined) out[key] = sanitized.value
      continue
    }
    if (key === "steps" && Array.isArray(value)) {
      out[key] = value.map((step) => {
        if (!isJsonObject(step)) return step
        const sanitized = sanitizeBlockedArgs(step, describe)
        if (sanitized.strippedRefs) strippedRefs = true
        return sanitized.args
      })
      continue
    }
    out[key] = value
  }
  return { args: out, strippedRefs }
}

const approvalBlockedInstruction = (blocked: BlockedApprovalCall, hasPage: boolean): string => {
  if (!hasPage || blocked.name === BROWSER_TOOL.open)
    return "Make this call directly to open the page."
  if (blocked.strippedRefs)
    return "Make this call directly with the fresh Snapshot ref below, remapping targets to fresh @eN refs from that page (stale @eN refs were omitted)."
  return "Make this call directly with the fresh Snapshot ref below."
}

const formatApprovalBlockedReport = (blocked: BlockedApprovalCall, hasPage: boolean): string =>
  `${blocked.name} requires the user's approval. ${approvalBlockedInstruction(blocked, hasPage)}\nBlocked call: ${blocked.name}(${JSON.stringify(blocked.args)})`

type TaskState = {
  readonly tabRef: string
  readonly origin: string
  readonly hasSensitiveInputs: boolean
  readonly rule: ReturnType<typeof typingRule>
  readonly secrets: ReadonlyArray<string>
  readonly mint: (name: string, args: Schema.Json) => string
  readonly trail: ReturnType<typeof makeTrail>
  readonly halt: (cause: PauseRequested) => void
  readonly blockForApproval: (blocked: BlockedApprovalCall) => void
  readonly spend: (
    count: number
  ) =>
    | { readonly ok: true; readonly left: number; readonly total: number }
    | { readonly ok: false; readonly left: number }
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
  const snapshotTargets = ctx.run.browserObservations.latest(task.tabRef)?.targets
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
    const body = typeof content === "string" ? content : "Done."
    return `${body}\n\n[Browser task budget: ${spent.left} of ${spent.total} steps remaining.]`
  } catch (cause) {
    task.trail.set({
      ...entry,
      ...facts,
      status: "failed",
      preview: cause instanceof Error ? cause.message.slice(0, PREVIEW_CHARS) : null
    })
    if (cause instanceof PauseRequested) task.halt(cause)
    else if (isApprovalRequiredRefusal(cause)) {
      const sanitized = sanitizeBlockedArgs(args, (nodeRef) => snapshotTargets?.[nodeRef])
      task.blockForApproval({
        name,
        args: sanitized.args,
        reason: cause.message,
        strippedRefs: sanitized.strippedRefs
      })
    } else if (cause instanceof ToolExecutionError) {
      const budgetNote = `[Browser task budget: ${spent.left} of ${spent.total} steps remaining.]`
      throw new ToolExecutionError(`${cause.message}\n\n${budgetNote}`, {
        ...(cause.preview === undefined ? {} : { preview: cause.preview }),
        ...(cause.retryable === undefined ? {} : { retryable: cause.retryable }),
        ...(cause.host === undefined ? {} : { host: cause.host })
      })
    }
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
        const mint = nestedCallIds(
          ctx.toolCallId,
          `${NESTED_CALL_MARKERS[BROWSER_TASK_TOOL]}${randomBytes(4).toString("hex")}-`
        )
        const stop = new AbortController()
        let halted: PauseRequested | undefined
        let blockedApproval: BlockedApprovalCall | undefined
        let refusedAdmission: { readonly cause: unknown } | undefined
        const signal = AbortSignal.any([ctx.signal, stop.signal])
        const state = ctx.run.browserObservations
        const learning = await learningOption(procedures)
        const openAtStart = async (
          openArgs: JsonObject
        ): Promise<
          | {
              readonly ok: true
              readonly content: string
              readonly data: JsonObject | null
            }
          | { readonly ok: false; readonly blocked: BlockedApprovalCall }
        > => {
          const openCallId = `${ctx.toolCallId}${NESTED_CALL_MARKERS[BROWSER_TASK_TOOL]}start-open`
          const entry: ScriptProgressTool = {
            phase_id: null,
            tool_call_id: openCallId,
            name: BROWSER_TOOL.open,
            phase: null,
            status: "running",
            changes_state: ctx.run.codeMode.changesState(BROWSER_TOOL.open),
            args: trimmedArgs(openArgs),
            preview: null
          }
          trail.set(entry)
          let facts = {}
          try {
            const result = await ctx.run.codeMode.call({
              approvalContinuation: APPROVAL_CONTINUATION.caller,
              parent: { toolCallId: ctx.toolCallId, nesting: { kind: NESTING.task } },
              toolCallId: openCallId,
              name: BROWSER_TOOL.open,
              args: openArgs,
              signal: ctx.signal,
              detached: false,
              messages: ctx.messages,
              onSettled: (settled) => {
                facts = settled
              }
            })
            trail.set({ ...entry, ...facts, status: "completed", preview: resultPreview(result) })
            const content =
              Predicate.isObject(result) && typeof result.content === "string" ? result.content : ""
            const data =
              Predicate.isObject(result) && isJsonObject(result.data) ? result.data : null
            return { ok: true, content, data }
          } catch (cause) {
            trail.set({
              ...entry,
              ...facts,
              status: "failed",
              preview: cause instanceof Error ? cause.message.slice(0, PREVIEW_CHARS) : null
            })
            if (isApprovalRequiredRefusal(cause)) {
              const sanitized = sanitizeBlockedArgs(openArgs)
              return {
                ok: false,
                blocked: {
                  name: BROWSER_TOOL.open,
                  args: sanitized.args,
                  reason: cause.message,
                  strippedRefs: sanitized.strippedRefs
                }
              }
            }
            throw cause
          }
        }
        let tabRef: string | undefined
        let release: (() => void) | undefined
        let callerView: BrowserPageView | undefined
        let hasCallerView = false
        try {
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
            const opened = await openAtStart({
              url,
              disposition: BROWSER_DISPOSITION.new,
              ...(input.profile_ref === undefined ? {} : { profile_ref: input.profile_ref }),
              read: BROWSER_SNAPSHOT_MODE.interactive
            })
            if (!opened.ok) {
              const report = formatApprovalBlockedReport(opened.blocked, false)
              return browserOutput({
                result: `Browser task blocked after 0 browser calls.\n${report}`,
                preview: "Browser task blocked",
                data: {
                  ...trail.data(),
                  status: "blocked",
                  blocked_call: {
                    name: opened.blocked.name,
                    args: opened.blocked.args
                  }
                }
              })
            }
            const openedInfo = reportedTab(opened.data) ?? reportedTab(opened.data?.["page"])
            if (openedInfo?.tab_ref === undefined)
              throw toolRefusal(
                "Arden opened the page but could not identify the new tab. Call browser_tabs and retry.",
                "Tab unknown"
              )
            tabRef = openedInfo.tab_ref
            state.opened(tabRef)
            release = state.lease(tabRef, ctx.toolCallId)
            if (release === undefined) throw tabInUse()
            const finalUrl = openedInfo.url ?? url
            const origin = webUrl(finalUrl)?.origin ?? webUrl(url)?.origin
            if (origin === undefined)
              throw toolRefusal(
                "Arden cannot tell which site this tab is on. Open the page first, then hand over the task.",
                "Site unknown"
              )
            const latestAfterOpen = state.latest(tabRef)
            tab = {
              url: finalUrl,
              origin,
              profile: openedInfo.profile_ref ?? input.profile_ref ?? "default",
              revision: openedInfo.revision ?? latestAfterOpen?.revision ?? 0
            }
            openedPageText =
              latestAfterOpen?.text ?? (opened.content.length > 0 ? opened.content : undefined)
          } else {
            tabRef = input.tab_ref
            release = state.lease(tabRef, ctx.toolCallId)
            if (release === undefined) throw tabInUse()
            if (input.url !== undefined) {
              const navigated = await openAtStart({
                url: input.url,
                disposition: BROWSER_DISPOSITION.current,
                tab_ref: tabRef,
                read: BROWSER_SNAPSHOT_MODE.interactive
              })
              if (!navigated.ok) {
                blockedApproval = navigated.blocked
              } else {
                const finalTab =
                  reportedTab(navigated.data) ?? reportedTab(navigated.data?.["page"])
                const finalUrl = finalTab?.url ?? input.url
                const origin = webUrl(finalUrl)?.origin ?? webUrl(input.url)?.origin
                if (origin === undefined)
                  throw toolRefusal(
                    "Arden cannot tell which site this tab is on. Open the page first, then hand over the task.",
                    "Site unknown"
                  )
                const latestAfterNav = state.latest(tabRef)
                tab = {
                  url: finalUrl,
                  origin,
                  profile: finalTab?.profile_ref ?? input.profile_ref ?? "default",
                  revision: finalTab?.revision ?? latestAfterNav?.revision ?? 0
                }
                openedPageText =
                  latestAfterNav?.text ??
                  (navigated.content.length > 0 ? navigated.content : undefined)
              }
            } else {
              const found = await findBrowserTab(browser, ctx, tabRef, ctx.signal)
              if (found === undefined)
                throw toolRefusal(
                  "Arden cannot tell which site this tab is on. Open the page first, then hand over the task.",
                  "Site unknown"
                )
              tab = found
            }
          }
          const activeTabRef = tabRef
          callerView = state.view(activeTabRef)
          hasCallerView = true
          const maxSteps = input.max_steps ?? DEFAULT_STEPS
          let ran = 0
          let finished: typeof ResultSchema.Type
          if (blockedApproval !== undefined) {
            finished = {
              status: "blocked",
              report: formatApprovalBlockedReport(blockedApproval, true)
            }
          } else {
            const activeTab = tab
            if (activeTab === undefined)
              throw toolRefusal(
                "Arden cannot tell which site this tab is on. Open the page first, then hand over the task.",
                "Site unknown"
              )
            const brief = [
              `Tab: ${activeTabRef}`,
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
            const task: TaskState = {
              spend: (count) => {
                if (ran + count > maxSteps) return { ok: false, left: Math.max(0, maxSteps - ran) }
                ran += count
                return { ok: true, left: maxSteps - ran, total: maxSteps }
              },
              tabRef: activeTabRef,
              origin: activeTab.origin,
              hasSensitiveInputs,
              rule: typingRule(brief, input.values ?? ""),
              secrets: input.secrets ?? [],
              mint,
              trail,
              signal,
              halt: (cause) => {
                halted ??= cause
                stop.abort(cause)
              },
              blockForApproval: (blocked) => {
                blockedApproval ??= blocked
                stop.abort(new Error(blocked.reason))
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
                "One action built from the latest page and its Snapshot ref; returns the page after it. Use for a single action or when filling a saved secret (pair target and username_target with secret to fill both credentials atomically).",
                ActParametersSchema
              ),
              bound(
                BROWSER_TOOL.snapshot,
                "Read the tab: interactive (refs and a Snapshot ref) when recovering from a stale or failed step or when no initial page was shown, or text when reading page text is needed for the goal.",
                SnapshotParametersSchema
              ),
              bound(
                BROWSER_TOOL.wait,
                "Wait for one condition, then read again.",
                WaitParametersSchema
              )
            ]
            const saved = await procedures.tryRun(
              {
                tab: activeTabRef,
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
            if (saved !== undefined) return saved
            ran += await runEffect(procedures.spent(ctx.run.runId, ctx.toolCallId))
            if (ran >= maxSteps) {
              finished = {
                status: "blocked",
                report:
                  "The saved steps used this task's browser-call budget. Inspect the current page before continuing."
              }
            } else {
              const existing = state.latest(activeTabRef)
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
                        tabRef: activeTabRef,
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
              const remaining = Math.max(0, maxSteps - ran)
              const budgetLine = `Browser call budget: ${remaining} of ${maxSteps} steps remaining.`
              const workerUser =
                initialPageText === undefined
                  ? `${brief}\n\n${budgetLine}`
                  : `${brief}\n\n${budgetLine}\n\nCurrent page:\n${initialPageText}`
              finished = await runEffect(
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
                      description:
                        "End the task once: done, blocked or decide, with a short report."
                    },
                    steps: {
                      tools,
                      maxIterations: remaining + 1,
                      maxToolCalls: remaining + 1,
                      projectModelRequest: [keepRecentPages()]
                    }
                  })
                  .pipe(
                    Effect.catchTag(
                      "StructuredCompletionError",
                      (error: StructuredCompletionError) => {
                        if (
                          error.reason === STRUCTURED_COMPLETION_FAILURE.invalid_output ||
                          halted !== undefined ||
                          blockedApproval !== undefined ||
                          refusedAdmission !== undefined
                        ) {
                          const report =
                            blockedApproval === undefined
                              ? `The worker stopped after ${ran} browser calls without finishing.`
                              : formatApprovalBlockedReport(blockedApproval, true)
                          return Effect.succeed({ status: "blocked" as const, report })
                        }
                        return Effect.fail(
                          toolRefusal(
                            `${error.message}. Do the steps directly with browser_steps or browser_act.`,
                            "Worker unavailable"
                          )
                        )
                      }
                    )
                  ),
                ctx.signal
              )
            }
          }
          if (halted !== undefined) throw halted
          if (refusedAdmission !== undefined) throw refusedAdmission.cause
          const outcome =
            blockedApproval === undefined
              ? finished
              : {
                  status: "blocked" as const,
                  report: formatApprovalBlockedReport(blockedApproval, true)
                }
          const base = {
            result: `Browser task ${outcome.status} after ${ran} browser calls (Tab: ${activeTabRef}).\n${outcome.report}`,
            preview: `Browser task ${outcome.status}`,
            data: {
              ...trail.data(),
              status: outcome.status,
              tab_ref: activeTabRef,
              ...(blockedApproval === undefined
                ? {}
                : {
                    blocked_call: {
                      name: blockedApproval.name,
                      args: blockedApproval.args
                    }
                  })
            }
          }
          state.remember(activeTabRef, callerView)
          const latest = state.latest(activeTabRef)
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
              tabRef: activeTabRef,
              after: undefined,
              navigates: false,
              captureLearning: learning.captureLearning
            })
          )
        } finally {
          if (tabRef !== undefined && hasCallerView) state.remember(tabRef, callerView)
          release?.()
        }
      }
    })
  ]
})
