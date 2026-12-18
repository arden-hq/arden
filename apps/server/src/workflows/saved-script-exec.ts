import { errorMessage } from "@arden-hq/std/errors"
import { Effect, type Schema } from "effect"

import {
  SAVED_SCRIPT_STATUS,
  parseSavedScriptRef,
  type SavedScriptDetail,
  type SavedScriptStateSnapshot,
  type SavedScriptStore,
  type ScriptStateBatchEntry,
  type ScriptStateOp
} from "../persistence/scripts/saved-store.js"
import { ToolExecutionError } from "@arden-hq/loop"
import type { ScriptAgentObserver, ScriptAgentRequest } from "./runtime/contract.js"
import {
  SCRIPT_OUTCOME_STATUS,
  withScriptEffects,
  type ScriptOutcome
} from "./runtime/script-outcome.js"
import {
  ScriptLaunchBudgetError,
  executeScript,
  type ScriptOptions
} from "./runtime/script-runtime.js"

const MAX_SUBSCRIPT_DEPTH = 3

const toolFault = (message: string, preview: string): ToolExecutionError =>
  new ToolExecutionError(message, { preview, retryable: true })

const toolRefusal = (message: string, preview?: string): ToolExecutionError =>
  new ToolExecutionError(
    message,
    preview === undefined ? { retryable: false } : { preview, retryable: false }
  )

export interface SharedLaunchBudget {
  readonly reserve: () => number
  readonly spent: () => number
}

export const createSharedLaunchBudget = (maxAgents: number): SharedLaunchBudget => {
  let launches = 0
  return {
    reserve: () => {
      if (launches >= maxAgents) {
        throw new ScriptLaunchBudgetError("script child-launch budget exhausted")
      }
      return ++launches
    },
    spent: () => launches
  }
}

export interface RunStateLedger {
  readonly bridgeFor: (slug: string) => NonNullable<ScriptOptions["state"]>
  readonly serializeInRun: <A>(slug: string, fn: () => Promise<A>) => Promise<A>
  readonly flush: () => Promise<void>
  readonly pendingWrites: () => ReadonlyArray<ScriptStateBatchEntry>
}

export const createRunStateLedger = (
  savedScripts: SavedScriptStore["Service"],
  signal: AbortSignal,
  loadState: (slug: string) => Promise<SavedScriptStateSnapshot> = (slug) =>
    Effect.runPromise(savedScripts.loadState(slug), { signal })
): RunStateLedger => {
  const snapshots = new Map<
    string,
    { readonly expectedVersion: number; readonly values: Record<string, Schema.Json> }
  >()
  const staged = new Map<string, Map<string, ScriptStateOp>>()
  const inRunQueues = new Map<string, Promise<unknown>>()

  const serializeInRun = async <A>(slug: string, fn: () => Promise<A>): Promise<A> => {
    const prev = inRunQueues.get(slug) ?? Promise.resolve()
    const run = prev.catch(() => undefined).then(fn)
    inRunQueues.set(slug, run)
    try {
      return await run
    } finally {
      if (inRunQueues.get(slug) === run) inRunQueues.delete(slug)
    }
  }

  const bridgeFor = (slug: string): NonNullable<ScriptOptions["state"]> => ({
    load: async () => {
      let snap = snapshots.get(slug)
      if (snap === undefined) {
        const loaded = await loadState(slug)
        snap = { expectedVersion: loaded.version, values: { ...loaded.values } }
        snapshots.set(slug, snap)
      }
      return { ...snap.values }
    },
    commit: async (ops) => {
      if (ops.length === 0) return
      let snap = snapshots.get(slug)
      if (snap === undefined) {
        const loaded = await loadState(slug)
        snap = { expectedVersion: loaded.version, values: { ...loaded.values } }
        snapshots.set(slug, snap)
      }
      let bucket = staged.get(slug)
      if (bucket === undefined) {
        bucket = new Map<string, ScriptStateOp>()
        staged.set(slug, bucket)
      }
      for (const op of ops) {
        bucket.set(op.key, op)
        if (op.kind === "delete") delete snap.values[op.key]
        else snap.values[op.key] = op.value
      }
    }
  })

  const pendingWrites = (): ReadonlyArray<ScriptStateBatchEntry> => {
    const entries: Array<ScriptStateBatchEntry> = []
    for (const [slug, bucket] of staged.entries()) {
      const snap = snapshots.get(slug)
      if (bucket.size > 0 && snap !== undefined) {
        entries.push({
          slug,
          expectedVersion: snap.expectedVersion,
          ops: [...bucket.values()]
        })
      }
    }
    return entries
  }

  const flush = async (): Promise<void> => {
    const entries = pendingWrites()
    if (entries.length === 0) return
    await Effect.runPromise(savedScripts.commitStateBatch(entries), { signal })
    staged.clear()
  }

  return { bridgeFor, serializeInRun, flush, pendingWrites }
}

export const loadSavedScriptDetail = async (
  savedScripts: SavedScriptStore["Service"],
  rawRef: string,
  signal: AbortSignal,
  spaceScope: { readonly spaceId: string | null }
): Promise<SavedScriptDetail> => {
  const parsed = parseSavedScriptRef(rawRef)
  if (parsed === undefined) {
    throw toolRefusal(
      `Invalid script reference "${rawRef}". Use a lowercase slug like "job-radar" or a pinned version like "job-radar@v2".`,
      "Invalid script ref"
    )
  }
  const detail = await Effect.runPromise(
    savedScripts.get(parsed.slug, parsed.version, spaceScope),
    { signal }
  ).catch((cause: unknown) => {
    throw toolFault(errorMessage(cause, "Could not load saved script"), "Script unavailable")
  })
  if (detail === undefined) {
    const versionPart = parsed.version === undefined ? "" : ` (version v${parsed.version})`
    throw toolRefusal(
      `Saved script "${parsed.slug}"${versionPart} was not found in this scope. Use script_search to see available scripts.`,
      "Script not found"
    )
  }
  if (detail.status === SAVED_SCRIPT_STATUS.archived && parsed.version === undefined) {
    throw toolRefusal(
      `Saved script "${detail.slug}" is archived. Restore it with script_manage or pin an explicit revision like "${detail.slug}@v${detail.activeVersion}".`,
      "Script archived"
    )
  }
  return detail
}

export const allowedToolFilter = (
  allowedTools: ReadonlyArray<string> | undefined,
  parentAllowed: ReadonlySet<string> | undefined
): ReadonlySet<string> | undefined => {
  if (allowedTools === undefined) return parentAllowed
  const own = new Set(allowedTools)
  if (parentAllowed === undefined) return own
  return new Set([...own].filter((name) => parentAllowed.has(name)))
}

export const guardAgentCaller = (
  allowed: ReadonlySet<string> | undefined,
  ownerLabel: string | undefined,
  agent: (request: ScriptAgentRequest, observer: ScriptAgentObserver) => Promise<Schema.Json>
): ((request: ScriptAgentRequest, observer: ScriptAgentObserver) => Promise<Schema.Json>) => {
  if (allowed === undefined || allowed.has("agent")) return agent
  return () =>
    Promise.reject(
      toolRefusal(
        `agent() is not allowed by ${ownerLabel ?? "this script"}'s declared allowed_tools (include "agent" in allowed_tools to permit sub-agents)`,
        "Agent not allowed"
      )
    )
}

export const recordSavedScriptOutcome = async (
  savedScripts: SavedScriptStore["Service"],
  slug: string,
  outcome: ScriptOutcome
): Promise<void> => {
  const ok = outcome.status === SCRIPT_OUTCOME_STATUS.completed
  await Effect.runPromise(
    savedScripts.recordRun({
      slug,
      ok,
      ...(ok ? {} : { error: outcome.error.message })
    })
  ).catch(() => undefined)
}

export const flushStateLedgerOnOutcome = async (
  outcome: ScriptOutcome,
  ledger: RunStateLedger
): Promise<ScriptOutcome> => {
  if (outcome.status !== SCRIPT_OUTCOME_STATUS.completed) return outcome
  try {
    await ledger.flush()
    return outcome
  } catch (cause: unknown) {
    return {
      status: SCRIPT_OUTCOME_STATUS.failed,
      error: withScriptEffects(
        {
          code: "internal",
          message: errorMessage(cause, "Failed to commit script state"),
          retryable: true
        },
        outcome.tools
      ),
      tools: outcome.tools,
      calls: outcome.calls,
      logs: outcome.logs,
      phases: outcome.phases,
      agents: []
    }
  }
}

export const makeSubScriptRunner = (input: {
  readonly savedScripts: SavedScriptStore["Service"]
  readonly callStack: ReadonlyArray<string>
  readonly parentAllowed: ReadonlySet<string> | undefined
  readonly depth: number
  readonly parentToolCallId: string
  readonly callIdPrefix?: string | undefined
  readonly spaceScope: { readonly spaceId: string | null }
  readonly stateLedger: RunStateLedger
  readonly sharedLaunchBudget: SharedLaunchBudget
  readonly maxAgents: number
  readonly executionProfileHash: string
  readonly startedAtMs?: number | undefined
  readonly changesState?: ScriptOptions["changesState"]
  readonly describe?: ScriptOptions["describe"]
  readonly search?: ScriptOptions["search"]
  readonly list?: ScriptOptions["list"]
  readonly sdk?: ScriptOptions["sdk"]
  readonly concurrencyGroup?: ScriptOptions["concurrencyGroup"]
  readonly rlm?: ScriptOptions["rlm"]
  readonly decider?: ScriptOptions["decider"]
  readonly makeTool: (
    allowed: ReadonlySet<string> | undefined,
    ownerLabel: string
  ) => ScriptOptions["tool"]
  readonly agent: (
    request: ScriptAgentRequest,
    observer: ScriptAgentObserver
  ) => Promise<Schema.Json>
}): NonNullable<ScriptOptions["subScript"]> => {
  let subIndex = 0
  return async (request) => {
    if (input.depth >= MAX_SUBSCRIPT_DEPTH) {
      throw new Error(`Maximum sub-script nesting depth (${MAX_SUBSCRIPT_DEPTH}) exceeded`)
    }
    const child = await loadSavedScriptDetail(
      input.savedScripts,
      request.ref,
      request.signal,
      input.spaceScope
    )
    if (input.callStack.includes(child.slug)) {
      throw new Error(`Sub-script cycle detected: ${[...input.callStack, child.slug].join(" -> ")}`)
    }
    const childAllowed = allowedToolFilter(child.allowedTools, input.parentAllowed)
    const childStack = [...input.callStack, child.slug]
    const seq = subIndex++
    const childPrefix = `${input.callIdPrefix ?? ""}sub:${child.slug}:${seq}:`

    const childOutcome = await input.stateLedger.serializeInRun(child.slug, () =>
      executeScript({
        code: child.code,
        args: request.args,
        parentToolCallId: input.parentToolCallId,
        callIdPrefix: childPrefix,
        signal: request.signal,
        deadlineMs: request.deadlineMs,
        maxAgents: input.maxAgents,
        sharedLaunchBudget: input.sharedLaunchBudget,
        executionProfileHash: input.executionProfileHash,
        ...(input.startedAtMs === undefined ? {} : { startedAtMs: input.startedAtMs }),
        ...(input.changesState === undefined ? {} : { changesState: input.changesState }),
        ...(input.describe === undefined ? {} : { describe: input.describe }),
        ...(input.search === undefined ? {} : { search: input.search }),
        ...(input.list === undefined ? {} : { list: input.list }),
        ...(input.sdk === undefined ? {} : { sdk: input.sdk }),
        ...(input.concurrencyGroup === undefined
          ? {}
          : { concurrencyGroup: input.concurrencyGroup }),
        ...(input.rlm === undefined ? {} : { rlm: input.rlm }),
        ...(input.decider === undefined ? {} : { decider: input.decider }),
        tool: input.makeTool(childAllowed, `script "${child.slug}"`),
        agent: guardAgentCaller(childAllowed, `script "${child.slug}"`, input.agent),
        state: input.stateLedger.bridgeFor(child.slug),
        subScript: makeSubScriptRunner({
          ...input,
          callStack: childStack,
          parentAllowed: childAllowed,
          depth: input.depth + 1,
          callIdPrefix: childPrefix
        })
      })
    )

    await recordSavedScriptOutcome(input.savedScripts, child.slug, childOutcome)
    if (childOutcome.status === SCRIPT_OUTCOME_STATUS.completed) return childOutcome
    return {
      ...childOutcome,
      error: {
        ...childOutcome.error,
        message: `Sub-script "${child.slug}@v${child.version}" failed: ${childOutcome.error.message}`
      }
    }
  }
}
