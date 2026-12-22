import { after, type Timer } from "@arden-hq/std/timer"
import {
  createQuickJsVm,
  type CodeModeOptions,
  type QuickJsCellRunResult,
  type QuickJsVm
} from "./code-mode-runtime.js"
import {
  mergeReplVariables,
  NO_REPL_VARIABLES,
  replVariableChanges,
  withoutReplVariables,
  type ReplVariables
} from "./repl-variables.js"

export const DEFAULT_REPL_IDLE_TTL_MS = 15 * 60_000
export const SUBAGENT_REPL_IDLE_TTL_MS = 60_000
const DEFAULT_MAX_LIVE_REPLS = 32
const MAX_RESET_NOTES = 512

export interface CodeModeReplPoolOptions {
  readonly idleTtlMs?: number
  readonly maxLiveRepls?: number
  readonly memoryLimitBytes?: number
}

export type ReplEnding = "completed" | "failed" | "unusable"

export interface CodeModeReplLease {
  readonly resetReason: string | undefined
  readonly lost: ReadonlyArray<string>
  readonly variables: ReplVariables
  readonly run: (options: CodeModeOptions) => Promise<QuickJsCellRunResult>
  readonly markDetached: () => void
  readonly finish: (ending: ReplEnding) => Promise<void>
}

interface ReplRequest {
  readonly sessionId: string
  readonly signal: AbortSignal
  readonly idleTtlMs?: number
}

export interface CodeModeReplPool {
  readonly acquire: (
    input: ReplRequest & { readonly variables?: ReplVariables | undefined }
  ) => Promise<CodeModeReplLease>
  readonly replay: (
    input: ReplRequest & { readonly variables: ReplVariables }
  ) => Promise<CodeModeReplLease>
  readonly release: (sessionId: string) => Promise<void>
  readonly disposeAll: () => Promise<void>
  readonly stats: () => { readonly live: number; readonly idle: number; readonly busy: number }
}

interface ReplSession {
  variables: ReplVariables
  running: number
  turn: PromiseWithResolvers<void> | undefined
  warm: { readonly vm: QuickJsVm; readonly holds: ReplVariables } | undefined
  idle: Timer | undefined
  readonly lost: Set<string>
}

const cancellation = (signal: AbortSignal): Error =>
  signal.reason instanceof Error ? signal.reason : new Error("Code Mode was cancelled")

const waitForPromiseOrAbort = (promise: Promise<void>, signal: AbortSignal): Promise<void> => {
  if (signal.aborted) return Promise.reject(cancellation(signal))
  return new Promise<void>((resolve, reject) => {
    let settled = false
    const onAbort = (): void => {
      if (settled) return
      settled = true
      reject(cancellation(signal))
    }
    signal.addEventListener("abort", onAbort, { once: true })
    void promise.finally(() => {
      if (settled) return
      settled = true
      signal.removeEventListener("abort", onAbort)
      resolve()
    })
  })
}

export const createCodeModeReplPool = (options: CodeModeReplPoolOptions = {}): CodeModeReplPool => {
  const defaultIdleTtlMs = Math.max(1, options.idleTtlMs ?? DEFAULT_REPL_IDLE_TTL_MS)
  const maxLiveRepls = Math.max(1, options.maxLiveRepls ?? DEFAULT_MAX_LIVE_REPLS)
  const memoryLimitBytes = options.memoryLimitBytes
  const sessions = new Map<string, ReplSession>()
  const resetNotes = new Map<string, string>()
  let disposedAll = false

  const recordReset = (sessionId: string, reason: string): void => {
    resetNotes.delete(sessionId)
    resetNotes.set(sessionId, reason)
    while (resetNotes.size > MAX_RESET_NOTES) {
      const oldest = resetNotes.keys().next().value
      if (oldest === undefined) break
      resetNotes.delete(oldest)
    }
  }

  const consumeReset = (sessionId: string): string | undefined => {
    const reason = resetNotes.get(sessionId)
    resetNotes.delete(sessionId)
    return reason
  }

  const openSession = (sessionId: string, stored: ReplVariables | undefined): ReplSession => {
    const known = sessions.get(sessionId)
    if (known === undefined && stored !== undefined) resetNotes.delete(sessionId)
    const session = known ?? {
      variables: stored ?? NO_REPL_VARIABLES,
      running: 0,
      turn: undefined,
      warm: undefined,
      idle: undefined,
      lost: new Set<string>()
    }
    sessions.delete(sessionId)
    sessions.set(sessionId, session)
    return session
  }

  const isOpen = (sessionId: string, session: ReplSession): boolean =>
    !disposedAll && sessions.get(sessionId) === session

  const stats = () => {
    const open = [...sessions.values()]
    const idle = open.filter(({ warm }) => warm !== undefined).length
    const busy = open.reduce((total, { running }) => total + running, 0)
    return { live: idle + busy, idle, busy }
  }

  const evictOldestIdle = async (): Promise<void> => {
    for (const session of sessions.values()) {
      if (stats().live <= maxLiveRepls) return
      await cool(session)
    }
  }

  const endTurn = (session: ReplSession, turn: PromiseWithResolvers<void> | undefined): void => {
    if (session.turn === turn) session.turn = undefined
    turn?.resolve()
  }

  const leave = (
    { sessionId, idleTtlMs }: ReplRequest,
    session: ReplSession,
    turn: PromiseWithResolvers<void> | undefined
  ): void => {
    session.running -= 1
    endTurn(session, turn)
    if (session.running > 0 || !isOpen(sessionId, session)) return
    session.idle = after(
      Math.max(1, idleTtlMs ?? defaultIdleTtlMs),
      () => {
        sessions.delete(sessionId)
        recordReset(sessionId, "idle timeout")
        void cool(session)
      },
      { unref: true }
    )
  }

  const start = async (
    request: ReplRequest,
    session: ReplSession,
    turn: PromiseWithResolvers<void> | undefined,
    stored: ReplVariables | undefined
  ): Promise<CodeModeReplLease> => {
    const { sessionId, signal } = request
    session.idle?.cancel()
    session.running += 1
    const warm = turn === undefined || stored !== undefined ? undefined : session.warm
    if (warm !== undefined) session.warm = undefined
    let vm = warm?.vm
    try {
      if (turn !== undefined) await cool(session)
      await evictOldestIdle()
      vm ??= await createQuickJsVm(memoryLimitBytes === undefined ? {} : { memoryLimitBytes })
      const given = stored ?? session.variables
      const failed = await vm.variables.apply(
        replVariableChanges(warm?.holds ?? NO_REPL_VARIABLES, given)
      )
      assertAvailable(signal)
      if (!isOpen(sessionId, session)) throw new Error("Code Mode REPL was released")
      const missing = warm === undefined ? [...given.unsaved, ...failed] : failed
      if (turn !== undefined) {
        const unchanged = missing.filter(
          (name) => session.variables.saved.get(name) === given.saved.get(name)
        )
        session.variables = withoutReplVariables(session.variables, unchanged)
      }
      const lost = new Set([...(turn === undefined ? [] : session.lost), ...missing])
      if (turn !== undefined) session.lost.clear()
      return makeLease({
        request,
        session,
        turn,
        vm,
        base: withoutReplVariables(given, missing),
        resetReason: stored === undefined ? consumeReset(sessionId) : undefined,
        lost: [...lost]
      })
    } catch (cause) {
      if (warm !== undefined && isOpen(sessionId, session)) session.warm = warm
      else await vm?.dispose()
      leave(request, session, turn)
      throw cause
    }
  }

  const makeLease = (input: {
    readonly request: ReplRequest
    readonly session: ReplSession
    readonly turn: PromiseWithResolvers<void> | undefined
    readonly vm: QuickJsVm
    readonly base: ReplVariables
    readonly resetReason: string | undefined
    readonly lost: ReadonlyArray<string>
  }): CodeModeReplLease => {
    const { request, session, turn, vm, base } = input
    let finished = false
    const inTurn = (): boolean => turn !== undefined && session.turn === turn

    const share = async (ending: ReplEnding): Promise<void> => {
      const keep = ending === "completed" || (ending === "failed" && inTurn())
      const end = keep && !vm.isDisposed() ? await vm.variables.save() : undefined
      const cancelled = request.signal.aborted && !inTurn()
      if (end === undefined || cancelled || !isOpen(request.sessionId, session)) return vm.dispose()
      const merged = mergeReplVariables(
        inTurn()
          ? { base, into: end, from: session.variables }
          : { base, into: session.variables, from: end }
      )
      session.variables = merged.variables
      for (const name of merged.lost) session.lost.add(name)
      if (!inTurn()) return vm.dispose()
      session.warm = { vm, holds: end }
    }

    return {
      resetReason: input.resetReason,
      lost: input.lost,
      variables: base,
      run: (options) => vm.run(options),
      markDetached: () => {
        if (!finished) endTurn(session, turn)
      },
      finish: async (ending) => {
        if (finished) return
        finished = true
        try {
          await share(ending)
        } finally {
          leave(request, session, turn)
        }
        await evictOldestIdle()
      }
    }
  }

  const assertAvailable = (signal: AbortSignal): void => {
    if (disposedAll) throw new Error("Code Mode REPL pool is shut down")
    if (signal.aborted) throw cancellation(signal)
  }

  return {
    acquire: async ({ variables, ...request }) => {
      const { sessionId, signal } = request
      while (true) {
        assertAvailable(signal)
        const session = openSession(sessionId, variables)
        if (session.turn === undefined) {
          session.turn = Promise.withResolvers<void>()
          return start(request, session, session.turn, variables)
        }
        await waitForPromiseOrAbort(session.turn.promise, signal)
      }
    },

    replay: async ({ variables, ...request }) => {
      assertAvailable(request.signal)
      return start(request, openSession(request.sessionId, variables), undefined, variables)
    },

    release: async (sessionId) => {
      resetNotes.delete(sessionId)
      const session = sessions.get(sessionId)
      if (session === undefined) return
      sessions.delete(sessionId)
      await retire(session)
    },

    disposeAll: async () => {
      disposedAll = true
      resetNotes.clear()
      const open = [...sessions.values()]
      sessions.clear()
      await Promise.allSettled(open.map(retire))
    },

    stats
  }
}

const cool = async (session: ReplSession): Promise<void> => {
  const { warm } = session
  session.warm = undefined
  await warm?.vm.dispose()
}

const retire = async (session: ReplSession): Promise<void> => {
  session.idle?.cancel()
  session.turn?.resolve()
  await cool(session)
}
