import { Effect } from "effect"
import type {
  ScriptDurability,
  ScriptDurabilityError,
  ScriptSessionKv
} from "../../src/persistence/scripts/durable.js"
import type { ScriptEventReach } from "../../src/persistence/scripts/event-access.js"
import { SessionStore } from "../../src/persistence/sessions/store.js"
import type { WallClock } from "../../src/runtime/clock.js"
import { makeDurableHost } from "../../src/workflows/durable-host.js"
import type { ScriptRlmHost } from "../../src/workflows/runtime/contract.js"
import {
  ScriptSuspended,
  type ScriptSuspension
} from "../../src/workflows/runtime/script-durable.js"
import type { ScriptOutcome } from "../../src/workflows/runtime/script-outcome.js"
import { executeScript, type ScriptOptions } from "../../src/workflows/runtime/script-runtime.js"
import { createSessionScratchStore } from "../../src/workflows/runtime/session-scratch.js"
import { runTestDatabase } from "./temp-database.js"

export const origin = { originRunId: "run-wait", originToolCallId: "call-wait" }
export const ref = "wf-wait"
export const personReach: ScriptEventReach = { person: true, space_id: null, google: null }

type AttemptResult =
  | { readonly kind: "outcome"; readonly outcome: ScriptOutcome }
  | { readonly kind: "suspended"; readonly suspension: ScriptSuspension }

export const manualClock = (
  start: number
): { readonly clock: WallClock; set: (at: number) => void } => {
  let at = start
  return {
    clock: { now: () => at },
    set: (next) => {
      at = next
    }
  }
}

export const createSession = (filename: string): Promise<string> =>
  runTestDatabase(
    filename,
    Effect.gen(function* () {
      const sessions = yield* SessionStore
      const session = yield* sessions.create({ name: "Waits" })
      return session.sessionId
    })
  )

export const attempt = (input: {
  readonly code: string
  readonly durability: ScriptDurability["Service"]
  readonly kv?: ScriptSessionKv["Service"]
  readonly sessionId: string
  readonly clock: WallClock
  readonly reach?: ScriptEventReach
  readonly rlm?: ScriptRlmHost
  readonly agent?: () => Promise<null>
  readonly tool?: ScriptOptions["tool"]
}): Effect.Effect<AttemptResult, ScriptDurabilityError> =>
  Effect.gen(function* () {
    const record = { ref, sessionId: input.sessionId }
    const segment = yield* input.durability.segment(record)
    const signal = new AbortController().signal
    const kv = input.kv
    const scratch =
      kv === undefined
        ? undefined
        : createSessionScratchStore({
            persistence: {
              load: (sessionId) => Effect.runPromise(kv.load(sessionId)),
              commit: (sessionId, ops) =>
                Effect.runPromise(kv.commit({ sessionId, ops, now: input.clock.now() }))
            }
          }).forSession(input.sessionId)
    return yield* Effect.promise(() =>
      executeScript({
        code: input.code,
        args: segment.input ?? {},
        parentToolCallId: origin.originToolCallId,
        signal,
        executionProfileHash: "profile",
        agent: input.agent ?? (async () => null),
        tool: input.tool ?? (async () => null),
        scratch,
        rlm: input.rlm,
        durable: makeDurableHost({
          durability: input.durability,
          journal: undefined,
          origin,
          record,
          segment: segment.segment,
          clock: input.clock,
          reach: input.reach ?? personReach,
          signal,
          beforeSuspend: async () => undefined
        })
      }).then(
        (outcome) => ({ kind: "outcome", outcome }) as const,
        (cause: unknown) => {
          if (cause instanceof ScriptSuspended)
            return { kind: "suspended", suspension: cause.suspension } as const
          throw cause
        }
      )
    )
  })
