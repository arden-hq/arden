import { ROLE } from "@arden-hq/std/message-vocabulary"
import { after, type Timer } from "@arden-hq/std/timer"
import { raceAbort } from "../abort.js"
import {
  callEndsTurn,
  DELIVERY_MODE,
  type ChatMessage,
  type DeliveryMode,
  type HeldToolCall,
  type PendingToolCall,
  type ToolCall,
  type ToolDisplayTitle,
  type ToolMeta,
  type ToolResult
} from "../contracts/index.js"
import { canRunInBackground } from "../contracts/helpers.js"
import { AgentInvariantError } from "../errors.js"
import { normalizeToolResult } from "../internal/validate.js"
import {
  launchReceipt,
  parseToolCalls,
  type BackgroundedCall,
  type CallSettlement,
  type DispatchOutput
} from "../tools/dispatch.js"
import type { HistoryBuffer } from "./history.js"
import type { Run, StepView } from "./run.js"
import { admitToolCalls, hookCall, loadDeferredCalls } from "./support.js"

type JobState =
  | { readonly kind: "pending"; readonly held: HeldToolCall | undefined }
  | { readonly kind: "settled"; readonly outcome: CallSettlement }
  | { readonly kind: "failed"; readonly cause: unknown }

interface BackgroundJob {
  readonly settled: Promise<void>
  readonly graceUntil: number
  state: JobState
}

interface BackgroundLaunch {
  readonly calls: ReadonlyArray<PendingToolCall>
  readonly metas: ReadonlyMap<string, ToolMeta>
  readonly recovered?: ReadonlyMap<string, Required<ToolResult>>
  readonly claimed?: ReadonlyMap<string, HeldToolCall>
}

export const isBackgroundCall = (
  call: PendingToolCall,
  meta: ToolMeta | undefined,
  mode: DeliveryMode
): boolean =>
  call.argumentError === undefined &&
  meta?.background === true &&
  canRunInBackground(meta) &&
  (mode === DELIVERY_MODE.message || call.toolCall.async === true)

export class BackgroundTools {
  private readonly jobs = new Map<string, BackgroundJob>()
  constructor(
    private readonly options: {
      readonly history: HistoryBuffer
      readonly signal: AbortSignal
      readonly clock: () => number
      readonly graceMs: number
      readonly checkpoint: () => Promise<void>
      readonly stop: () => void
      readonly execute: (input: {
        readonly call: PendingToolCall
        readonly messages: ReadonlyArray<ChatMessage>
        readonly appendMessages: (...messages: ReadonlyArray<ChatMessage>) => void
        readonly metas: ReadonlyMap<string, ToolMeta>
        readonly recovered: Promise<Required<ToolResult> | undefined>
      }) => Promise<DispatchOutput>
    }
  ) {}

  get pending(): boolean {
    return this.jobs.size > 0
  }

  readonly start = (id: string, lock: HeldToolCall["lock"]): boolean => {
    const job = this.jobs.get(id)
    if (job === undefined) return false
    job.state = {
      kind: "pending",
      held: {
        toolCallId: id,
        lock,
        stop: this.options.stop,
        result: job.settled.then(() => {
          if (job.state.kind !== "settled") return undefined
          const event = job.state.outcome.output.completions.find((item) => item.tool_id === id)
          return event === undefined
            ? undefined
            : {
                content: event.result,
                preview: event.preview,
                is_error: event.is_error,
                retryable: event.retryable,
                data: event.data,
                message_extras: event.message_extras,
                host: event.host,
                model_content: event.model_content
              }
        })
      }
    }
    return true
  }

  async pause(): Promise<{
    readonly running: ReadonlyArray<HeldToolCall>
    readonly paused: DispatchOutput["paused"]
  }> {
    const running: HeldToolCall[] = []
    for (const [id, { state }] of this.jobs) {
      if (state.kind !== "pending") continue
      if (state.held !== undefined) running.push(state.held)
      this.jobs.delete(id)
    }
    const { paused } = await this.drain()
    return { running, paused }
  }

  async launch(input: BackgroundLaunch): Promise<void> {
    if (input.calls.length === 0) return
    for (const call of input.calls) {
      const id = call.toolCall.id
      if (this.jobs.has(id)) continue
      if (
        this.options.history.messages.some(
          (message) => message.role === ROLE.tool && message.async_tool_launch?.call_id === id
        )
      ) {
        if (input.recovered === undefined)
          throw new AgentInvariantError(`Background tool call id was reused: ${id}`)
        continue
      }
      this.options.history.append(launchReceipt(id))
    }
    await this.options.checkpoint()
    for (const call of input.calls) {
      const id = call.toolCall.id
      if (this.jobs.has(id)) continue
      const snapshot = this.options.history.messages
      const produced: ChatMessage[] = []
      const claimed = input.claimed?.get(id)
      const recovered =
        claimed === undefined
          ? Promise.resolve(input.recovered?.get(id))
          : claimed.result.then((result) =>
              result === undefined ? undefined : normalizeToolResult(result)
            )
      this.track(
        call,
        this.options.clock() + this.options.graceMs,
        this.options
          .execute({
            call,
            messages: snapshot,
            appendMessages: (...items) => {
              produced.push(...items)
            },
            metas: input.metas,
            recovered
          })
          .then((output) => ({ output, messages: produced })),
        claimed
      )
    }
  }

  adopt(backgrounded: BackgroundedCall): void {
    this.track(backgrounded.call, 0, backgrounded.settled)
    this.start(backgrounded.call.toolCall.id, backgrounded.lock)
  }

  private track(
    call: PendingToolCall,
    graceUntil: number,
    settled: Promise<CallSettlement>,
    held?: HeldToolCall
  ): void {
    const id = call.toolCall.id
    const job: BackgroundJob = {
      graceUntil,
      state: { kind: "pending", held },
      settled: settled.then(
        (outcome) => {
          job.state = { kind: "settled", outcome }
        },
        (cause: unknown) => {
          job.state = { kind: "failed", cause }
        }
      )
    }
    this.jobs.set(id, job)
  }

  async drain(
    options: {
      readonly grace?: boolean
      readonly wait?: boolean
      readonly wake?: Promise<void>
    } = {}
  ): Promise<DispatchOutput> {
    if (options.grace === true) await this.awaitGrace()
    if (
      options.wait === true &&
      this.jobs.size > 0 &&
      ![...this.jobs.values()].some((job) => job.state.kind !== "pending")
    ) {
      const completion = Promise.race([
        ...[...this.jobs.values()].map((job) => job.settled),
        ...(options.wake === undefined ? [] : [options.wake])
      ])
      await raceAbort(completion, this.options.signal)
    }
    let changed = false
    const completions: DispatchOutput["completions"][number][] = []
    const paused: DispatchOutput["paused"][number][] = []
    for (const [id, job] of this.jobs) {
      if (job.state.kind === "failed") throw job.state.cause
      if (job.state.kind === "pending") continue
      changed = true
      this.options.history.append(...job.state.outcome.messages)
      completions.push(...job.state.outcome.output.completions)
      paused.push(...job.state.outcome.output.paused)
      this.jobs.delete(id)
    }
    if (changed) await this.options.checkpoint()
    return { completions, paused }
  }

  private async awaitGrace(): Promise<void> {
    const now = this.options.clock()
    const fresh = [...this.jobs.values()].filter(
      (job) => job.state.kind === "pending" && job.graceUntil > now
    )
    if (fresh.length === 0) return
    const closesInMs = Math.max(...fresh.map((job) => job.graceUntil)) - now
    let timeout: Timer | undefined
    try {
      await raceAbort(
        Promise.race([
          Promise.all(fresh.map((job) => job.settled)),
          new Promise<void>((resolve) => {
            timeout = after(closesInMs, resolve)
          })
        ]),
        this.options.signal
      )
    } finally {
      timeout?.cancel()
    }
  }
}

export const pendingBackgroundCalls = (
  messages: ReadonlyArray<ChatMessage>,
  options: { readonly displayTitle?: ToolDisplayTitle | undefined } = {}
): ReadonlyArray<PendingToolCall> => {
  const launched = new Set<string>()
  const answered = new Set<string>()
  for (const message of messages) {
    if (message.role !== ROLE.tool) continue
    if (message.async_tool_launch !== undefined) launched.add(message.async_tool_launch.call_id)
    else answered.add(message.tool_call_id)
  }
  return parseToolCalls(
    messages.flatMap((message) =>
      message.role === ROLE.assistant
        ? (message.tool_calls ?? []).filter(
            (call) => launched.has(call.id) && !answered.has(call.id)
          )
        : []
    ),
    options.displayTitle
  )
}

export interface StreamedToolResults {
  readonly ids: ReadonlySet<string>
  readonly output: DispatchOutput
}

type StreamedSettlement =
  | {
      readonly kind: "completed"
      readonly output: DispatchOutput
      readonly messages: ReadonlyArray<ChatMessage>
    }
  | {
      readonly kind: "failed"
      readonly cause: unknown
      readonly messages: ReadonlyArray<ChatMessage>
    }

export class StreamingTools {
  private readonly ids = new Set<string>()
  private readonly pending: Array<Promise<StreamedSettlement>> = []

  constructor(
    private readonly options: {
      readonly run: Run
      readonly view: StepView
      readonly reserveToolCall: () => boolean
      readonly execute: (
        call: PendingToolCall,
        messages: ReadonlyArray<ChatMessage>,
        appendMessages: (...messages: ReadonlyArray<ChatMessage>) => void
      ) => Promise<DispatchOutput>
    }
  ) {}

  async start(raw: ToolCall, checkpoint: () => Promise<void>): Promise<void> {
    const { run, view } = this.options
    const meta = view.metas.get(raw.function.name)
    if (this.ids.has(raw.id)) return
    const { calls, deferredNames } = admitToolCalls({
      rawCalls: [raw],
      view,
      displayTitle: run.wiring.toolset.displayTitle
    })
    const call = calls[0]
    if (call === undefined || callEndsTurn(meta, call.args) || !this.options.reserveToolCall())
      return
    await loadDeferredCalls({
      calls,
      deferredNames,
      load: (names) => run.wiring.toolset.load(names)
    })
    await checkpoint()
    this.ids.add(raw.id)
    if (isBackgroundCall(call, meta, view.asyncMode)) {
      await run.background.launch({ calls: [call], metas: view.metas })
      return
    }
    const snapshot = run.messages
    const produced: ChatMessage[] = []
    this.pending.push(
      this.options
        .execute(call, snapshot, (...items) => {
          produced.push(...items)
        })
        .then(
          (output): StreamedSettlement => ({ kind: "completed", output, messages: produced }),
          (cause: unknown): StreamedSettlement => ({ kind: "failed", cause, messages: produced })
        )
    )
  }

  async settle(): Promise<StreamedToolResults> {
    const completions: Array<DispatchOutput["completions"][number]> = []
    const paused: Array<DispatchOutput["paused"][number]> = []
    const settlements = await Promise.all(this.pending)
    for (const settled of settlements) this.options.run.history.append(...settled.messages)
    const failed = settlements.find((settled) => settled.kind === "failed")
    if (failed !== undefined) throw failed.cause
    for (const settled of settlements) {
      if (settled.kind === "failed") continue
      completions.push(...settled.output.completions)
      paused.push(...settled.output.paused)
    }
    if (this.pending.length > 0) {
      await this.options.run.history.checkpoint((messages, change) =>
        hookCall("onCheckpoint", () =>
          this.options.run.wiring.hooks.onCheckpoint?.(messages, change)
        )
      )
    }
    return { ids: this.ids, output: { completions, paused } }
  }
}
