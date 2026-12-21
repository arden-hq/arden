import { ROLE } from "@arden-hq/std/message-vocabulary"
import { callIds } from "../persistence/context-vm/model.js"
import type { ContextCompactionSnapshot } from "../persistence/compaction/store.js"
import type { StoredMessageEnvelope } from "../persistence/transcript/model.js"
import type { CompactionPlan } from "./planner.js"

const SOFT_COMPACTION_RATIO = 0.7
const MAX_IN_FLIGHT = 64

export const COMPACTION_MODE = {
  asyncInflight: "async_inflight",
  syncBlocking: "sync_blocking",
  none: "none"
} as const
export type CompactionMode = (typeof COMPACTION_MODE)[keyof typeof COMPACTION_MODE]

export const softCompactionTrigger = (compactionTrigger: number): number =>
  Math.floor(compactionTrigger * SOFT_COMPACTION_RATIO)

export interface InFlightJob {
  readonly sessionId: string
  readonly generation: number
  readonly snapshot: ContextCompactionSnapshot
  readonly plan: CompactionPlan
  readonly cancel: () => void
  readonly settled: Promise<InFlightOutcome>
}

export type InFlightOutcome =
  | { readonly kind: "summarized"; readonly summary: string }
  | { readonly kind: "failed"; readonly cause: unknown }

export type InFlightEntry =
  | { readonly kind: "running"; readonly job: InFlightJob }
  | { readonly kind: "settled"; readonly job: InFlightJob; readonly summary: string }

export type InFlightRebase =
  | { readonly kind: "rebased"; readonly plan: CompactionPlan }
  | { readonly kind: "stale"; readonly reason: string }

export class InFlightCompactions {
  private readonly entries = new Map<string, InFlightEntry>()

  current(sessionId: string): InFlightEntry | undefined {
    return this.entries.get(sessionId)
  }

  start(input: {
    readonly snapshot: ContextCompactionSnapshot
    readonly plan: CompactionPlan
    readonly stopWhen: AbortSignal
    readonly summarize: (signal: AbortSignal) => Promise<string>
  }): InFlightJob | undefined {
    const sessionId = input.snapshot.sessionId
    if (input.stopWhen.aborted || this.entries.has(sessionId)) return undefined
    const controller = new AbortController()
    const stop = () => this.discard(sessionId, job)
    const cancel = () => {
      input.stopWhen.removeEventListener("abort", stop)
      controller.abort()
    }
    const settled = Promise.resolve()
      .then(() => {
        controller.signal.throwIfAborted()
        return input.summarize(controller.signal)
      })
      .then(
        (summary): InFlightOutcome => ({ kind: "summarized", summary }),
        (cause: unknown): InFlightOutcome => ({ kind: "failed", cause })
      )
    const job: InFlightJob = {
      sessionId,
      generation: input.snapshot.contextGeneration,
      snapshot: input.snapshot,
      plan: input.plan,
      cancel,
      settled
    }
    this.entries.set(sessionId, { kind: "running", job })
    input.stopWhen.addEventListener("abort", stop, { once: true })
    void settled.then((outcome) => {
      if (this.entries.get(sessionId)?.job !== job) return
      if (outcome.kind === "failed") this.discard(sessionId, job)
      else this.entries.set(sessionId, { kind: "settled", job, summary: outcome.summary })
    })
    if (this.entries.size > MAX_IN_FLIGHT) {
      const oldest = this.entries.keys().next()
      if (!oldest.done) this.discard(oldest.value)
    }
    return job
  }

  async await(job: InFlightJob, signal: AbortSignal): Promise<InFlightOutcome> {
    const stop = () => this.discard(job.sessionId, job)
    if (signal.aborted) stop()
    else signal.addEventListener("abort", stop, { once: true })
    try {
      return await job.settled
    } finally {
      signal.removeEventListener("abort", stop)
    }
  }

  close(): void {
    for (const sessionId of this.entries.keys()) this.discard(sessionId)
  }

  discard(sessionId: string, job?: InFlightJob): void {
    const entry = this.entries.get(sessionId)
    if (entry === undefined || (job !== undefined && entry.job !== job)) return
    this.entries.delete(sessionId)
    entry.job.cancel()
  }
}

export const rebaseInFlight = (
  job: Pick<InFlightJob, "generation" | "snapshot" | "plan">,
  fresh: Pick<
    ContextCompactionSnapshot,
    "contextGeneration" | "messages" | "runId" | "contextVmVersion" | "activeMessageIds"
  >,
  pendingCallIds: ReadonlySet<string> = new Set()
): InFlightRebase => {
  if (fresh.runId !== job.snapshot.runId) return { kind: "stale", reason: "active run changed" }
  if (fresh.contextVmVersion !== job.snapshot.contextVmVersion)
    return { kind: "stale", reason: "pending context edits changed" }
  if (fresh.contextGeneration !== job.generation)
    return { kind: "stale", reason: "context generation changed" }
  const before = job.snapshot.messages
  const summarized = job.plan.source
  if (
    job.snapshot.activeMessageIds.some((id, index) => fresh.activeMessageIds[index] !== id) ||
    fresh.messages.length < before.length ||
    summarized.some((message, index) => fresh.messages[index]?.message_id !== message.message_id)
  )
    return { kind: "stale", reason: "active context no longer starts with the summarized snapshot" }
  const summarizedCalls = new Set(summarized.flatMap(toolCallIds))
  if ([...pendingCallIds].some((id) => summarizedCalls.has(id)))
    return { kind: "stale", reason: "a summarized call is now pending" }
  const beforeIds = new Set(before.map((message) => message.message_id))
  const answersSummarized = fresh.messages
    .filter((message) => !beforeIds.has(message.message_id))
    .some(
      (message) =>
        message.role === ROLE.tool &&
        typeof message.tool_call_id === "string" &&
        summarizedCalls.has(message.tool_call_id)
    )
  if (answersSummarized)
    return { kind: "stale", reason: "a newer tool result answers a summarized call" }
  return {
    kind: "rebased",
    plan: { ...job.plan, tail: fresh.messages.slice(job.plan.source.length) }
  }
}

const toolCallIds = (message: StoredMessageEnvelope): ReadonlyArray<string> =>
  message.role === ROLE.assistant ? callIds(message.tool_calls) : []
