import type { ChatMessage } from "../contracts/messages.js"
import { decodeMessage, decodeMessages } from "../internal/validate.js"

export const HISTORY_CHANGE_KIND = { append: "append", replace: "replace" } as const

export type HistoryChange =
  | {
      readonly kind: typeof HISTORY_CHANGE_KIND.append
      readonly revision: number
      readonly start: number
      readonly messages: ReadonlyArray<ChatMessage>
    }
  | {
      readonly kind: typeof HISTORY_CHANGE_KIND.replace
      readonly revision: number
      readonly messages: ReadonlyArray<ChatMessage>
    }

export interface HistoryBuffer {
  readonly messages: ReadonlyArray<ChatMessage>
  readonly append: (...items: ReadonlyArray<ChatMessage>) => void
  readonly replace: (items: ReadonlyArray<ChatMessage>) => void
  readonly checkpoint: (
    write: (messages: ReadonlyArray<ChatMessage>, change: HistoryChange) => Promise<void>
  ) => Promise<void>
}

const freezeMessage = (message: ChatMessage): ChatMessage => {
  const seen = new WeakSet<object>()
  const freeze = (value: unknown): void => {
    if (value === null || typeof value !== "object" || seen.has(value)) return
    seen.add(value)
    for (const child of Object.values(value)) freeze(child)
    Object.freeze(value)
  }
  freeze(message)
  return message
}

const cloneFrozen = (message: ChatMessage): ChatMessage => freezeMessage(structuredClone(message))

export const makeHistoryBuffer = (initial: ReadonlyArray<ChatMessage>): HistoryBuffer => {
  let entries: ReadonlyArray<ChatMessage> = Object.freeze(decodeMessages(initial).map(cloneFrozen))
  let revision = 0
  let replacement = 0
  let acknowledgedReplacement = -1
  let acknowledgedLength = 0
  let pending: Promise<void> = Promise.resolve()
  let queued = 0

  return {
    get messages(): ReadonlyArray<ChatMessage> {
      return entries
    },
    append(...items) {
      if (items.length === 0) return
      const validated = items.map((item) => cloneFrozen(decodeMessage(item)))
      entries = Object.freeze([...entries, ...validated])
      revision += 1
    },
    replace(items) {
      entries = Object.freeze(decodeMessages(items).map(cloneFrozen))
      revision += 1
      replacement += 1
    },
    checkpoint(write) {
      const askedRevision = revision
      const askedReplacement = replacement
      const askedSnapshot = entries
      const run = async () => {
        const changedWhileQueued = revision !== askedRevision
        const capturedRevision = changedWhileQueued ? revision : askedRevision
        const capturedReplacement = changedWhileQueued ? replacement : askedReplacement
        const capturedSnapshot = changedWhileQueued ? entries : askedSnapshot
        const capturedLength = capturedSnapshot.length
        const change: HistoryChange =
          !changedWhileQueued && capturedReplacement === acknowledgedReplacement
            ? {
                kind: HISTORY_CHANGE_KIND.append,
                revision: capturedRevision,
                start: acknowledgedLength,
                messages: capturedSnapshot.slice(acknowledgedLength, capturedLength)
              }
            : {
                kind: HISTORY_CHANGE_KIND.replace,
                revision: capturedRevision,
                messages: capturedSnapshot.slice()
              }
        await write(capturedSnapshot, change)
        acknowledgedReplacement = capturedReplacement
        acknowledgedLength = capturedLength
      }
      const next = queued === 0 ? run() : pending.then(run)
      queued += 1
      void next.then(
        () => {
          queued -= 1
        },
        () => {
          queued -= 1
        }
      )
      pending = next.catch(() => undefined)
      return next
    }
  }
}
