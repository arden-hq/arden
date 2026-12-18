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
  return placeCollapsedBlocks(messages).flatMap((message): ReadonlyArray<ChatMessage> => {
    if (isPinBlock(message)) {
      const tokens = estimatePinTokens(blockText(message.content))
      if (tokens > remaining) return []
      remaining -= tokens
    } else if (!isCollapseBlock(message)) {
      return [message]
    }
    return [{ ...message, role: ROLE.user }]
  })
}

export const makeContextVmStep = ({
  port,
  input,
  epoch,
  cacheTtlMs,
  now = currentMillis
}: {
  readonly port: ContextVmLoopPort
  readonly input: Pick<ChatRunnerInput, "sessionId" | "runId" | "turnId">
  readonly epoch: EpochSignal
  readonly cacheTtlMs: number
  readonly now?: () => number
}): CanonicalHistoryStep => {
  return async (context) => {
    const compacted = epoch.take()
    const state = await port.state(input.sessionId)
    const pending = state.tombstones.length > 0 || state.collapses.length > 0
    const untracked = untrackedPinBlocks({
      messages: context.messages,
      sessionId: input.sessionId,
      pinIds: new Set(state.pins.map(({ pinId }) => pinId)),
      tombstones: state.tombstones
    })
    const due =
      state.flushRequested ||
      untracked.length > 0 ||
      (pending &&
        (state.mode === CONTEXT_VM_MODE.immediate ||
          compacted ||
          context.contextOverflow === true ||
          cacheLapsed(context.messages, cacheTtlMs, now())))
    const rebuilt = due ? await rebuild(port, input, state, context.messages) : undefined
    const messages =
      rebuilt === undefined
        ? context.messages
        : withStableSystemPrefix(
            context.messages,
            rebuilt.map((message) => ({ ...message }))
          )
    const shown = new Set(messages.flatMap((message) => pinIdOf(message) ?? []))
    const pins = state.pins
      .filter((pin) => !shown.has(pin.pinId))
      .map((pin) => pinMessage(pin, input))
    if (rebuilt !== undefined)
      return {
        kind: CANONICAL_HISTORY_RESULT.replace,
        messages: [...messages, ...pins],
        ...(context.contextOverflow === true ? { overflowAnswered: true as const } : {})
      }
    if (pins.length === 0) return { kind: CANONICAL_HISTORY_RESULT.unchanged }
    return { kind: CANONICAL_HISTORY_RESULT.append, messages: pins }
  }
}

const rebuild = async (
  port: ContextVmLoopPort,
  input: Pick<ChatRunnerInput, "sessionId" | "turnId">,
  state: ContextVmState,
  messages: ReadonlyArray<ChatMessage>
): Promise<ReadonlyArray<ChatRunnerMessage> | undefined> => {
  const stored = messages.filter((message) => message.role !== ROLE.system)
  const expectedIds = stored.flatMap((message) => message.message_id ?? [])
  if (expectedIds.length !== stored.length) return undefined
  return port.materialize({
    sessionId: input.sessionId,
    turnId: input.turnId,
    expectedGeneration: state.generation,
    expectedIds
  })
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
