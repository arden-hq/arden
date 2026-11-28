import type { StoredMessageEnvelope } from "../persistence/transcript/model.js"

export interface RunStop {
  readonly claim: () => void
  readonly claimed: () => boolean
  readonly keep: (messages: ReadonlyArray<StoredMessageEnvelope>) => void
  readonly kept: Promise<ReadonlyArray<StoredMessageEnvelope>>
}

export const makeRunStop = (): RunStop => {
  const handoff = Promise.withResolvers<ReadonlyArray<StoredMessageEnvelope>>()
  let claimed = false
  return {
    claim: () => {
      claimed = true
    },
    claimed: () => claimed,
    keep: handoff.resolve,
    kept: handoff.promise
  }
}

export interface ActiveRun {
  readonly controller: AbortController
  readonly sessionId: string
  readonly stop: RunStop
}
