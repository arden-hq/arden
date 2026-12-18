import { WORKFLOW_EFFECT } from "@arden-hq/protocol/workflows"
import { Effect, type Schema } from "effect"
import type { ScriptOrigin, ScriptJournal } from "../persistence/scripts/journal.js"
import { RETRY_VERDICT } from "../persistence/scripts/journal.js"
import {
  SCRIPT_WAIT_STATE,
  type ScriptDurability,
  type ScriptDurableOrigin
} from "../persistence/scripts/durable.js"
import type { ScriptStateBatchEntry } from "../persistence/scripts/saved-store.js"
import type { WallClock } from "../runtime/clock.js"
import type { ScriptDurableHost } from "./runtime/script-durable.js"

export interface DurableHostOptions {
  readonly durability: ScriptDurability["Service"]
  readonly journal: ScriptJournal["Service"] | undefined
  readonly origin: ScriptOrigin
  readonly record: ScriptDurableOrigin
  readonly segment: number
  readonly clock: WallClock
  readonly signal: AbortSignal
  readonly savedWrites?: () => ReadonlyArray<ScriptStateBatchEntry>
  readonly beforeSuspend: () => Promise<void>
}

export const makeDurableHost = (options: DurableHostOptions): ScriptDurableHost => {
  const run = <A, E>(effect: Effect.Effect<A, E>): Promise<A> =>
    Effect.runPromise(effect, { signal: options.signal })
  const at = { ...options.record, segment: options.segment }
  return {
    segment: options.segment,
    scratchSnapshot: () =>
      run(options.durability.scratchSnapshot({ ...at, now: options.clock.now() })),
    now: (seq) => run(options.durability.readClock({ ...at, seq, now: options.clock.now() })),
    wait: async (seq, spec) => {
      const state = await run(
        options.durability.wait({ ...at, seq, spec, now: options.clock.now() })
      )
      if (state.kind === SCRIPT_WAIT_STATE.waiting) await options.beforeSuspend()
      return state
    },
    continueAsNew: async (nextInput: Readonly<Record<string, Schema.Json>>, stage) => {
      const verdict =
        options.journal === undefined
          ? { kind: RETRY_VERDICT.allow }
          : await run(options.journal.retryVerdict(options.origin))
      if (verdict.kind === RETRY_VERDICT.refuse)
        throw new Error(
          verdict.effect === WORKFLOW_EFFECT.applied
            ? "continueAsNew refused: an earlier step changed something outside Arden and its result is not confirmed"
            : "continueAsNew refused: an earlier step may have changed something outside Arden"
        )
      const scratch = await stage()
      const saved = options.savedWrites?.() ?? []
      await options.beforeSuspend()
      return run(
        options.durability.rollOver({
          ...at,
          nextInput,
          now: options.clock.now(),
          writes: { scratch, saved }
        })
      )
    }
  }
}
