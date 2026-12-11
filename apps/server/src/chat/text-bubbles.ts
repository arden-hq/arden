import { splitReadyMarkdownBubbles } from "@arden-hq/protocol/chat"

export interface TextBubbleBuffer {
  readonly push: (messageId: string, delta: string) => ReadonlyArray<string>
  readonly flush: (messageId: string) => string
  readonly flushAll: () => ReadonlyArray<{ readonly messageId: string; readonly delta: string }>
  readonly reset: (messageId: string) => void
}

export const makeTextBubbleBuffer = (): TextBubbleBuffer => {
  const pending = new Map<string, string>()

  return {
    push: (messageId, delta) => {
      if (delta.length === 0) return []
      const next = (pending.get(messageId) ?? "") + delta
      if (!delta.includes("\n")) {
        pending.set(messageId, next)
        return []
      }
      const { ready, remainder } = splitReadyMarkdownBubbles(next)
      if (ready.length === 0) {
        pending.set(messageId, next)
        return []
      }
      if (remainder.length === 0) pending.delete(messageId)
      else pending.set(messageId, remainder)
      return ready
    },
    flush: (messageId) => {
      const remaining = pending.get(messageId) ?? ""
      pending.delete(messageId)
      return remaining
    },
    flushAll: () => {
      const flushed: Array<{ readonly messageId: string; readonly delta: string }> = []
      for (const [messageId, delta] of pending.entries()) {
        if (delta.length > 0) flushed.push({ messageId, delta })
      }
      pending.clear()
      return flushed
    },
    reset: (messageId) => {
      pending.delete(messageId)
    }
  }
}
