import { makeAbortableSemaphore } from "./runtime/concurrency.js"
import { ScriptLaunchBudgetError } from "./runtime/script-runtime.js"

const DEFAULT_ROOT_AGENT_BUDGET = 100
const DEFAULT_ROOT_DECIDER_BUDGET = 256
const DEFAULT_ROOT_DECIDER_CONCURRENCY = 12
const MAX_TRACKED_ROOT_RUNS = 512

interface RootLaunchBudget {
  readonly reserve: () => number
  readonly spent: () => number
}

export interface RootDeciderBudget {
  readonly reserveCall: (scriptLimit?: number) => void
  readonly acquireSlot: (signal: AbortSignal) => Promise<() => void>
  readonly callsSpent: () => number
}

export interface RootRunBudget {
  readonly rootRunId: string
  readonly launches: RootLaunchBudget
  readonly decider: RootDeciderBudget
  readonly enter: () => () => void
}

export interface RootRunBudgetStore {
  readonly forRoot: (
    rootRunId: string,
    limits?: {
      readonly maxAgents?: number
      readonly maxDeciderCalls?: number
      readonly maxDeciderConcurrency?: number
    }
  ) => RootRunBudget
  readonly release: (rootRunId: string) => void
}

export const rootRunIdOf = (input: {
  readonly runId: string
  readonly authority?: { readonly delegation?: { readonly chain?: ReadonlyArray<string> } }
}): string => input.authority?.delegation?.chain?.[0] ?? input.runId

interface TrackedRootBudget {
  readonly budget: RootRunBudget
  maxAgents: number
  active: number
}

export const createRootRunBudgetStore = (
  defaults: {
    readonly maxAgents?: number
    readonly maxDeciderCalls?: number
    readonly maxDeciderConcurrency?: number
  } = {}
): RootRunBudgetStore => {
  const defaultMaxAgents = defaults.maxAgents ?? DEFAULT_ROOT_AGENT_BUDGET
  const defaultMaxDeciderCalls = defaults.maxDeciderCalls ?? DEFAULT_ROOT_DECIDER_BUDGET
  const defaultConcurrency = Math.max(
    1,
    defaults.maxDeciderConcurrency ?? DEFAULT_ROOT_DECIDER_CONCURRENCY
  )
  const budgets = new Map<string, TrackedRootBudget>()

  const evictIdle = (): void => {
    if (budgets.size < MAX_TRACKED_ROOT_RUNS) return
    for (const [key, entry] of budgets) {
      if (entry.active > 0) continue
      budgets.delete(key)
      if (budgets.size < MAX_TRACKED_ROOT_RUNS) break
    }
  }

  return {
    forRoot: (rootRunId, limits) => {
      const existing = budgets.get(rootRunId)
      if (existing !== undefined) {
        if (limits?.maxAgents !== undefined) {
          existing.maxAgents = Math.max(existing.maxAgents, Math.max(1, limits.maxAgents))
        }
        budgets.delete(rootRunId)
        budgets.set(rootRunId, existing)
        return existing.budget
      }
      evictIdle()
      const initialMaxAgents = Math.max(1, limits?.maxAgents ?? defaultMaxAgents)
      const maxDeciderCalls = Math.max(1, limits?.maxDeciderCalls ?? defaultMaxDeciderCalls)
      const slots = makeAbortableSemaphore(
        Math.max(1, limits?.maxDeciderConcurrency ?? defaultConcurrency)
      )
      let launchesSpent = 0
      let deciderSpent = 0
      const tracked: TrackedRootBudget = {
        maxAgents: initialMaxAgents,
        active: 0,
        budget: {
          rootRunId,
          launches: {
            reserve: () => {
              if (launchesSpent >= tracked.maxAgents) {
                throw new ScriptLaunchBudgetError(
                  `Run tree reached its child-agent launch budget (${tracked.maxAgents} launches across root and descendants)`
                )
              }
              launchesSpent += 1
              return launchesSpent
            },
            spent: () => launchesSpent
          },
          decider: {
            reserveCall: (scriptLimit) => {
              const effective =
                scriptLimit === undefined
                  ? maxDeciderCalls
                  : Math.min(maxDeciderCalls, Math.max(1, scriptLimit))
              if (deciderSpent >= effective) {
                throw new RangeError(
                  `Code Mode allows at most ${effective} llm/decide sub-calls in one run tree. Reuse earlier answers or batch fewer questions.`
                )
              }
              deciderSpent += 1
            },
            acquireSlot: (signal) => slots.acquire(signal),
            callsSpent: () => deciderSpent
          },
          enter: () => {
            tracked.active += 1
            let released = false
            return () => {
              if (released) return
              released = true
              tracked.active = Math.max(0, tracked.active - 1)
            }
          }
        }
      }
      budgets.set(rootRunId, tracked)
      return tracked.budget
    },
    release: (rootRunId) => {
      budgets.delete(rootRunId)
    }
  }
}
