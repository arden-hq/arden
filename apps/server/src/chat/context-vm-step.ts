import {
  CANONICAL_HISTORY_RESULT,
  type CanonicalHistoryStep,
  type ChatMessage
} from "@arden-hq/loop"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { randomUUID } from "node:crypto"
import {
  CONTEXT_VM_MODE,
  CONTEXT_VM_SOURCE,
  pinBlockContent,
  isCollapseBlock,
  isPinBlock,
  placeCollapsedBlocks,
  estimatePinTokens,
  untrackedPinBlocks,
  blockText,
  pinIdOf,
  type ContextPin,
  type ContextVmState
} from "../persistence/context-vm/model.js"
import { currentIso, currentMillis } from "../runtime/clock.js"
import type { ChatRunnerInput, ChatRunnerMessage } from "./runner-contract.js"

export interface ContextVmLoopPort {
  readonly state: (sessionId: string) => PromiseLike<ContextVmState>
  readonly materialize: (input: {
    readonly sessionId: string
    readonly turnId: string
    readonly expectedGeneration: number
    readonly expectedIds: ReadonlyArray<string>
  }) => PromiseLike<ReadonlyArray<ChatRunnerMessage> | undefined>
}

export interface EpochSignal {
  readonly mark: () => void
  readonly take: () => boolean
}

export const nonSystemMessageIds = (
  messages: ReadonlyArray<{ readonly role: string; readonly message_id?: string | undefined }>
): ReadonlyArray<string> =>
  messages.flatMap((message) =>
    message.role === ROLE.system || typeof message.message_id !== "string"
      ? []
      : [message.message_id]
  )

export const makeEpochSignal = (): EpochSignal => {
  let marked = false
  return {
    mark: () => {
      marked = true
    },
    take: () => {
      const was = marked
      marked = false
      return was
    }
  }
}

export const withStableSystemPrefix = (
  current: ReadonlyArray<ChatMessage>,
  replacement: ReadonlyArray<ChatMessage>
): ReadonlyArray<ChatMessage> => {
  const firstNonSystem = current.findIndex((message) => message.role !== ROLE.system)
  const prefix = firstNonSystem < 0 ? current : current.slice(0, firstNonSystem)
  return [...prefix, ...replacement.filter((message) => message.role !== ROLE.system)]
}

export const projectContextVmMessages = (
  messages: ReadonlyArray<ChatMessage>,
  budgetTokens: number
): ReadonlyArray<ChatMessage> => {
  let remaining = budgetTokens
  const omittedPins: Array<string> = []
  const projected = placeCollapsedBlocks(messages).flatMap((message): ReadonlyArray<ChatMessage> => {
    if (isPinBlock(message)) {
      const tokens = estimatePinTokens(blockText(message.content))
      if (tokens > remaining) {
        omittedPins.push(pinIdOf(message) ?? message.message_id ?? "pin")
        return []
      }
      remaining -= tokens
    } else if (!isCollapseBlock(message)) {
      return [message]
    }
    return [{ ...message, role: ROLE.user }]
  })
  if (omittedPins.length === 0) return projected
  const shown = omittedPins.slice(0, 16)
  const extra = omittedPins.length > shown.length ? ` (+${omittedPins.length - shown.length} more)` : ""
  return [
    ...projected,
    {
      role: ROLE.user,
      content: `[Context VM] Pin budget (${budgetTokens} tokens) reached; omitted pins: ${shown.join(", ")}${extra}. Call ctx.list() or ctx.unpin(...) to manage pinned blocks.`
    }
  ]
}

export const makeContextVmStep = ({
  port,
  input,
  epoch,
  cacheTtlMs,
  persistedIds,
  onMaterialized,
  overflowOnly = false,
  now = currentMillis
}: {
  readonly port: ContextVmLoopPort
  readonly input: Pick<ChatRunnerInput, "sessionId" | "runId" | "turnId">
  readonly epoch: EpochSignal
  readonly cacheTtlMs: number
  readonly persistedIds?: () => ReadonlyArray<string>
  readonly onMaterialized?: (ids: ReadonlyArray<string>) => void
  readonly overflowOnly?: boolean
  readonly now?: () => number
}): CanonicalHistoryStep => {
  return async (context) => {
    if (overflowOnly && context.contextOverflow !== true)
      return { kind: CANONICAL_HISTORY_RESULT.unchanged }
    const compacted = overflowOnly ? false : epoch.take()
    const state = await port.state(input.sessionId)
    const pending = state.tombstones.length > 0 || state.collapses.length > 0
    const untracked = untrackedPinBlocks({
      messages: context.messages,
      sessionId: input.sessionId,
      pinIds: new Set(state.pins.map(({ pinId }) => pinId)),
      tombstones: state.tombstones
    })
    const due = overflowOnly
      ? state.flushRequested || untracked.length > 0 || pending
      : state.flushRequested ||
        untracked.length > 0 ||
        (pending &&
          (state.mode === CONTEXT_VM_MODE.immediate ||
            compacted ||
            context.contextOverflow === true ||
            cacheLapsed(context.messages, cacheTtlMs, now())))
    const materialized = due
      ? await rebuild(port, input, state, context.messages, persistedIds?.(), onMaterialized)
      : undefined
    const messages =
      materialized === undefined
        ? context.messages
        : withStableSystemPrefix(
            context.messages,
            materialized.messages.map((message) => ({ ...message }))
          )
    const shown = new Set(messages.flatMap((message) => pinIdOf(message) ?? []))
    const pins = overflowOnly
      ? []
      : state.pins
          .filter((pin) => !shown.has(pin.pinId))
          .map((pin) => pinMessage(pin, input))
    if (materialized !== undefined) {
      const reduced =
        materialized.rebuiltBytes < materialized.beforeBytes ||
        materialized.rebuiltCount < materialized.beforeCount
      return {
        kind: CANONICAL_HISTORY_RESULT.replace,
        messages: [...messages, ...pins],
        ...(context.contextOverflow === true && reduced ? { overflowAnswered: true as const } : {})
      }
    }
    if (pins.length === 0) return { kind: CANONICAL_HISTORY_RESULT.unchanged }
    return { kind: CANONICAL_HISTORY_RESULT.append, messages: pins }
  }
}

const activeTextBytes = (messages: ReadonlyArray<{ readonly content?: unknown }>): number =>
  messages.reduce((sum, message) => sum + Buffer.byteLength(blockText(message.content), "utf8"), 0)

const rebuild = async (
  port: ContextVmLoopPort,
  input: Pick<ChatRunnerInput, "sessionId" | "turnId">,
  state: ContextVmState,
  messages: ReadonlyArray<ChatMessage>,
  acknowledgedIds: ReadonlyArray<string> | undefined,
  onMaterialized: ((ids: ReadonlyArray<string>) => void) | undefined
): Promise<
  | {
      readonly messages: ReadonlyArray<ChatMessage>
      readonly beforeCount: number
      readonly rebuiltCount: number
      readonly beforeBytes: number
      readonly rebuiltBytes: number
    }
  | undefined
> => {
  const active = messages.filter((message) => message.role !== ROLE.system)
  const expectedIds =
    acknowledgedIds === undefined
      ? active.flatMap((message) => message.message_id ?? [])
      : acknowledgedIds
  const rebuilt = await port.materialize({
    sessionId: input.sessionId,
    turnId: input.turnId,
    expectedGeneration: state.generation,
    expectedIds
  })
  if (rebuilt === undefined) return undefined
  const rebuiltIds = rebuilt.flatMap((message) => message.message_id ?? [])
  onMaterialized?.(rebuiltIds)
  const persistedSet = new Set(expectedIds)
  const livePins = new Set(state.pins.map(({ pinId }) => pinId))
  const materializedPins = new Set(rebuilt.flatMap((message) => pinIdOf(message) ?? []))
  const merged = withUnstoredMessages(active, rebuilt, persistedSet, livePins, materializedPins)
  const beforePersisted = active.filter(
    (message) => message.message_id !== undefined && persistedSet.has(message.message_id)
  )
  return {
    messages: merged,
    beforeCount: beforePersisted.length,
    rebuiltCount: rebuilt.length,
    beforeBytes: activeTextBytes(beforePersisted),
    rebuiltBytes: activeTextBytes(rebuilt)
  }
}

const withUnstoredMessages = (
  active: ReadonlyArray<ChatMessage>,
  rebuilt: ReadonlyArray<ChatRunnerMessage>,
  persistedSet: ReadonlySet<string>,
  livePins: ReadonlySet<string>,
  materializedPins: ReadonlySet<string>
): ReadonlyArray<ChatMessage> => {
  const kept = new Set(rebuilt.flatMap((message) => message.message_id ?? []))
  const head: Array<ChatMessage> = []
  const after = new Map<string, Array<ChatMessage>>()
  let anchor: string | undefined
  for (const message of active) {
    const id = message.message_id
    if (id === undefined || !persistedSet.has(id)) {
      const pinId = pinIdOf(message)
      if (pinId !== undefined && (!livePins.has(pinId) || materializedPins.has(pinId))) continue
      if (anchor === undefined) head.push(message)
      else after.set(anchor, [...(after.get(anchor) ?? []), message])
    } else if (kept.has(id)) {
      anchor = id
    }
  }
  return [
    ...head,
    ...rebuilt.flatMap((message): ReadonlyArray<ChatMessage> => [
      message,
      ...(message.message_id === undefined ? [] : (after.get(message.message_id) ?? []))
    ])
  ]
}

const cacheLapsed = (
  messages: ReadonlyArray<ChatMessage>,
  cacheTtlMs: number,
  now: number
): boolean => {
  const last = messages.findLast((message) => message.role === ROLE.assistant)
  const at = typeof last?.created_at === "string" ? Date.parse(last.created_at) : Number.NaN
  return Number.isFinite(at) && now - at > cacheTtlMs
}

const pinMessage = (
  pin: ContextPin,
  input: Pick<ChatRunnerInput, "sessionId" | "runId" | "turnId">
): ChatMessage => ({
  role: ROLE.developer,
  message_id: `${input.runId}:context:${CONTEXT_VM_SOURCE.pin}:${randomUUID()}`,
  created_at: currentIso(),
  turn_id: input.turnId,
  arden_context_source: CONTEXT_VM_SOURCE.pin,
  arden_context_pin_id: pin.pinId,
  arden_context_pin_session_id: input.sessionId,
  content: pinBlockContent(pin)
})
