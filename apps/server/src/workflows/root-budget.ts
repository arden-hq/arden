import { Effect } from "effect"
import type { ServerToolRun } from "../chat/runner-contract.js"
import { MAX_ROOT_SUBCALLS, type ScriptStore } from "../persistence/scripts/store.js"
import { makeAbortableSemaphore, type AbortableSemaphore } from "./runtime/concurrency.js"

const DEFAULT_ROOT_DECIDER_CONCURRENCY = 12

export interface RootDeciderBudget {
  readonly reserveCall: () => Promise<void>
  readonly acquireSlot: (signal: AbortSignal) => Promise<() => void>
}

export interface RootRunBudget {
  readonly remaining: (requested?: number) => Promise<number>
  readonly decider: RootDeciderBudget
}

export interface RootRunBudgetStore {
  readonly forRun: (run: ServerToolRun) => RootRunBudget
}

export const createRootRunBudgetStore = (
  store: Pick<ScriptStore["Service"], "agentAllowance" | "reserveSubcall">,
  concurrency = DEFAULT_ROOT_DECIDER_CONCURRENCY
): RootRunBudgetStore => {
  const active = new Map<string, AbortableSemaphore>()

  const acquire = async (runId: string, signal: AbortSignal) => {
    signal.throwIfAborted()
    let slots = active.get(runId)
    if (slots === undefined) {
      slots = makeAbortableSemaphore(concurrency, () => active.delete(runId))
      active.set(runId, slots)
    }
    return slots.acquire(signal)
  }

  return {
    forRun: (run) => {
      const runId = run.authority.delegation.chain[0] ?? run.runId
      return {
        remaining: (requested) =>
          Effect.runPromise(
            store.agentAllowance(runId, runId === run.runId ? requested : undefined)
          ),
        decider: {
          reserveCall: async () => {
            if (!(await Effect.runPromise(store.reserveSubcall(runId))))
              throw new RangeError(
                `Code Mode allows at most ${MAX_ROOT_SUBCALLS} llm/decide sub-calls in one run tree. Reuse earlier answers or batch fewer questions.`
              )
          },
          acquireSlot: (signal) => acquire(runId, signal)
        }
      }
    }
  }
}
