import type { StoredRunTerminalResult } from "../persistence/runs/stored-result.js"
import type { StoredMessageEnvelope } from "../persistence/transcript/model.js"

export interface StoppedOutput {
  readonly messages: ReadonlyArray<StoredMessageEnvelope>
  readonly result: StoredRunTerminalResult | undefined
}

export const NOTHING_KEPT: StoppedOutput = { messages: [], result: undefined }

export interface RunStop {
  readonly claim: () => Promise<StoppedOutput>
  readonly claimed: () => boolean
  readonly producing: () => void
  readonly keep: (output: StoppedOutput) => void
}

export const makeRunStop = (): RunStop => {
  const handoff = Promise.withResolvers<StoppedOutput>()
  let claimed = false
  let producing = false
  return {
    claim: () => {
      claimed = true
      if (!producing) handoff.resolve(NOTHING_KEPT)
      return handoff.promise
    },
    claimed: () => claimed,
    producing: () => {
      producing = true
    },
    keep: handoff.resolve
  }
}

export interface ActiveRun {
  readonly controller: AbortController
  readonly sessionId: string
  readonly stop: RunStop
}
