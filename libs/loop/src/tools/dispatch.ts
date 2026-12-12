import { errorMessage } from "@arden-hq/std/errors"
import { isRecord } from "@arden-hq/std/json"
import { parseJsonText } from "@arden-hq/std/json-text"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { toolDisplayTitle } from "@arden-hq/std/text"
import { after, type Timer } from "@arden-hq/std/timer"
import { abortError, isAbortError, raceAbort } from "../abort.js"
import {
  callEndsTurn,
  type AgentEvent,
  type ChatMessage,
  type ContentBlock,
  type HeldToolCall,
  type PendingToolCall,
  type ToolArgumentErrorCode,
  type ToolCall,
  type ToolCallMiddleware,
  type ToolCallRequest,
  type ToolCompleted,
  type ToolDisplayTitle,
  type ToolMeta,
  type ToolPaused,
  type ToolPhase,
  type ToolProgressUpdate,
  type ToolResult,
  type ToolStarted,
  type Toolset
} from "../contracts/index.js"
import { canRunInBackground, isToolPaused, messageId } from "../contracts/helpers.js"
import { failedToolResult, PauseRequested, ToolExecutionError, toToolFailure } from "../errors.js"
import {
  makeFairReadWriteLock,
  type FairReadWriteLock,
  type Semaphore
} from "../internal/concurrency.js"
import { EventQueue } from "../internal/stream.js"
import { normalizeToolResult } from "../internal/validate.js"

const ROOT = { depth: 0, parent_id: null } as const

export const withToolDisplayTitleParameter = (
  parameters: Readonly<Record<string, unknown>>,
  toolName: string,
  displayTitle: ToolDisplayTitle
): Readonly<Record<string, unknown>> => {
  const current = parameters.properties
  if (current !== undefined && !isRecord(current))
    throw new TypeError(`Tool '${toolName}' has non-object JSON Schema properties`)
  const properties = current ?? {}
  if (Object.hasOwn(properties, displayTitle.argument))
    throw new TypeError(`Tool '${toolName}' uses reserved argument '${displayTitle.argument}'`)
  const required = parameters.required ?? []
  if (!Array.isArray(required))
    throw new TypeError(`Tool '${toolName}' has a non-array JSON Schema required list`)
  return {
    ...parameters,
    properties: {
      [displayTitle.argument]: {
        type: "string",
        maxLength: displayTitle.maxLength,
        description:
          'What this call is doing, in 2-6 words in the -ing form, naming the specific thing: "Reading the Kev notes", "Searching for RunPod pricing". Shown to the user; it does not change what the tool does.'
      },
      ...properties
    },
    required: [displayTitle.argument, ...required]
  }
}

export const sanitizeToolDisplayTitle = (
  value: unknown,
  displayTitle: ToolDisplayTitle
): string | undefined => toolDisplayTitle(value, displayTitle.maxLength)

export const splitToolArguments = (
  args: Readonly<Record<string, unknown>>,
  persistedTitle: unknown,
  displayTitle: ToolDisplayTitle | undefined
): { readonly args: Readonly<Record<string, unknown>>; readonly displayTitle?: string } => {
  if (displayTitle === undefined) return { args }
  const title =
    sanitizeToolDisplayTitle(args[displayTitle.argument], displayTitle) ??
    sanitizeToolDisplayTitle(persistedTitle, displayTitle)
  return {
    args: Object.fromEntries(Object.entries(args).filter(([k]) => k !== displayTitle.argument)),
    ...(title === undefined ? {} : { displayTitle: title })
  }
}

const EXPECTS_PROP = /(?:property name|property\s+name|expected ['"]?\})/i

const malformedJsonMessage = (source: string, cause: unknown): string => {
  const detail = errorMessage(cause)
  const explicitPos = /position\s+(\d+)/i.exec(detail)?.[1]
  let pos = 0
  if (explicitPos !== undefined) pos = Number(explicitPos)
  else if (/(?:unexpected\s+(?:eof|end)|unexpected end)/i.test(detail)) pos = source.length
  else if (EXPECTS_PROP.test(detail))
    pos = Math.max(0, Math.max(source.lastIndexOf(","), source.lastIndexOf("{")) + 1)
  let reason = detail.replace(/\s+at position\s+\d+.*$/i, "")
  if (EXPECTS_PROP.test(detail)) reason = "Expecting property name enclosed in double quotes"
  else if (/(?:unexpected\s+(?:eof|end))/i.test(detail)) reason = "Expecting value"
  return `Malformed JSON at character ${pos}: ${reason}. Retry the tool call with one valid JSON object matching its schema.`
}

export const parseToolCalls = (
  calls: ReadonlyArray<ToolCall>,
  displayTitleArg: ToolDisplayTitle | undefined
): ReadonlyArray<PendingToolCall> =>
  calls.map((toolCall) => {
    const raw = toolCall.function.arguments
    if (raw.length === 0) {
      const displayTitle =
        displayTitleArg === undefined
          ? undefined
          : sanitizeToolDisplayTitle(toolCall.display_title, displayTitleArg)
      return {
        toolCall,
        name: toolCall.function.name,
        args: {},
        ...(displayTitle === undefined ? {} : { displayTitle })
      }
    }
    let decoded: unknown
    try {
      decoded = parseJsonText(raw)
    } catch (cause) {
      return {
        toolCall,
        name: toolCall.function.name,
        args: {},
        argumentError: { code: "invalid_tool_arguments", message: malformedJsonMessage(raw, cause) }
      }
    }
    if (!isRecord(decoded)) {
      return {
        toolCall,
        name: toolCall.function.name,
        args: {},
        argumentError: {
          code: "invalid_tool_arguments",
          message:
            "Tool arguments must be a JSON object. Retry the tool call with one valid JSON object matching its schema."
        }
      }
    }
    const projected = splitToolArguments(decoded, toolCall.display_title, displayTitleArg)
    return {
      toolCall,
      name: toolCall.function.name,
      args: projected.args,
      ...(projected.displayTitle === undefined ? {} : { displayTitle: projected.displayTitle })
    }
  })

export const gateUnavailableCalls = (
  calls: ReadonlyArray<PendingToolCall>,
  advertisedNames: ReadonlySet<string>,
  visibleNames: ReadonlyArray<string>
): ReadonlyArray<PendingToolCall> => {
  let visible = "none"
  if (visibleNames.length > 0 && visibleNames.length <= 10) visible = visibleNames.join(", ")
  else if (visibleNames.length > 10)
    visible = `${visibleNames.slice(0, 10).join(", ")}, ... (${visibleNames.length} tools total)`
  return calls.map((call) =>
    call.argumentError !== undefined || advertisedNames.has(call.name)
      ? call
      : {
          ...call,
          argumentError: {
            code: "unavailable_tool" as const,
            message: `Tool '${call.name}' is not available in this step: it is not in the current tool list. Use one of: ${visible}.`
          }
        }
  )
}

interface ResolvedCall {
  readonly call: PendingToolCall
  readonly meta: ToolMeta
}

const callHost = (r: ResolvedCall): Readonly<Record<string, unknown>> => ({
  ...(r.meta.host ?? {}),
  ...(r.call.displayTitle === undefined ? {} : { display_title: r.call.displayTitle })
})

const startedEvent = (r: ResolvedCall, timestamp: number): ToolStarted => ({
  ...ROOT,
  timestamp,
  _tag: "ToolStarted",
  tool_id: r.call.toolCall.id,
  name: r.call.name,
  args: { ...r.call.args },
  host: callHost(r)
})

const completedEvent = (
  r: ResolvedCall,
  result: ToolResult,
  durationMs: number
): ToolCompleted => ({
  ...ROOT,
  _tag: "ToolCompleted",
  tool_id: r.call.toolCall.id,
  name: r.call.name,
  result: result.content,
  preview: result.preview,
  duration_ms: durationMs,
  is_error: result.is_error ?? false,
  data: result.data ?? null,
  retryable: result.retryable ?? null,
  message_extras: { ...(result.message_extras ?? {}) },
  host: { ...callHost(r), ...(result.host ?? {}) },
  model_content: result.model_content ?? [],
  ends_turn: callEndsTurn(r.meta, r.call.args)
})

const pausedEvent = (r: ResolvedCall, pause: PauseRequested): ToolPaused => ({
  ...ROOT,
  _tag: "ToolPaused",
  tool_id: r.call.toolCall.id,
  name: r.call.name,
  args: { ...r.call.args },
  reason: pause.reason,
  detail: pause.detail ?? ""
})

export interface ToolConcurrency {
  readonly groups: Map<string, FairReadWriteLock>
  readonly stateChanges: Semaphore
  readonly semaphore: Semaphore
}

export interface DispatchInput extends ToolConcurrency {
  readonly messages: ReadonlyArray<ChatMessage>
  readonly appendMessages: (...messages: ReadonlyArray<ChatMessage>) => void
  readonly calls: ReadonlyArray<PendingToolCall>
  readonly rawCalls: ReadonlyArray<ToolCall>
  readonly metas: ReadonlyMap<string, ToolMeta>
  readonly toolset: Toolset
  readonly start?: (id: string, lock: HeldToolCall["lock"]) => boolean
  readonly beforeExecute?: () => Promise<ToolResult | undefined>
  readonly middleware: ReadonlyArray<ToolCallMiddleware>
  readonly clock: () => number
  readonly signal: AbortSignal
  readonly emit: (event: AgentEvent) => Promise<void>
  readonly tryEmit?: (event: AgentEvent) => boolean
  readonly recoveredResults?: ReadonlyMap<string, Required<ToolResult>>
  readonly rejection?: ToolResult
  readonly background?: {
    readonly afterMs: number
    readonly signal: AbortSignal
    readonly adopt: (call: BackgroundedCall) => void
  }
}

export interface DispatchOutput {
  readonly completions: ReadonlyArray<ToolCompleted>
  readonly paused: ReadonlyArray<ToolPaused>
}

export interface CallSettlement {
  readonly output: DispatchOutput
  readonly messages: ReadonlyArray<ChatMessage>
}

export interface BackgroundedCall {
  readonly call: PendingToolCall
  readonly lock: HeldToolCall["lock"]
  readonly settled: Promise<CallSettlement>
}

export const launchReceipt = (id: string): ChatMessage => ({
  role: ROLE.tool,
  message_id: `async-launch:${id}`,
  tool_call_id: id,
  async_tool_launch: { call_id: id },
  content:
    "This is still running in the background. Let the user know in a few words what you started, then end your turn; it will come back to you when it's done."
})

type Settlement =
  | { readonly kind: "event"; readonly event: ToolCompleted | ToolPaused }
  | { readonly kind: "cancelled" }
  | { readonly kind: "backgrounded"; readonly toolId: string }

export const CANCELLED_TOOL_RESULT = "Tool call cancelled."

const MISSING_RESULT =
  "Tool result unexpectedly missing — this is an internal error, not proof the tool did not run. Check the target's current state before retrying."
const ARG_PREVIEW: Record<ToolArgumentErrorCode, string> = {
  invalid_tool_arguments: "Invalid tool arguments",
  unavailable_tool: "Tool unavailable"
}

export const decorateToolResult = (
  request: ToolCallRequest,
  result: ToolResult,
  toolset: Toolset
): Required<ToolResult> => {
  const normalized = normalizeToolResult(result)
  if (toolset.decorateResult === undefined) return normalized
  try {
    return normalizeToolResult(toolset.decorateResult(request, normalized))
  } catch {
    return normalized
  }
}

const appendResults = (
  append: (...messages: ReadonlyArray<ChatMessage>) => void,
  rawCalls: ReadonlyArray<ToolCall>,
  results: ReadonlyMap<string, string>,
  extras: ReadonlyMap<string, Readonly<Record<string, unknown>>>,
  modelContent: ReadonlyMap<string, ReadonlyArray<ContentBlock>>,
  missingContent: string,
  skipIds: ReadonlySet<string>,
  receiptIds: ReadonlySet<string> = new Set()
): void => {
  const appended: ChatMessage[] = []
  for (const call of rawCalls) {
    if (skipIds.has(call.id)) continue
    if (receiptIds.has(call.id)) {
      appended.push(launchReceipt(call.id))
      continue
    }
    const media = modelContent.get(call.id) ?? []
    appended.push({
      ...extras.get(call.id),
      message_id: messageId("tool"),
      role: ROLE.tool,
      tool_call_id: call.id,
      content: results.get(call.id) ?? missingContent,
      ...(media.length === 0 ? {} : { model_content: media })
    })
  }
  if (appended.length > 0) append(...appended)
}

const executeCall = async (
  resolved: ResolvedCall,
  input: DispatchInput,
  startedAt: number,
  hooks: Pick<ToolCallRequest, "phase" | "backgrounded">
): Promise<Settlement> => {
  let settledCall = false
  const baseRequest: ToolCallRequest = {
    name: resolved.call.name,
    args: structuredClone(resolved.call.args),
    toolCallId: resolved.call.toolCall.id,
    signal: input.signal,
    messages: input.messages
  }
  const elapsed = () => Math.max(0, Math.trunc(input.clock() - startedAt))
  try {
    if (input.signal.aborted) return { kind: "cancelled" }
    await input.emit(startedEvent(resolved, startedAt))
    if (resolved.call.argumentError !== undefined) {
      const result = decorateToolResult(
        baseRequest,
        {
          content: resolved.call.argumentError.message,
          preview: ARG_PREVIEW[resolved.call.argumentError.code],
          is_error: true,
          retryable: false
        },
        input.toolset
      )
      return { kind: "event", event: completedEvent(resolved, result, elapsed()) }
    }
    const request: ToolCallRequest = {
      ...baseRequest,
      ...hooks,
      ...(input.beforeExecute === undefined ? {} : { beforeExecute: input.beforeExecute }),
      emit: (update: ToolProgressUpdate): void => {
        try {
          if (settledCall || input.signal.aborted || typeof update?.message !== "string") return
          const event: AgentEvent = {
            ...ROOT,
            _tag: "ToolProgress",
            tool_call_id: resolved.call.toolCall.id,
            name: resolved.call.name,
            message: update.message,
            ...(update.data === undefined ? {} : { data: structuredClone(update.data) })
          }
          if (input.tryEmit !== undefined) input.tryEmit(event)
          else void input.emit(event).catch(() => undefined)
        } catch {}
      }
    }
    const dispatchMw = (idx: number, current: ToolCallRequest): Promise<ToolResult> => {
      const fn = input.middleware[idx]
      if (fn !== undefined) return Promise.resolve(fn(current, (next) => dispatchMw(idx + 1, next)))
      return (async () => {
        const refusal = await current.beforeExecute?.()
        if (refusal !== undefined)
          return normalizeToolResult(
            await (input.toolset.settleRefusal?.(current, refusal) ?? refusal)
          )
        return normalizeToolResult(await input.toolset.execute(current))
      })()
    }
    let outcome: ToolResult
    try {
      outcome = await dispatchMw(0, request)
    } catch (cause) {
      throw toToolFailure(cause)
    }
    return {
      kind: "event",
      event: completedEvent(
        resolved,
        decorateToolResult(request, outcome, input.toolset),
        elapsed()
      )
    }
  } catch (cause) {
    if (input.signal.aborted) return { kind: "cancelled" }
    const failure = toToolFailure(cause)
    if (failure instanceof PauseRequested)
      return { kind: "event", event: pausedEvent(resolved, failure) }
    const sanitized = normalizeToolResult(
      failure instanceof ToolExecutionError
        ? failedToolResult(failure)
        : {
            content: `Tool execution failed unexpectedly. Diagnostic reference: tool-call:${resolved.call.toolCall.id}. Check the target's current state before retrying.`,
            preview: "Tool execution failed",
            is_error: true,
            retryable: false
          }
    )
    return {
      kind: "event",
      event: completedEvent(
        resolved,
        decorateToolResult(baseRequest, sanitized, input.toolset),
        elapsed()
      )
    }
  } finally {
    settledCall = true
  }
}

const groupFor = (limits: ToolConcurrency, key: string): FairReadWriteLock => {
  const group = limits.groups.get(key) ?? makeFairReadWriteLock()
  limits.groups.set(key, group)
  return group
}

export const claimToolExecution = (limits: ToolConcurrency, held: HeldToolCall): void => {
  const hold = (permit: Promise<() => void>) => {
    void permit.then((release) => held.result.then(release, release))
  }
  hold(limits.semaphore.acquire())
  hold(groupFor(limits, held.lock.group).acquire(held.lock.mode !== "read"))
  if (held.lock.mode === "ordered_write") hold(limits.stateChanges.acquire())
}

const executeOne = async (resolved: ResolvedCall, input: DispatchInput): Promise<Settlement> => {
  const changesState = resolved.meta.changes_state === true
  const group = resolved.meta.concurrency_group ?? resolved.call.name
  const unorder = changesState ? await input.stateChanges.acquire() : undefined
  let unlock: (() => void) | undefined
  let release: (() => void) | undefined
  let handedOff = false
  try {
    unlock = await groupFor(input, group).acquire(changesState)
    release = await input.semaphore.acquire()
    if (
      input.start?.(resolved.call.toolCall.id, {
        group,
        mode: changesState ? "ordered_write" : "read"
      }) === false
    )
      return { kind: "cancelled" }
    const startedAt = input.clock()
    const bg =
      canRunInBackground(resolved.meta) && resolved.call.argumentError === undefined
        ? input.background
        : undefined
    if (bg === undefined) return await executeCall(resolved, input, startedAt, {})
    let timer: Timer | undefined
    let stopped = false
    let expire = (): void => {}
    const expired = new Promise<"expired">((r) => (expire = () => r("expired")))
    const budgetMs = Math.max(bg.afterMs, resolved.meta.foreground_budget_ms ?? bg.afterMs)
    const phase = (p: ToolPhase): void => {
      timer?.cancel()
      if (!stopped && p !== "waiting" && Number.isFinite(budgetMs)) timer = after(budgetMs, expire)
    }
    let moved = (): void => {}
    const backgrounded = new Promise<void>((r) => (moved = r))
    phase("executing")
    const execution = executeCall(resolved, input, startedAt, { phase, backgrounded })
    const first = await Promise.race([execution, expired])
    stopped = true
    timer?.cancel()
    if (first !== "expired") return first
    handedOff = true
    const doneRelease = release
    const doneUnlock = unlock
    void execution.finally(() => {
      doneRelease()
      doneUnlock()
    })
    moved()
    bg.adopt({
      call: resolved.call,
      lock: { group, mode: changesState ? "write" : "read" },
      settled: execution.then(async (settlement): Promise<CallSettlement> => {
        if (settlement.kind !== "event") throw abortError()
        await input.emit(settlement.event)
        if (isToolPaused(settlement.event))
          return { output: { completions: [], paused: [settlement.event] }, messages: [] }
        const messages: ChatMessage[] = []
        const id = settlement.event.tool_id
        appendResults(
          (...items) => messages.push(...items),
          [resolved.call.toolCall],
          new Map([[id, settlement.event.result]]),
          new Map(
            Object.keys(settlement.event.message_extras).length > 0
              ? [[id, settlement.event.message_extras]]
              : []
          ),
          new Map(
            settlement.event.model_content.length > 0 ? [[id, settlement.event.model_content]] : []
          ),
          MISSING_RESULT,
          new Set()
        )
        return { output: { completions: [settlement.event], paused: [] }, messages }
      })
    })
    return { kind: "backgrounded", toolId: resolved.call.toolCall.id }
  } finally {
    if (!handedOff) {
      release?.()
      unlock?.()
    }
    unorder?.()
  }
}

export const dispatchToolCalls = async (input: DispatchInput): Promise<DispatchOutput> => {
  const results = new Map<string, string>()
  const extras = new Map<string, Readonly<Record<string, unknown>>>()
  const modelContent = new Map<string, ReadonlyArray<ContentBlock>>()
  const pausedIds = new Set<string>()
  const backgroundedIds = new Set<string>()
  const completions: ToolCompleted[] = []
  const pausedEvents: ToolPaused[] = []
  const resolved: ResolvedCall[] = input.calls.map((call) => ({
    call,
    meta: input.metas.get(call.name) ?? { name: call.name }
  }))

  for (const [toolId, result] of input.recoveredResults ?? []) {
    results.set(toolId, result.content)
    if (Object.keys(result.message_extras).length > 0) extras.set(toolId, result.message_extras)
    if (result.model_content.length > 0) modelContent.set(toolId, result.model_content)
  }

  const record = (event: ToolCompleted | ToolPaused): void => {
    if (isToolPaused(event)) {
      pausedIds.add(event.tool_id)
      pausedEvents.push(event)
      return
    }
    completions.push(event)
    results.set(event.tool_id, event.result)
    if (Object.keys(event.message_extras).length > 0)
      extras.set(event.tool_id, event.message_extras)
    if (event.model_content.length > 0) modelContent.set(event.tool_id, event.model_content)
  }

  let aborted = false
  const settle = (): void =>
    appendResults(
      input.appendMessages,
      input.rawCalls,
      results,
      extras,
      modelContent,
      aborted || input.signal.aborted ? CANCELLED_TOOL_RESULT : MISSING_RESULT,
      pausedIds,
      backgroundedIds
    )

  try {
    if (input.rejection !== undefined) {
      for (const item of resolved) {
        await input.emit(startedEvent(item, input.clock()))
        const req: ToolCallRequest = {
          name: item.call.name,
          args: structuredClone(item.call.args),
          toolCallId: item.call.toolCall.id,
          signal: input.signal,
          messages: input.messages
        }
        const event = completedEvent(
          item,
          decorateToolResult(req, input.rejection, input.toolset),
          0
        )
        record(event)
        await input.emit(event)
      }
    } else {
      const settled = new EventQueue<Settlement>(Number.POSITIVE_INFINITY)
      const controller = new AbortController()
      const forwardAbort = () => controller.abort()
      if (input.signal.aborted) {
        aborted = true
        forwardAbort()
      } else input.signal.addEventListener("abort", forwardAbort, { once: true })
      const following: Array<Promise<unknown>> = []
      const bg = input.background
      const batchInput: DispatchInput = {
        ...input,
        signal: controller.signal,
        ...(bg === undefined
          ? {}
          : {
              background: {
                ...bg,
                adopt: (call) => {
                  following.push(call.settled)
                  bg.adopt(call)
                }
              }
            })
      }
      try {
        for (const item of resolved) {
          void executeOne(item, batchInput)
            .then((s) => settled.push(s))
            .catch(() => settled.push({ kind: "cancelled" }))
        }
        for (let remaining = resolved.length; remaining > 0;) {
          const next = await raceAbort(settled.next(), input.signal)
          if (next.done) break
          remaining -= 1
          if (next.value.kind === "cancelled") continue
          if (next.value.kind === "backgrounded") {
            backgroundedIds.add(next.value.toolId)
            continue
          }
          record(next.value.event)
          await input.emit(next.value.event)
        }
      } catch (cause) {
        if (input.signal.aborted) aborted = true
        else throw cause
      } finally {
        input.signal.removeEventListener("abort", forwardAbort)
        if (bg !== undefined && following.length > 0) {
          if (bg.signal.aborted) forwardAbort()
          bg.signal.addEventListener("abort", forwardAbort, { once: true })
          void Promise.allSettled(following).then(() =>
            bg.signal.removeEventListener("abort", forwardAbort)
          )
        }
      }
    }
  } catch (cause) {
    if (input.signal.aborted || isAbortError(cause)) {
      aborted = true
      settle()
    }
    throw cause
  }
  settle()
  if (aborted) throw abortError()
  return { completions, paused: pausedEvents }
}
