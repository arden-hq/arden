import {
  CONTENT_BLOCK_TYPE,
  PauseRequested,
  type JsonObject,
  type ModelContentBlock,
  type ToolContext
} from "@arden-hq/loop"
import { AGENT_MODE, type ChatImageInput } from "@arden-hq/protocol/chat"
import { WORKFLOW_STATUS } from "@arden-hq/protocol/workflows"
import { countOf } from "@arden-hq/std/count"
import { errorMessage } from "@arden-hq/std/errors"
import { isImageMediaType } from "@arden-hq/std/message-vocabulary"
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
import { buildScriptExecution, type BuiltScriptExecution } from "../workflows/execution-options.js"
import { scriptReference } from "../workflows/identity.js"
import {
  replIdleTtlMs,
  type CodeModeReplLease,
  type CodeModeReplPool
} from "../workflows/runtime/code-mode-repl.js"
import {
  decodeReplVariables,
  encodeReplVariables,
  lostVariablesNote
} from "../workflows/runtime/repl-variables.js"
import { prepareQuickJsAsyncBody } from "../workflows/runtime/code-mode-runtime.js"
import {
  codeModeCapabilitiesFor,
  type ScriptAgentObserver,
  type ScriptAgentRequest,
  type ScriptHost,
  type ScriptRlmHost
} from "../workflows/runtime/contract.js"
import { formatLogSection } from "../workflows/runtime/log-collector.js"
import {
  mergeScriptProgressTools,
  SCRIPT_PROGRESS_STATUS,
  withoutSourceRefs
} from "../workflows/runtime/nested-trace.js"
import {
  renderScriptDeliverables,
  SCRIPT_OUTCOME_STATUS,
  scriptChangeNote,
  type ScriptOutcome,
  type ScriptProgress
} from "../workflows/runtime/script-outcome.js"
import { executeScript } from "../workflows/runtime/script-runtime.js"
import { type SessionScratchStore } from "../workflows/runtime/session-scratch.js"
import {
  flushStateLedgerOnOutcome,
  loadSavedScriptDetail,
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
  readonly repls?: CodeModeReplPool
  readonly durability?: ScriptDurability["Service"]
  readonly clock?: WallClock
}

const ParametersSchema = Schema.Struct({
  code: optDesc(
    Schema.String.check(Schema.isMaxLength(80_000)),
    "JavaScript or TypeScript async-function body (1-80,000 characters) run in this session's persistent REPL. Top-level variables, functions, and classes persist across inline calls while the session is active; call vars() to list them. Provide either code or script, not both. Injected APIs: arden.<namespace>.<fn>(args), tools.call(pathOrName, args), tools.search, tools.list, tools.describe, agent, parallel, pipeline, phase, log, console, blob, deliver, llm, llmBatch, decide, decideBatch, ctx, vars, Date (fixed to cell start time), args, budget, now, sleepUntil, waitForEvent, continueAsNew, scratch (durable per-session KV across restarts/waits), state (inside saved scripts), and scripts.run; return a JSON-safe value. Name parallel branches with an object keyed by what each covers."
  ),
  script: optDesc(
    Schema.String.check(Schema.isMaxLength(80)),
    "Saved script slug or pinned revision (for example 'job-radar' or 'job-radar@v2') from script_search or script_save. Provide either script or code, not both."
  ),
  args: optDesc(
    Schema.Record(Schema.String, Schema.Json),
    "JSON values exposed through the top-level-frozen args object. Pass large or multi-line text, file contents, or snippets containing backticks or ${...} here instead of escaping template literals in code. Defaults to an empty object."
  ),
  max_agents: optInt(
    "Child-agent launch limit (1-1,000, default 100). The root sets the shared limit. A child can only use what remains. budget.total is the initial allowance shared with saved scripts. Check budget.remaining() after awaiting the agents or scripts you started.",
    1,
    1_000
  )
})

type Agent = (request: ScriptAgentRequest, observer: ScriptAgentObserver) => Promise<Schema.Json>
type DetachReason = "agent" | "budget" | "wait"
type Settled =
  | { readonly kind: "settled"; readonly outcome: ScriptOutcome }
  | { readonly kind: "detach"; readonly reason: DetachReason }

const MAX_SCRIPT_IMAGES = 4

const subcallData = (subcalls: ScriptProgress["subcalls"]) =>
  subcalls === undefined ? undefined : { ...subcalls }

const inlinePreview = (
  outcome: Extract<ScriptOutcome, { readonly status: "completed" }>
): string => {
  if (outcome.calls.length > 0) return countOf(outcome.calls.length, "nested call")
  const doneSubcalls = outcome.subcalls?.completed ?? 0
  const failedSubcalls = outcome.subcalls?.failed ?? 0
  if (doneSubcalls === 0 && failedSubcalls > 0)
    return `${countOf(failedSubcalls, "model call")} failed`
  if (doneSubcalls + failedSubcalls > 0) return countOf(doneSubcalls + failedSubcalls, "model call")
  if (outcome.deliverables.length > 0) return countOf(outcome.deliverables.length, "saved output")
  return ""
}

const replNote = ({
  resetReason,
  lost
}: {
  readonly resetReason: string | undefined
  readonly lost: ReadonlyArray<string>
}): string | undefined => {
  const notes = [
    resetReason === undefined
      ? undefined
      : `Note: Code Mode REPL started fresh (${resetReason}); previous in-memory variables were cleared.`,
    lostVariablesNote(lost)
  ].filter((note) => note !== undefined)
  return notes.length === 0 ? undefined : notes.join(" ")
}

const inlineResult = (outcome: ScriptOutcome, media: ReadonlyArray<ModelContentBlock>) => {
  const formattedLogs = formatLogSection(outcome.logs)
  const resetNote = replNote({ resetReason: outcome.repl_reset, lost: outcome.repl_lost ?? [] })
  const deliverables = (outcome.deliverables ?? []).map((deliverable) => ({ ...deliverable }))
  const subcalls = subcallData(outcome.subcalls)
  if (outcome.status === SCRIPT_OUTCOME_STATUS.failed) {
    const message = [
      resetNote,
      outcome.error.message,
      formattedLogs === undefined ? undefined : `Logs:\n${formattedLogs}`
    ]
      .filter((part) => part !== undefined)
      .join("\n\n")
    throw toolRefusal(message, "Code Mode failed", {
      kind: "code_mode",
      calls: outcome.calls,
      phase_entries: [...(outcome.phase_entries ?? [])],
      phases: [...outcome.phases],
      tools: outcome.tools.map(withoutSourceRefs),
      agents: outcome.agents.map((agent) => ({ ...agent })),
      logs: [...outcome.logs],
      deliverables,
      ...(subcalls === undefined ? {} : { subcalls }),
      ...(outcome.repl_reset === undefined ? {} : { repl_reset: outcome.repl_reset })
    })
  }
  const json = JSON.stringify(outcome.value, null, 2)
  const delivered = renderScriptDeliverables(outcome.deliverables)
  const value = [
    json,
    delivered,
    formattedLogs === undefined ? undefined : `Logs:\n${formattedLogs}`,
    resetNote
  ]
    .filter((part) => part !== undefined)
    .join("\n\n")
  return {
    result: scriptResultText({
      value,
      error: null,
      changeNote: scriptChangeNote(outcome.tools)
    }),
    preview: inlinePreview(outcome),
    data: {
      value: outcome.value,
      calls: outcome.calls,
      kind: "code_mode",
      phase_entries: [...outcome.phase_entries],
      phases: [...outcome.phases],
      tools: outcome.tools.map(withoutSourceRefs),
      agents: [],
      logs: [...outcome.logs],
      deliverables,
      ...(subcalls === undefined ? {} : { subcalls }),
      ...(outcome.repl_reset === undefined ? {} : { repl_reset: outcome.repl_reset })
    },
    ...(media.length === 0 ? {} : { model_content: media }),
    ...(deliverables.length === 0
      ? {}
      : { message_extras: { code_mode_deliverables: deliverables } })
  }
}

const scriptHostForCell = (run: ServerRunContext, detached: () => boolean): ScriptHost => {
  const { scriptHost } = run
  const { rlm } = scriptHost
  if (rlm === undefined) return scriptHost
  let background: Promise<ScriptRlmHost> | undefined
  const load = async () => {
    const origin = await run.detachedRun({ sessionId: run.sessionId, runId: run.runId })
    const host = run.scriptHostFor(origin).rlm
    if (host === undefined)
      throw toolFault("The script's models are unavailable", "Script unavailable")
    return host
  }
  const models = async (signal: AbortSignal) => {
    if (!detached()) return rlm
    background ??= load().catch((cause: unknown) => {
      background = undefined
      throw cause
    })
    const host = await background
    signal.throwIfAborted()
    return host
  }
  return {
    ...scriptHost,
    rlm: {
      ...rlm,
      llm: async (request) => (await models(request.signal)).llm(request),
      decide: async (request) => (await models(request.signal)).decide(request)
    }
  }
}

const startScript = async (
  services: CodeModeServices,
  ctx: ToolContext<ServerRunContext>,
  host: ScriptHost,
  adopted: AdoptedScript,
  progress: ScriptProgressSnapshot,
  originSessionRef: string | undefined,
  savedScriptRef?: string
): Promise<ScriptRecord> => {
  if (originSessionRef === undefined)
    throw toolFault("The script's chat could not be resolved", "Script unavailable")
  const record = await runEffect(
    services.store.create({
      ref: scriptReference({ originRunId: ctx.run.runId, originToolCallId: ctx.toolCallId }),
      originSessionRef,
      originRunId: ctx.run.runId,
      originToolCallId: ctx.toolCallId,
      profileHash: host.executionProfile.hash,
      ...(savedScriptRef === undefined ? {} : { savedScriptRef })
    })
  ).catch((cause: unknown) => {
    throw toolFault(errorMessage(cause, "The script could not be stored"), "Script unavailable")
  })
  await runEffect(
    services.runner.start({
      record,
      binding: { run: ctx.run, host },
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
): Promise<{
  readonly result: string
  readonly preview: string
  readonly data: JsonObject
  readonly model_content?: ReadonlyArray<ModelContentBlock>
  readonly message_extras?: JsonObject
}> => {
  const readOnly = ctx.run.codeMode.readOnly === true
  const tabOnly = options.reach === CODE_MODE_REACH.browserTab
  const capabilities = codeModeCapabilitiesFor({
    readOnly,
    tabOnly,
    callerLifecycle: options.lifecycle === "caller"
  })
  const codeInput =
    input.code !== undefined && input.code.trim().length > 0 ? input.code : undefined
  const scriptInput =
    input.script !== undefined && input.script.trim().length > 0 ? input.script.trim() : undefined
  if (!capabilities.allowSavedScripts && scriptInput !== undefined)
    throw toolRefusal("Research Code Mode runs inline scripts only", "Saved scripts unavailable")
  const hasCode = codeInput !== undefined
  const hasScript = scriptInput !== undefined
  if (hasCode === hasScript) {
    throw toolRefusal(
      "Provide either code (inline JavaScript) or script (a saved script slug), not both.",
      "Invalid input"
    )
  }
  let preparedInlineCode: string | undefined
  if (codeInput !== undefined) {
    const prepared = await prepareQuickJsAsyncBody(codeInput)
    if (!prepared.ok) {
      throw toolRefusal(`JavaScript syntax error: ${prepared.message}`, "Syntax error")
    }
    preparedInlineCode = prepared.code
  }

  const header = await runEffect(
    services.sessions.loadHistoryHeader(ctx.run.sessionId),
    ctx.signal
  ).catch(() => null)
  const spaceScope = { spaceId: header?.spaceId ?? null }

  let loadedTopScript: SavedScriptDetail | undefined
  if (scriptInput !== undefined) {
    if (services.savedScripts === undefined) {
      throw toolFault("Saved scripts are not available in this server", "Scripts unavailable")
    }
    loadedTopScript = await loadSavedScriptDetail(
      services.savedScripts,
      scriptInput,
      ctx.signal,
      spaceScope
    )
  }

  const codeToRun = loadedTopScript !== undefined ? loadedTopScript.code : (codeInput ?? "")

  const script = new AbortController()
  const stopWithTurn = (): void => script.abort(ctx.signal.reason)
  if (ctx.signal.aborted) stopWithTurn()
  else ctx.signal.addEventListener("abort", stopWithTurn, { once: true })

  let detached = false
  let replLease: CodeModeReplLease | undefined
  let resolveDetach: (reason: DetachReason) => void = () => undefined
  const detach = new Promise<DetachReason>((resolve) => {
    resolveDetach = resolve
  })
  const requestDetach = (reason: DetachReason): void => {
    replLease?.markDetached()
    resolveDetach(reason)
  }
  let attachAgent: (agent: Agent) => void = () => undefined
  const attached = new Promise<Agent>((resolve) => {
    attachAgent = resolve
  })
  let reported: ScriptProgress = { phases: [], agents: [], tools: [] }
  let progressSink = (progress: ScriptProgress): void => {
    const done = progress.tools.filter(
      (t) =>
        t.status === SCRIPT_PROGRESS_STATUS.completed || t.status === SCRIPT_PROGRESS_STATUS.failed
    ).length
    const activeTools = progress.tools.some((t) => t.status === SCRIPT_PROGRESS_STATUS.running)
    const waiting = progress.tools.some((t) => t.status === SCRIPT_PROGRESS_STATUS.waiting)
    const subcalls = subcallData(progress.subcalls)
    const subcallStats = progress.subcalls
    const subcallTotal =
      subcallStats === undefined
        ? 0
        : subcallStats.completed + subcallStats.active + subcallStats.failed
    const activeSubcalls = (subcallStats?.active ?? 0) > 0
    const deliverables = (progress.deliverables ?? []).map((deliverable) => ({ ...deliverable }))
    const phase = progress.phases.at(-1)
    let subcallDetail: string | undefined
    if (subcallStats !== undefined && subcallTotal > 0) {
      const settled = subcallStats.completed + subcallStats.failed
      if (subcallStats.active > 0) {
        subcallDetail =
          subcallStats.failed > 0
            ? `${settled}/${subcallTotal} model calls (${subcallStats.failed} failed)`
            : `${settled}/${subcallTotal} model calls`
      } else if (subcallStats.completed === 0) {
        subcallDetail = `${countOf(subcallStats.failed, "model call")} failed`
      } else {
        subcallDetail =
          subcallStats.failed > 0
            ? `${countOf(settled, "model call")} (${subcallStats.failed} failed)`
            : countOf(settled, "model call")
      }
    }
    const toolDetail =
      progress.tools.length > 0 ? `${done}/${progress.tools.length} calls` : undefined
    const preferSubcalls = activeSubcalls && !activeTools
    const detail = preferSubcalls ? (subcallDetail ?? toolDetail) : (toolDetail ?? subcallDetail)
    const showingToolCount = detail === toolDetail && toolDetail !== undefined
    let message: string
    if (waiting) {
      message = phase === undefined ? "Waiting for approval" : `${phase} (waiting for approval)`
    } else if (phase !== undefined) {
      message = detail === undefined ? phase : `${phase} (${detail})`
    } else if (detail !== undefined) {
      message = showingToolCount ? `${detail} done` : detail
    } else {
      message = "Working"
    }
    void ctx.run
      .emitToolProgress({
        toolCallId: ctx.toolCallId,
        message,
        data: {
          kind: "code_mode",
          phase_entries: [...(progress.phase_entries ?? [])],
          phases: [...progress.phases],
          agents: progress.agents.map((a) => ({ ...a })),
          tools: progress.tools.map((t) => ({ ...t })),
          deliverables,
          ...(subcalls === undefined ? {} : { subcalls }),
          ...(progress.repl_reset === undefined ? {} : { repl_reset: progress.repl_reset }),
          logs: []
        }
      })
      .catch(() => undefined)
  }

  const contextBlocks: Array<ModelContentBlock> = []
  const imageBlocks: Array<ModelContentBlock> = []
  const scriptImages: Array<ChatImageInput> = []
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
        ...(ctx.beforeExecute === undefined ? {} : { beforeExecute: ctx.beforeExecute }),
        onResult: (result) => {
          if (result.model_content === undefined) return
          for (const block of result.model_content) {
            if (block.type === CONTENT_BLOCK_TYPE.context) {
              if (!detached) contextBlocks.push(block)
            } else if (
              block.type === CONTENT_BLOCK_TYPE.image &&
              scriptImages.length < MAX_SCRIPT_IMAGES &&
              isImageMediaType(block.media_type)
            ) {
              imageBlocks.push(block)
              scriptImages.push({ mediaType: block.media_type, data: block.data })
            }
          }
        }
      })
    }

  const makeAgentCaller =
    () =>
    async (request: ScriptAgentRequest, observer: ScriptAgentObserver): Promise<Schema.Json> => {
      if (!capabilities.allowSpawnAgent)
        throw toolRefusal("This script cannot start agents", "Agent unavailable")
      if (capabilities.readOnlyTools && request.mode !== AGENT_MODE.research)
        throw toolRefusal(
          "Research scripts can only start research agents",
          "Agent mode unavailable"
        )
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
  const agentCaller = makeAgentCaller()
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
  const host = scriptHostForCell(ctx.run, () => detached)
  const scratchStore = services.scratch
  const origin = { originRunId: ctx.run.runId, originToolCallId: ctx.toolCallId }
  const scriptRef = scriptReference(origin)
  const durableRecord = { ref: scriptRef, sessionId: ctx.run.sessionId, origin }
  const durability = services.durability
  const clock = services.clock ?? systemClock
  const canUseDurable = capabilities.allowDurableWait && durability !== undefined
  const rootBudget = services.runner.budgets?.forRun?.(ctx.run)
  let built: BuiltScriptExecution
  try {
    built = await buildScriptExecution({
      code: codeToRun,
      ...(loadedTopScript === undefined ? { preparedCode: preparedInlineCode } : {}),
      args: input.args ?? {},
      parentToolCallId: ctx.toolCallId,
      signal: script.signal,
      maxAgents: input.max_agents,
      executionProfileHash: host.executionProfile.hash,
      startedAtMs,
      sessionId: ctx.run.sessionId,
      scriptRef,
      origin,
      capabilities,
      rootBudget,
      durability,
      clock,
      loadedSaved: loadedTopScript,
      savedScripts: topSavedStore,
      spaceScope,
      scratch: scratchStore,
      rlm: tabOnly ? undefined : host.rlm,
      segment: 0,
      changesState: ctx.run.codeMode.changesState,
      describe: ctx.run.codeMode.describe,
      search: ctx.run.codeMode.search,
      list: ctx.run.codeMode.list,
      sdk: ctx.run.codeMode.sdk,
      concurrencyGroup: ctx.run.codeMode.concurrencyGroup,
      onProgress: (progress) => {
        reported = {
          ...progress,
          tools: mergeScriptProgressTools(reported.tools, progress.tools)
        }
        progressSink(progress)
      },
      makeTool: makeToolCaller,
      agent: agentCaller
    })
  } catch (cause) {
    ctx.signal.removeEventListener("abort", stopWithTurn)
    throw cause
  }
  const stateLedger = built.stateLedger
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
        waitDecisions: built.waitDecisions,
        ...(stateLedger === undefined ? {} : { savedWrites: stateLedger.pendingWrites }),
        beforeSuspend: async () => {
          requestDetach("wait")
          await attached
        }
      })
  const keepVariables = async (): Promise<void> => {
    if (durability === undefined || replLease === undefined) return
    await runEffect(
      durability.recordVariables({
        ...durableRecord,
        variables: encodeReplVariables(replLease.variables),
        now: clock.now()
      })
    )
  }
  const releaseDurable = (): Promise<void> =>
    durability === undefined
      ? Promise.resolve()
      : runEffect(
          durability.release(durableRecord.ref, { sessionId: ctx.run.sessionId, origin })
        ).catch(() => undefined)
  const useSessionRepl = loadedTopScript === undefined && !tabOnly && services.repls !== undefined
  if (useSessionRepl && services.repls !== undefined) {
    try {
      const replayed =
        durability === undefined
          ? undefined
          : await runEffect(durability.variables(durableRecord), script.signal)
      replLease = await services.repls.acquire({
        variables: replayed === undefined ? undefined : decodeReplVariables(replayed),
        sessionId: ctx.run.sessionId,
        signal: script.signal,
        idleTtlMs: replIdleTtlMs(ctx.run.authority.delegation.depth)
      })
    } catch (cause) {
      ctx.signal.removeEventListener("abort", stopWithTurn)
      throw cause
    }
  }
  const rawOutcome = executeScript({
    ...built.options,
    ...(durable === undefined ? {} : { durable }),
    ...(replLease === undefined ? {} : { repl: replLease })
  })

  const outcome = rawOutcome.then(async (settled) => {
    const flushed =
      stateLedger === undefined ? settled : await flushStateLedgerOnOutcome(settled, stateLedger)
    const withImages: ScriptOutcome =
      flushed.status === SCRIPT_OUTCOME_STATUS.completed && scriptImages.length > 0
        ? { ...flushed, images: [...scriptImages] }
        : flushed
    if (loadedTopScript !== undefined && topSavedStore !== undefined) {
      await recordSavedScriptOutcome(topSavedStore, loadedTopScript.slug, withImages)
    }
    return withImages
  })

  if (options.lifecycle === "caller" || tabOnly) {
    try {
      return inlineResult(await outcome, [...contextBlocks, ...imageBlocks])
    } finally {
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
    if (cause instanceof PauseRequested) await keepVariables()
    else await releaseDurable()
    throw cause
  } finally {
    budget.cancel()
  }

  ctx.signal.removeEventListener("abort", stopWithTurn)
  if (first.kind === "settled") {
    await releaseDurable()
    return inlineResult(first.outcome, [...contextBlocks, ...imageBlocks])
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
    await keepVariables()
    record = await startScript(
      services,
      ctx,
      host,
      adopted,
      {
        ...reported,
        ...(replLease?.resetReason === undefined ? {} : { repl_reset: replLease.resetReason }),
        logs: []
      },
      header?.publicRef,
      pinnedScriptRef
    )
  } catch (cause) {
    script.abort(cause)
    await outcome.catch(() => undefined)
    await releaseDurable()
    throw cause
  }
  const reason = detachWords(first.reason)
  const note = replLease === undefined ? undefined : replNote(replLease)
  return {
    result:
      (record.status === WORKFLOW_STATUS.running
        ? `The script moved to the background because ${reason}. It keeps running as Workflow ${record.ref}; its result arrives here automatically. Do not poll or wait for it.`
        : `The script moved to the background as Workflow ${record.ref}, which is already ${record.status}; its result arrives here automatically.`) +
      (note === undefined ? "" : ` ${note}`),
    preview: "Moved to the background",
    data: detachedScriptData({
      workflowRef: record.ref,
      version: record.version,
      attempt: record.attempt,
      status: record.status,
      progress: {
        ...reported,
        tools: reported.tools.map(withoutSourceRefs),
        logs: [],
        ...(replLease?.resetReason === undefined ? {} : { repl_reset: replLease.resetReason })
      }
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
    ...(runner.repls === undefined ? {} : { repls: runner.repls }),
    ...Option.match(yield* Effect.serviceOption(ScriptDurability), {
      onNone: () => ({}),
      onSome: (durability) => ({ durability })
    }),
    clock: yield* ServerClock
  }
  return [
    defineServerTool({
      name: CODE_MODE_TOOL,
      summary:
        "Run JS/TS in this session's persistent REPL to call SDK tools, process data, run sub-calls, and coordinate agents.",
      discovery: "direct",
      description: [
        "Run JS/TS in this session's persistent REPL to call SDK tools (including files via arden.files.* and shell via arden.shell.*), process data, run saved scripts, use KV state, and coordinate child agents. Inline `code` keeps top-level `const`/`let`/`var`, functions, and classes across calls and follow-up turns while the session is active, so load or parse data once, keep it in variables, and return only compact answers (call `vars()` to inspect live names). Pass inline `code` or a saved `script` slug (e.g. 'job-radar' or 'job-radar@v2'). Pass large, multi-line, or backtick-heavy strings (such as file contents or edit blocks) via `args` to avoid JS escaping. Use `run_action` outside scripts for the names listed under Direct actions.",
        "Call SDK tools as `await arden.<namespace>.<fn>(args)` (or `await tools.call(pathOrName, args)` with the same path). Calls return `{ content, preview, data }`. `tools.list(namespace?)`, `tools.search(query, limit?)` and `tools.describe(path)` return call paths and signatures; `arden.skills.list(group?)` and `arden.skills.search(query)` browse Skills. Read structured values from `data`: `text`, `rows`, `next`, `json`, MCP `structured_content`, `page` after browser_act, or `messages` from session_read. `run_action`, `spawn_agent`, `agent_message`, and turn-ending tools stay outside scripts. Calls keep their approval gates and resume durably.",
        "Agents & concurrency: `agent(prompt, { mode, working_directory, required_tools, model, reasoning_effort, label, key, phase, schema, context })` runs a child; `context` lists saved-output refs the child may read, so pass refs instead of pasting large text. Research (default) reads evidence without shell; its Code Mode supports inline read-only scripts with blob, llm, decide, scratch, deliver, and nested research agents within the run tree budget. Code requires working_directory for sandboxed folder work. Work inherits permissions. Check `(await tools.describe(path)).agent_modes` and list essential tool names in required_tools. Omit model for the Background model. `parallel(thunks)` and `pipeline(items, ...stages)` return `{ status, value | error }` outcomes; pass a keyed object to name branches for the user.",
        "Large data & sub-calls: saved outputs (`arden:managed-output/...` refs) stay out of your context, and oversized tool results return `output_ref`. `blob.info(ref)`, `blob.read(ref, { offset, limit })` (at most 524,288 characters a call), `blob.lines(ref, fromLine, count)` and `blob.grep(ref, text, { limit, ignoreCase })` stream from disk at any file size; results are frozen. `deliver(value, { title, mime })` saves a large result and returns a small handle `{ ref, bytes, lines, title, preview }`; return the handle instead of the text. Process small payloads directly in JS; reserve `llmBatch`/`decideBatch` for bulk per-item semantic judgments and `agent()` for independent tool-using subtasks. `llm(prompt, { over, schema, model, reasoningEffort })` runs a stateless sub-LLM call with or without `over` strings/refs (omit `schema` for text, pass JSON Schema for structured JSON; `model` defaults to `'background'`, pass `'helper'` for cheap bulk fan-out or `'main'` for hardest reasoning; `reasoningEffort` is a best-effort cap `'none' | 'minimal' | 'low'`, default `'low'`). `decide(question, { over, choices, scale })` runs a closed-set classifier returning `{ answer, confidence }` (omit `choices`/`scale` for boolean yes/no, pass `choices: string[]` for enum, or `scale: { min, max }` for integer rubric; `confidence` is `number | null`). `llmBatch(items, { concurrency })` and `decideBatch(items, { concurrency })` never throw per item and return `Array<{ status: 'succeeded', value } | { status: 'failed', error: { message } }>` in input order (for `decideBatch`, `value` is `{ answer, confidence }`). Both `llm` and `decide` are memoized across replays.",
        'Your context: `ctx.list()` lists your active context blocks `{ blockId, role, kind, approxTokens, pinned, tombstoned, openToolCall, preview }`. `ctx.pin(ref, { offset, limit, label })` keeps a slice of a saved output in your context across compaction, within a shared pin budget of at most 32,000 tokens. `ctx.unpin(pinId | ref | pinnedBlockId)` removes only a pin. `ctx.drop(blockId)` removes a finished block from context, including any linked tool calls and results. `ctx.collapse(blockIds, summary)` replaces finished blocks with your summary of at most 4,000 characters. Unfinished tool calls stay in context. Research agents can list, pin and unpin only. Drops and collapses apply at the next context rebuild (compaction, `ctx.flush()`, or a cold cache); after `ctx.setMode("immediate")` they apply at the next step. The transcript keeps every original message.',
        "State & composition: in-memory REPL variables last while the session is active; use `scratch` (`get`/`put`/`delete`/`list`) for durable JSON values that must survive server restarts or multi-day gaps. A script that pauses for approval or waits resumes with the variables it started from. Saved scripts run isolated with durable KV `state` (`get`/`put`/`delete`/`list`/`entries`), committed atomically on success. Call saved scripts via `await scripts.run(slug, args)`. Call `phase(title)` before major steps and `log`/`console.*` for records.",
        'Lifecycle & budgets: moves to background on first `agent()` call or after 10 s and delivers its result automatically (do not poll). `budget` exposes `total`, `spent()`, `remaining()`, `maxToolCalls`, `toolCallsSpent()`, `toolCallsRemaining()`, `timeoutMs`, and `await budget.time()` (`{ elapsedMs, remainingMs, timeoutMs }`). `Date` is fixed to start time; `await now()` reads the current time and stays the same when the script resumes. `await sleepUntil(at)` and `await waitForEvent({ topic, match }, { until })` (topic is an Automation event type such as `email.received`, or `process.exited` with `match: { terminal_id }` for a command `arden.shell.run` left running; returns `{ kind: "event", event }` or `{ kind: "timeout" }`) move the script to the background and pause it with no cost until then; it resumes by replaying, so keep steps before a wait deterministic. `await continueAsNew(args)` starts the script again with `args` and a fresh history once nothing it changed is unconfirmed. No timers, random, network, fs, or modules. Return compact JSON.'
      ].join(" "),
      parameters: Schema.toStandardSchemaV1(ParametersSchema),
      metadata: readToolMeta({
        action: "execute",
        display: [{ fact: "row", value: "code" }],
        detached: true,
        code_mode: false,
        display_name: "Code Mode",
        kind: "code",
        approval_preview: "Run JS/TS in this session's persistent REPL.",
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
