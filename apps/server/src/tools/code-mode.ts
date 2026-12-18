import type { JsonObject, ToolContext } from "@arden-hq/loop"
import { WORKFLOW_STATUS } from "@arden-hq/protocol/workflows"
import { countOf } from "@arden-hq/std/count"
import { errorMessage } from "@arden-hq/std/errors"
import { after } from "@arden-hq/std/timer"
import { Effect, Option, Schema } from "effect"

import { ScriptJournal } from "../persistence/scripts/journal.js"
import { SavedScriptStore, type SavedScriptDetail } from "../persistence/scripts/saved-store.js"
import { ScriptStore, type ScriptRecord } from "../persistence/scripts/store.js"
import { SessionQueries } from "../persistence/sessions/queries.js"
import { CODE_MODE_TOOL, NESTING } from "../persistence/tools/tool-roles.js"
import { scriptResultText } from "../persistence/workflows/script-identity.js"
import { currentMillis, ServerClock, systemClock, type WallClock } from "../runtime/clock.js"
import { ScriptDurability } from "../persistence/scripts/durable.js"
import { makeDurableHost, scriptEventReach } from "../workflows/durable-host.js"
import { scriptReference } from "../workflows/identity.js"
import { validateQuickJsAsyncBody } from "../workflows/runtime/code-mode-runtime.js"
import type { ScriptAgentObserver, ScriptAgentRequest } from "../workflows/runtime/contract.js"
import { formatLogSection } from "../workflows/runtime/log-collector.js"
import { SCRIPT_PROGRESS_STATUS } from "../workflows/runtime/nested-trace.js"
import {
  renderScriptDeliverables,
  SCRIPT_OUTCOME_STATUS,
  scriptChangeNote,
  type ScriptOutcome,
  type ScriptProgress
} from "../workflows/runtime/script-outcome.js"
import { executeScript } from "../workflows/runtime/script-runtime.js"
import { journaledDecisions, makeDeciderLedger } from "../workflows/runtime/script-rlm.js"
import { type SessionScratchStore } from "../workflows/runtime/session-scratch.js"
import {
  allowedToolFilter,
  createRunStateLedger,
  createSharedLaunchBudget,
  flushStateLedgerOnOutcome,
  guardAgentCaller,
  loadSavedScriptDetail,
  makeSubScriptRunner,
  recordSavedScriptOutcome
} from "../workflows/saved-script-exec.js"
import type { AdoptedScript } from "../workflows/script-attempt.js"
import {
  detachedScriptData,
  ScriptRunner,
  type ScriptProgressSnapshot
} from "../workflows/script-runner.js"
import { defineServerTool, type ServerTool } from "./define.js"
import type { ServerRunContext } from "./run-context.js"
import { toolFault, toolRefusal } from "./tool-failure.js"
import { checkAgentTools } from "./spawn-agent.js"
import { optDesc, optInt, readToolMeta, runEffect } from "./tool-kit.js"

export interface CodeModeServices {
  readonly store: ScriptStore["Service"]
  readonly runner: ScriptRunner["Service"]
  readonly sessions: SessionQueries["Service"]
  readonly savedScripts?: SavedScriptStore["Service"]
  readonly journal?: ScriptJournal["Service"]
  readonly scratch?: SessionScratchStore
  readonly durability?: ScriptDurability["Service"]
  readonly clock?: WallClock
}

const ParametersSchema = Schema.Struct({
  code: optDesc(
    Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(80_000)),
    "Deterministic JavaScript or TypeScript async-function body (1-80,000 characters). Provide either code or script, not both. Injected APIs: arden.<namespace>.<fn>(args), tools.call, tools.<name>(args), tools.search, tools.list, tools.describe, agent, parallel, pipeline, phase, log, console, blob, deliver, decider, deciderBatch, ctx, Date (fixed to script start time), args, budget, now, sleepUntil, waitForEvent, continueAsNew, scratch (in inline scripts), state (inside saved scripts), and scripts.run; return a JSON-safe value. Name parallel branches with an object keyed by what each covers."
  ),
  script: optDesc(
    Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(80)),
    "Saved script slug or pinned revision (for example 'job-radar' or 'job-radar@v2') from script_search or script_save. Provide either script or code, not both."
  ),
  args: optDesc(
    Schema.Record(Schema.String, Schema.Json),
    "JSON values exposed through the top-level-frozen args object. Defaults to an empty object."
  ),
  max_agents: optInt(
    "Total child-agent launch budget, not concurrency (1-1,000). Defaults to 100. Read budget.spent() and budget.remaining() inside code.",
    1,
    1_000
  )
})

type Agent = (request: ScriptAgentRequest, observer: ScriptAgentObserver) => Promise<Schema.Json>
type DetachReason = "agent" | "budget" | "wait"
type Settled =
  | { readonly kind: "settled"; readonly outcome: ScriptOutcome }
  | { readonly kind: "detach"; readonly reason: DetachReason }

const withoutCallFacts = ({
  source_refs: _sources,
  change_evidence: _changes,
  ...tool
}: ScriptProgress["tools"][number]) => tool

const inlineResult = (outcome: ScriptOutcome) => {
  const formattedLogs = formatLogSection(outcome.logs)
  if (outcome.status === SCRIPT_OUTCOME_STATUS.failed) {
    const message =
      formattedLogs === undefined
        ? outcome.error.message
        : `${outcome.error.message}\n\nLogs:\n${formattedLogs}`
    throw toolRefusal(message, "Code Mode failed")
  }
  const json = JSON.stringify(outcome.value, null, 2)
  const delivered = renderScriptDeliverables(outcome.deliverables)
  const value = [
    json,
    delivered,
    formattedLogs === undefined ? undefined : `Logs:\n${formattedLogs}`
  ]
    .filter((part) => part !== undefined)
    .join("\n\n")
  return {
    result: scriptResultText({
      value,
      error: null,
      changeNote: scriptChangeNote(outcome.tools)
    }),
    preview: countOf(outcome.calls.length, "nested call"),
    data: {
      value: outcome.value,
      calls: outcome.calls,
      kind: "code_mode",
      phase_entries: [...outcome.phase_entries],
      phases: [...outcome.phases],
      tools: outcome.tools.map(withoutCallFacts),
      agents: [],
      logs: [...outcome.logs],
      deliverables: outcome.deliverables.map((deliverable) => ({ ...deliverable }))
    }
  }
}

const startScript = async (
  services: CodeModeServices,
  ctx: ToolContext<ServerRunContext>,
  adopted: AdoptedScript,
  progress: ScriptProgressSnapshot,
  savedScriptRef?: string
): Promise<ScriptRecord> => {
  const session = await runEffect(services.sessions.loadHistoryHeader(ctx.run.sessionId)).catch(
    () => null
  )
  if (session === null)
    throw toolFault("The script's chat could not be resolved", "Script unavailable")
  const record = await runEffect(
    services.store.create({
      ref: scriptReference({ originRunId: ctx.run.runId, originToolCallId: ctx.toolCallId }),
      originSessionRef: session.publicRef,
      originRunId: ctx.run.runId,
      originToolCallId: ctx.toolCallId,
      profileHash: ctx.run.scriptHost.executionProfile.hash,
      ...(savedScriptRef === undefined ? {} : { savedScriptRef })
    })
  ).catch((cause: unknown) => {
    throw toolFault(errorMessage(cause, "The script could not be stored"), "Script unavailable")
  })
  await runEffect(
    services.runner.start({
      record,
      binding: { run: ctx.run, host: ctx.run.scriptHost },
      adopted,
      progress
    })
  )
  return record
}

const detachWords = (reason: DetachReason): string => {
  switch (reason) {
    case "agent":
      return "its first agent started"
    case "budget":
      return "it passed 10 seconds of work"
    case "wait":
      return "it is waiting and resumes on its own"
  }
}

export const nestedContext = (
  ctx: ToolContext<ServerRunContext>,
  toolCallId: string
): ToolContext<ServerRunContext> => {
  ctx.run.browserObservations.nest(toolCallId, ctx.toolCallId)
  return { ...ctx, toolCallId }
}

export const CODE_MODE_REACH = { chat: "chat", browserTab: "browser_tab" } as const
type CodeModeReach = (typeof CODE_MODE_REACH)[keyof typeof CODE_MODE_REACH]

export const executeCodeMode = async (
  input: typeof ParametersSchema.Type,
  ctx: ToolContext<ServerRunContext>,
  services: CodeModeServices,
  options: { readonly lifecycle?: "caller"; readonly reach?: CodeModeReach } = {}
): Promise<{ readonly result: string; readonly preview: string; readonly data: JsonObject }> => {
  const readOnly = ctx.run.codeMode.readOnly === true
  const tabOnly = options.reach === CODE_MODE_REACH.browserTab
  if (readOnly && input.script !== undefined)
    throw toolRefusal("Research Code Mode runs inline scripts only", "Saved scripts unavailable")
  const hasCode = input.code !== undefined
  const hasScript = input.script !== undefined
  if (hasCode === hasScript) {
    throw toolRefusal(
      "Provide either code (inline JavaScript) or script (a saved script slug), not both.",
      "Invalid input"
    )
  }
  if (input.code !== undefined) {
    const syntaxError = await validateQuickJsAsyncBody(input.code)
    if (syntaxError !== undefined) {
      throw toolRefusal(`JavaScript syntax error: ${syntaxError}`, "Syntax error")
    }
  }

  const header = await runEffect(
    services.sessions.loadHistoryHeader(ctx.run.sessionId),
    ctx.signal
  ).catch(() => null)
  const spaceScope = { spaceId: header?.spaceId ?? null }

  let loadedTopScript: SavedScriptDetail | undefined
  if (input.script !== undefined) {
    if (services.savedScripts === undefined) {
      throw toolFault("Saved scripts are not available in this server", "Scripts unavailable")
    }
    loadedTopScript = await loadSavedScriptDetail(
      services.savedScripts,
      input.script,
      ctx.signal,
      spaceScope
    )
  }

  const codeToRun = loadedTopScript !== undefined ? loadedTopScript.code : (input.code ?? "")
  const topAllowedTools =
    loadedTopScript === undefined
      ? undefined
      : allowedToolFilter(loadedTopScript.allowedTools, undefined)
  const topCallStack: ReadonlyArray<string> =
    loadedTopScript === undefined ? [] : [loadedTopScript.slug]

  const script = new AbortController()
  const stopWithTurn = (): void => script.abort(ctx.signal.reason)
  if (ctx.signal.aborted) stopWithTurn()
  else ctx.signal.addEventListener("abort", stopWithTurn, { once: true })

  let detached = false
  let requestDetach: (reason: DetachReason) => void = () => undefined
  const detach = new Promise<DetachReason>((resolve) => {
    requestDetach = resolve
  })
  let attachAgent: (agent: Agent) => void = () => undefined
  const attached = new Promise<Agent>((resolve) => {
    attachAgent = resolve
  })
  let reported: ScriptProgress = { phases: [], agents: [], tools: [], decisions: [] }
  let progressSink = (progress: ScriptProgress): void => {
    const done = progress.tools.filter((t) => t.status !== SCRIPT_PROGRESS_STATUS.running).length
    void ctx.run
      .emitToolProgress({
        toolCallId: ctx.toolCallId,
        message: progress.phases.at(-1) ?? `${done}/${progress.tools.length} calls done`,
        data: {
          kind: "code_mode",
          phase_entries: [...(progress.phase_entries ?? [])],
          phases: [...progress.phases],
          agents: progress.agents.map((a) => ({ ...a })),
          tools: progress.tools.map((t) => ({ ...t })),
          logs: []
        }
      })
      .catch(() => undefined)
  }

  const makeToolCaller =
    (allowed: ReadonlySet<string> | undefined, ownerLabel: string | undefined) =>
    (request: {
      readonly onResolved: (toolCallId: string) => void
      readonly onSettled: (facts: {
        readonly source_refs?: Schema.Json
        readonly change_evidence?: Schema.Json
      }) => void
      readonly parentToolCallId: string
      readonly toolCallId: string
      readonly name: string
      readonly args: Readonly<Record<string, Schema.Json>>
      readonly phase?: string
      readonly signal: AbortSignal
    }): Promise<Schema.Json> => {
      if (allowed !== undefined && !allowed.has(request.name)) {
        return Promise.reject(
          toolRefusal(
            `Tool "${request.name}" is not allowed by ${ownerLabel ?? "this script"}'s declared allowed_tools`,
            "Tool not allowed"
          )
        )
      }
      return ctx.run.codeMode.call({
        ...request,
        parent: { toolCallId: request.parentToolCallId, nesting: { kind: NESTING.code } },
        detached,
        messages: ctx.messages,
        ...(ctx.beforeExecute === undefined ? {} : { beforeExecute: ctx.beforeExecute })
      })
    }

  const makeAgentCaller =
    () =>
    async (request: ScriptAgentRequest, observer: ScriptAgentObserver): Promise<Schema.Json> => {
      if (readOnly || tabOnly || options.lifecycle === "caller")
        throw toolRefusal("This script cannot start agents", "Agent unavailable")
      await checkAgentTools(
        ctx.run,
        request.mode,
        request.requiredTools,
        request.model ?? { from: "background" }
      )
      requestDetach("agent")
      return (await attached)(
        {
          ...request,
          ...(ctx.beforeExecute === undefined ? {} : { beforeExecute: ctx.beforeExecute })
        },
        observer
      )
    }

  const topSavedStore = services.savedScripts
  const maxAgents = input.max_agents ?? 100
  const sharedLaunchBudget = createSharedLaunchBudget(maxAgents)
  const agentCaller = makeAgentCaller()
  const topOwnerLabel =
    loadedTopScript === undefined ? undefined : `script "${loadedTopScript.slug}"`
  const journalDefinition =
    services.journal === undefined
      ? undefined
      : await runEffect(
          services.journal.definition({
            originRunId: ctx.run.runId,
            originToolCallId: ctx.toolCallId
          }),
          ctx.signal
        ).catch(() => undefined)
  const startedAtMs = journalDefinition?.startedAtMs ?? currentMillis()
  const priorExecutions =
    services.journal === undefined
      ? []
      : await runEffect(
          services.journal.executions({
            originRunId: ctx.run.runId,
            originToolCallId: ctx.toolCallId
          }),
          ctx.signal
        ).catch(() => [])
  const decider = makeDeciderLedger({ settled: journaledDecisions(priorExecutions) })
  const rlm = tabOnly ? undefined : ctx.run.scriptHost.rlm
  const scratchStore = services.scratch
  const origin = { originRunId: ctx.run.runId, originToolCallId: ctx.toolCallId }
  const durableRecord = { ref: scriptReference(origin), sessionId: ctx.run.sessionId, origin }
  const durability = services.durability
  const clock = services.clock ?? systemClock
  const canUseDurable =
    !readOnly && !tabOnly && options.lifecycle !== "caller" && durability !== undefined
  const stateLedger =
    topSavedStore === undefined
      ? undefined
      : createRunStateLedger(
          topSavedStore,
          script.signal,
          canUseDurable
            ? (slug) =>
                runEffect(
                  durability.savedStateSnapshot({
                    ...durableRecord,
                    segment: 0,
                    now: clock.now(),
                    slug
                  }),
                  script.signal
                )
            : undefined
        )
  const durable = !canUseDurable
    ? undefined
    : makeDurableHost({
        durability,
        journal: services.journal,
        origin,
        record: durableRecord,
        segment: 0,
        clock,
        reach: scriptEventReach(ctx.run),
        signal: script.signal,
        ...(stateLedger === undefined ? {} : { savedWrites: stateLedger.pendingWrites }),
        beforeSuspend: async () => {
          requestDetach("wait")
          await attached
        }
      })
  const releaseDurable = (): Promise<void> =>
    !canUseDurable
      ? Promise.resolve()
      : runEffect(durability.release(durableRecord.ref)).catch(() => undefined)
  const rawOutcome = executeScript({
    code: codeToRun,
    args: input.args ?? {},
    parentToolCallId: ctx.toolCallId,
    signal: script.signal,
    maxAgents,
    sharedLaunchBudget,
    executionProfileHash: ctx.run.scriptHost.executionProfile.hash,
    startedAtMs,
    onProgress: (progress) => {
      reported = progress
      progressSink(progress)
    },
    changesState: ctx.run.codeMode.changesState,
    describe: ctx.run.codeMode.describe,
    ...(ctx.run.codeMode.search === undefined ? {} : { search: ctx.run.codeMode.search }),
    ...(ctx.run.codeMode.list === undefined ? {} : { list: ctx.run.codeMode.list }),
    ...(ctx.run.codeMode.sdk === undefined ? {} : { sdk: ctx.run.codeMode.sdk }),
    ...(!readOnly && !tabOnly && loadedTopScript === undefined && scratchStore !== undefined
      ? { scratch: scratchStore.forSession(ctx.run.sessionId) }
      : {}),
    concurrencyGroup: ctx.run.codeMode.concurrencyGroup,
    rlm,
    decider,
    durable,
    tool: makeToolCaller(topAllowedTools, topOwnerLabel),
    agent: guardAgentCaller(topAllowedTools, topOwnerLabel, agentCaller),
    ...(loadedTopScript !== undefined && stateLedger !== undefined
      ? { state: stateLedger.bridgeFor(loadedTopScript.slug) }
      : {}),
    ...(readOnly || tabOnly || topSavedStore === undefined || stateLedger === undefined
      ? {}
      : {
          subScript: makeSubScriptRunner({
            savedScripts: topSavedStore,
            callStack: topCallStack,
            parentAllowed: topAllowedTools,
            depth: 0,
            parentToolCallId: ctx.toolCallId,
            spaceScope,
            stateLedger,
            sharedLaunchBudget,
            maxAgents,
            executionProfileHash: ctx.run.scriptHost.executionProfile.hash,
            startedAtMs,
            changesState: ctx.run.codeMode.changesState,
            describe: ctx.run.codeMode.describe,
            ...(ctx.run.codeMode.search === undefined ? {} : { search: ctx.run.codeMode.search }),
            ...(ctx.run.codeMode.list === undefined ? {} : { list: ctx.run.codeMode.list }),
            ...(ctx.run.codeMode.sdk === undefined ? {} : { sdk: ctx.run.codeMode.sdk }),
            concurrencyGroup: ctx.run.codeMode.concurrencyGroup,
            ...(rlm === undefined ? {} : { rlm }),
            decider,
            makeTool: makeToolCaller,
            agent: agentCaller
          })
        })
  })

  const outcome = rawOutcome.then(async (settled) => {
    const flushed =
      stateLedger === undefined ? settled : await flushStateLedgerOnOutcome(settled, stateLedger)
    if (loadedTopScript !== undefined && topSavedStore !== undefined) {
      await recordSavedScriptOutcome(topSavedStore, loadedTopScript.slug, flushed)
    }
    return flushed
  })

  if (options.lifecycle === "caller") {
    try {
      return inlineResult(await outcome)
    } finally {
      await releaseDurable()
      ctx.signal.removeEventListener("abort", stopWithTurn)
    }
  }

  const budget = after(10_000, () => requestDetach("budget"))
  let first: Settled
  try {
    first = await Promise.race([
      outcome.then((settled): Settled => ({ kind: "settled", outcome: settled })),
      detach.then((reason): Settled => ({ kind: "detach", reason }))
    ])
  } catch (cause) {
    ctx.signal.removeEventListener("abort", stopWithTurn)
    await releaseDurable()
    throw cause
  } finally {
    budget.cancel()
  }

  ctx.signal.removeEventListener("abort", stopWithTurn)
  if (first.kind === "settled") {
    await releaseDurable()
    return inlineResult(first.outcome)
  }

  detached = true
  const adopted: AdoptedScript = {
    adopt: ({ agent, signal, onProgress }) => {
      if (signal.aborted) script.abort(signal.reason)
      else signal.addEventListener("abort", () => script.abort(signal.reason), { once: true })
      progressSink = onProgress
      attachAgent(agent)
      return outcome
    }
  }
  const pinnedScriptRef =
    loadedTopScript === undefined
      ? undefined
      : `${loadedTopScript.slug}@v${loadedTopScript.version}`
  let record: ScriptRecord
  try {
    record = await startScript(services, ctx, adopted, { ...reported, logs: [] }, pinnedScriptRef)
  } catch (cause) {
    script.abort(cause)
    await outcome.catch(() => undefined)
    await releaseDurable()
    throw cause
  }
  const reason = detachWords(first.reason)
  return {
    result:
      record.status === WORKFLOW_STATUS.running
        ? `The script moved to the background because ${reason}. It keeps running as Workflow ${record.ref}; its result arrives here automatically. Do not poll or wait for it.`
        : `The script moved to the background as Workflow ${record.ref}, which is already ${record.status}; its result arrives here automatically.`,
    preview: "Moved to the background",
    data: detachedScriptData({
      workflowRef: record.ref,
      version: record.version,
      attempt: record.attempt,
      status: record.status,
      progress: { ...reported, tools: reported.tools.map(withoutCallFacts), logs: [] }
    })
  }
}

export const codeModeTools = Effect.gen(function* () {
  const runner = yield* ScriptRunner
  const services: CodeModeServices = {
    store: yield* ScriptStore,
    runner,
    sessions: yield* SessionQueries,
    savedScripts: yield* SavedScriptStore,
    journal: yield* ScriptJournal,
    ...(runner.scratch === undefined ? {} : { scratch: runner.scratch }),
    ...Option.match(yield* Effect.serviceOption(ScriptDurability), {
      onNone: () => ({}),
      onSome: (durability) => ({ durability })
    }),
    clock: yield* ServerClock
  }
  return [
    defineServerTool({
      name: CODE_MODE_TOOL,
      summary: "Runs several steps at once as a short or saved script.",
      discovery: "direct",
      description: [
        "Run deterministic JS/TS composing tools, saved scripts, KV state, and child agents. Pass inline `code` or a saved `script` slug (e.g. 'job-radar' or 'job-radar@v2'). Use it for SDK tools, even a single call, or to combine calls with logic, concurrent work, state, or filtering. Call tools in your tool list directly when you want their output as is. Use `run_action` outside scripts for the names listed under Direct actions.",
        "Call SDK tools as `await arden.<namespace>.<fn>(args)` or by canonical name as `await tools.<name>(args)` / `await tools.call(name, args)`. Calls return `{ content, preview, data }`. `tools.list(namespace?)`, `tools.search(query, limit?)` and `tools.describe(name)` give call paths and signatures; `arden.skills.list(group?)` and `arden.skills.search(query)` browse Skills. Read structured values from `data`: `text`, `rows`, `next`, `json`, MCP `structured_content`, `page` after browser_act, or `messages` from session_read. `run_action`, `spawn_agent`, `agent_message`, and turn-ending tools stay outside scripts. Calls keep their approval gates and resume durably.",
        "Agents & concurrency: `agent(prompt, { mode, working_directory, required_tools, model, reasoning_effort, label, key, phase, schema, context })` runs a child; `context` lists saved-output refs the child may read, so pass refs instead of pasting large text. Research (default) reads evidence without shell. Its Code Mode runs inline read-only scripts. Code requires working_directory for sandboxed folder work. Work inherits permissions. Check `(await tools.describe(name)).agent_modes` and list essential tool names in required_tools. Omit model for the Background model. `parallel(thunks)` and `pipeline(items, ...stages)` return `{ status, value | error }` outcomes; pass a keyed object to name branches for the user.",
        "Large data: saved outputs (`arden:managed-output/...` refs) stay out of your context. `blob.info(ref)`, `blob.read(ref, { offset, limit })` (at most 524,288 characters a call), `blob.lines(ref, fromLine, count)` and `blob.grep(ref, text, { limit, ignoreCase })` read them; results are frozen and untrusted. `deliver(value, { title, mime })` saves a large result and returns a small handle `{ ref, bytes, lines, title, preview }`; return the handle instead of the text. `decider(question, { over, schema, model })` asks the Helper model one structured question over strings or refs (no tools, answers reused within the run, at most 32 calls and 6 at once); `deciderBatch(items, { concurrency })` runs several.",
        'Your context: `ctx.list()` lists your active context blocks `{ blockId, role, kind, approxTokens, pinned, tombstoned, openToolCall, preview }`. `ctx.pin(ref, { offset, limit, label })` keeps a slice of a saved output in your context across compaction, within a shared pin budget of at most 32,000 tokens. `ctx.unpin(pinId | ref | blockId)` drops a pin or a finished block, and `ctx.collapse(blockIds, summary)` replaces finished blocks with your summary of at most 4,000 characters; neither touches an unfinished tool call. Drops and collapses apply at the next context rebuild (compaction, `ctx.flush()`, or a cold cache); after `ctx.setMode("immediate")` they apply at the next step. The transcript keeps every original message.',
        "State & composition: inline scripts have per-session KV `scratch` (`get`/`put`/`delete`/`list`); saved scripts have durable KV `state` (`get`/`put`/`delete`/`list`/`entries`), committed atomically on success. Call saved scripts via `await scripts.run(slug, args)`. Call `phase(title)` before major steps and `log`/`console.*` for records.",
        'Lifecycle & budgets: moves to background on first `agent()` call or after 10 s and delivers its result automatically (do not poll). `budget` exposes `total`, `spent()`, `remaining()`, `maxToolCalls`, `toolCallsSpent()`, `toolCallsRemaining()`, `timeoutMs`, and `await budget.time()` (`{ elapsedMs, remainingMs, timeoutMs }`). `Date` is fixed to start time; `await now()` reads the current time and stays the same when the script resumes. `await sleepUntil(at)` and `await waitForEvent({ topic, match }, { until })` (topic is an Automation event type such as `email.received`, or `process.exited` with `match: { terminal_id }` for a command exec_command left running; returns `{ kind: "event", event }` or `{ kind: "timeout" }`) move the script to the background and pause it with no cost until then; it resumes by replaying, so keep steps before a wait deterministic. `await continueAsNew(args)` starts the script again with `args` and a fresh history once nothing it changed is unconfirmed. No timers, random, network, fs, or modules. Return compact JSON.'
      ].join(" "),
      parameters: Schema.toStandardSchemaV1(ParametersSchema),
      metadata: readToolMeta({
        action: "execute",
        display: [{ fact: "row", value: "code" }],
        detached: true,
        code_mode: false,
        display_name: "Code Mode",
        kind: "code",
        approval_preview: "Run several steps at once as a short or saved script.",
        source: "_code",
        scopes: ["agent_research"],
        concurrency_group: "code_mode",
        destructive: false,
        open_world: false,
        idempotent: true
      }),
      execute: (input, ctx) => executeCodeMode(input, ctx, services)
    })
  ] satisfies ReadonlyArray<ServerTool>
})
