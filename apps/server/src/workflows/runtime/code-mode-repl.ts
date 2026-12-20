import { after, type Timer } from "@arden-hq/std/timer"
import {
  createQuickJsVm,
  isOutOfMemoryError,
  type CodeModeOptions,
  type CodeModeOutcome,
  type QuickJsCellRunResult,
  type QuickJsVm
} from "./code-mode-runtime.js"

export const DEFAULT_REPL_IDLE_TTL_MS = 15 * 60_000
export const SUBAGENT_REPL_IDLE_TTL_MS = 60_000
export const DEFAULT_MAX_LIVE_REPLS = 32
const MAX_RESET_NOTES = 512

export interface CodeModeReplPoolOptions {
  readonly idleTtlMs?: number
  readonly maxLiveRepls?: number
  readonly memoryLimitBytes?: number
}

export interface CodeModeReplLease {
  readonly resetReason: string | undefined
  readonly run: (options: CodeModeOptions) => Promise<QuickJsCellRunResult>
  readonly markDetached: () => void
  readonly finish: (result: {
    readonly keep: boolean
    readonly resetReason?: string
  }) => Promise<void>
}

export interface CodeModeReplPool {
  readonly acquire: (input: {
    readonly sessionId: string
    readonly signal: AbortSignal
    readonly idleTtlMs?: number
  }) => Promise<CodeModeReplLease>
  readonly release: (sessionId: string) => Promise<void>
  readonly disposeAll: () => Promise<void>
  readonly stats: () => { readonly live: number; readonly idle: number; readonly busy: number }
}

interface CreatingSlot {
  readonly state: "creating"
  released: boolean
  readonly ready: PromiseWithResolvers<void>
}

interface IdleSlot {
  readonly state: "idle"
  readonly vm: QuickJsVm
  readonly idleTtlMs: number
  readonly idleTimer: Timer
}

interface BusySlot {
  readonly state: "busy"
  readonly vm: QuickJsVm
  readonly idleTtlMs: number
  detached: boolean
  released: boolean
  readonly waiters: Set<() => void>
}

type ReplSlot = CreatingSlot | IdleSlot | BusySlot

const waitForSignalOrWake = (waiters: Set<() => void>, signal: AbortSignal): Promise<void> => {
  if (signal.aborted) {
    return Promise.reject(
      signal.reason instanceof Error ? signal.reason : new Error("Code Mode was cancelled")
    )
  }
  return new Promise<void>((resolve, reject) => {
    const onWake = (): void => {
      signal.removeEventListener("abort", onAbort)
      resolve()
    }
    const onAbort = (): void => {
      waiters.delete(onWake)
      reject(signal.reason instanceof Error ? signal.reason : new Error("Code Mode was cancelled"))
    }
    waiters.add(onWake)
    signal.addEventListener("abort", onAbort, { once: true })
  })
}

const waitForPromiseOrAbort = (promise: Promise<void>, signal: AbortSignal): Promise<void> => {
  if (signal.aborted) {
    return Promise.reject(
      signal.reason instanceof Error ? signal.reason : new Error("Code Mode was cancelled")
    )
  }
  return new Promise<void>((resolve, reject) => {
    let settled = false
    const onAbort = (): void => {
      if (settled) return
      settled = true
      reject(signal.reason instanceof Error ? signal.reason : new Error("Code Mode was cancelled"))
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

const wakeAll = (waiters: Set<() => void>): void => {
  if (waiters.size === 0) return
  const pending = [...waiters]
  waiters.clear()
  for (const wake of pending) wake()
}

export const replResetReasonFor = (outcome: CodeModeOutcome): string => {
  if (outcome.status === "completed") return "previous script became unhealthy"
  switch (outcome.reason) {
    case "cancelled":
      return "previous script was cancelled"
    case "timed_out":
      return "previous script timed out"
    case "cpu_limit":
      return "previous script hit the CPU limit"
    case "limit_exceeded":
      return "previous script hit a runtime limit"
    case "runtime":
      return isOutOfMemoryError(outcome.error) || outcome.error.includes("ran out of memory")
        ? "previous script ran out of memory"
        : "previous script became unhealthy"
  }
}

export const createCodeModeReplPool = (options: CodeModeReplPoolOptions = {}): CodeModeReplPool => {
  const defaultIdleTtlMs = Math.max(1, options.idleTtlMs ?? DEFAULT_REPL_IDLE_TTL_MS)
  const maxLiveRepls = Math.max(1, options.maxLiveRepls ?? DEFAULT_MAX_LIVE_REPLS)
  const memoryLimitBytes = options.memoryLimitBytes
  const slots = new Map<string, ReplSlot>()
  const resetNotes = new Map<string, string>()
  let disposedAll = false

  const recordReset = (sessionId: string, reason: string): void => {
    if (disposedAll) return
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
    if (reason !== undefined) resetNotes.delete(sessionId)
    return reason
  }

  const evictOldestIdle = async (): Promise<void> => {
    while (slots.size > maxLiveRepls) {
      let victimId: string | undefined
      let victim: IdleSlot | undefined
      for (const [id, slot] of slots) {
        if (slot.state === "idle") {
          victimId = id
          victim = slot
          break
        }
      }
      if (victimId === undefined || victim === undefined) return
      victim.idleTimer.cancel()
      slots.delete(victimId)
      recordReset(victimId, "memory cap")
      await victim.vm.dispose()
    }
  }

  const makeLease = (
    sessionId: string,
    busy: BusySlot,
    resetReason: string | undefined
  ): CodeModeReplLease => {
    let finished = false
    return {
      resetReason,
      run: (runOptions) => busy.vm.run(runOptions),
      markDetached: () => {
        if (finished || busy.detached) return
        busy.detached = true
        wakeAll(busy.waiters)
      },
      finish: async ({ keep, resetReason: nextReset }) => {
        if (finished) return
        finished = true
        const ownsSlot = slots.get(sessionId) === busy
        if (busy.released || disposedAll || !keep || busy.vm.isDisposed()) {
          if (ownsSlot) slots.delete(sessionId)
          if (!busy.released && !disposedAll && nextReset !== undefined) {
            recordReset(sessionId, nextReset)
          }
          wakeAll(busy.waiters)
          await busy.vm.dispose()
          return
        }
        if (!ownsSlot) {
          wakeAll(busy.waiters)
          await busy.vm.dispose()
          return
        }
        const idleTimer = after(
          busy.idleTtlMs,
          () => {
            const current = slots.get(sessionId)
            if (current === undefined || current.state !== "idle" || current.vm !== busy.vm) return
            slots.delete(sessionId)
            recordReset(sessionId, "idle timeout")
            void busy.vm.dispose()
          },
          { unref: true }
        )
        slots.delete(sessionId)
        slots.set(sessionId, {
          state: "idle",
          vm: busy.vm,
          idleTtlMs: busy.idleTtlMs,
          idleTimer
        })
        await evictOldestIdle()
        wakeAll(busy.waiters)
      }
    }
  }

  return {
    acquire: async ({ sessionId, signal, idleTtlMs }) => {
      const effectiveIdleTtlMs = Math.max(1, idleTtlMs ?? defaultIdleTtlMs)
      let detachedReset: string | undefined

      while (true) {
        if (disposedAll) throw new Error("Code Mode REPL pool is shut down")
        if (signal.aborted) {
          throw signal.reason instanceof Error
            ? signal.reason
            : new Error("Code Mode was cancelled")
        }

        const existing = slots.get(sessionId)
        if (existing?.state === "creating") {
          await waitForPromiseOrAbort(existing.ready.promise, signal)
          continue
        }
        if (existing?.state === "busy") {
          if (existing.detached) {
            existing.released = true
            slots.delete(sessionId)
            wakeAll(existing.waiters)
            detachedReset = "a background script is still running"
            continue
          }
          await waitForSignalOrWake(existing.waiters, signal)
          continue
        }
        if (existing?.state === "idle") {
          existing.idleTimer.cancel()
          const busy: BusySlot = {
            state: "busy",
            vm: existing.vm,
            idleTtlMs: effectiveIdleTtlMs,
            detached: false,
            released: false,
            waiters: new Set()
          }
          slots.delete(sessionId)
          slots.set(sessionId, busy)
          return makeLease(sessionId, busy, detachedReset)
        }

        const creating: CreatingSlot = {
          state: "creating",
          released: false,
          ready: Promise.withResolvers<void>()
        }
        slots.set(sessionId, creating)
        let vm: QuickJsVm | undefined
        try {
          await evictOldestIdle()
          vm = await createQuickJsVm(memoryLimitBytes === undefined ? {} : { memoryLimitBytes })
        } catch (cause) {
          if (slots.get(sessionId) === creating) slots.delete(sessionId)
          creating.ready.resolve()
          throw cause
        }

        if (creating.released || disposedAll || signal.aborted) {
          if (slots.get(sessionId) === creating) slots.delete(sessionId)
          creating.ready.resolve()
          await vm.dispose()
          if (signal.aborted) {
            throw signal.reason instanceof Error
              ? signal.reason
              : new Error("Code Mode was cancelled")
          }
          if (disposedAll) throw new Error("Code Mode REPL pool is shut down")
          throw new Error("Code Mode REPL was released")
        }

        const busy: BusySlot = {
          state: "busy",
          vm,
          idleTtlMs: effectiveIdleTtlMs,
          detached: false,
          released: false,
          waiters: new Set()
        }
        slots.delete(sessionId)
        slots.set(sessionId, busy)
        creating.ready.resolve()
        const priorReset = consumeReset(sessionId)
        return makeLease(sessionId, busy, detachedReset ?? priorReset)
      }
    },

    release: async (sessionId) => {
      resetNotes.delete(sessionId)
      const existing = slots.get(sessionId)
      if (existing === undefined) return
      slots.delete(sessionId)
      if (existing.state === "creating") {
        existing.released = true
        return
      }
      if (existing.state === "busy") {
        existing.released = true
        wakeAll(existing.waiters)
        return
      }
      existing.idleTimer.cancel()
      await existing.vm.dispose()
    },

    disposeAll: async () => {
      disposedAll = true
      resetNotes.clear()
      const idleVms: QuickJsVm[] = []
      for (const slot of slots.values()) {
        if (slot.state === "idle") {
          slot.idleTimer.cancel()
          idleVms.push(slot.vm)
        } else if (slot.state === "busy") {
          slot.released = true
          wakeAll(slot.waiters)
        } else {
          slot.released = true
        }
      }
      slots.clear()
      await Promise.allSettled(idleVms.map((vm) => vm.dispose()))
    },

    stats: () => {
      let idle = 0
      let busy = 0
      for (const slot of slots.values()) {
        if (slot.state === "idle") idle += 1
        else if (slot.state === "busy") busy += 1
      }
      return { live: idle + busy, idle, busy }
    }
  }
}
