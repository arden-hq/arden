import {
  INITIAL_BUBBLE_SPLIT_STATE,
  splitReadyMarkdownBubbles,
  type BubbleSplitState
} from "@arden-hq/protocol/chat"

export interface TextBubbleBuffer {
  readonly push: (messageId: string, delta: string) => ReadonlyArray<string>
  readonly flush: (messageId: string) => string
  readonly flushAll: () => ReadonlyArray<{ readonly messageId: string; readonly delta: string }>
  readonly reset: (messageId: string) => void
}

interface PendingEntry {
  readonly text: string
  readonly state: BubbleSplitState
}

export const makeTextBubbleBuffer = (): TextBubbleBuffer => {
  const pending = new Map<string, PendingEntry>()

  return {
    push: (messageId, delta) => {
      if (delta.length === 0) return []
      const previous = pending.get(messageId)
      const nextText = (previous?.text ?? "") + delta
      const previousState = previous?.state ?? INITIAL_BUBBLE_SPLIT_STATE
      if (!nextText.includes("\n")) {
        pending.set(messageId, { text: nextText, state: previousState })
        return []
      }
      const { ready, remainder, state } = splitReadyMarkdownBubbles(nextText, previousState)
      if (remainder.length === 0 && !state.started && !state.locked && state.autoBreaks === 0) {
        pending.delete(messageId)
      } else {
        pending.set(messageId, { text: remainder, state })
      }
      return ready
    },
    flush: (messageId) => {
      const remaining = pending.get(messageId)?.text ?? ""
      pending.delete(messageId)
      return remaining
    },
    flushAll: () => {
      const flushed: Array<{ readonly messageId: string; readonly delta: string }> = []
      for (const [messageId, entry] of pending.entries()) {
        if (entry.text.length > 0) flushed.push({ messageId, delta: entry.text })
      }
      pending.clear()
      return flushed
    },
    reset: (messageId) => {
      pending.delete(messageId)
    }
  }
}
