import type { ModelProvider, ModelProviderSession } from "@arden-hq/loop"
import { after, type Timer } from "@arden-hq/std/timer"

const DEFAULT_IDLE_TTL_MS = 5 * 60_000
const DEFAULT_MAX_IDLE_SESSIONS = 16

interface IdleEntry {
  readonly provider: ModelProvider
  readonly session: ModelProviderSession
  readonly timer: Timer
}

interface ProviderSessionLease {
  readonly session: ModelProviderSession
  readonly release: (options: { readonly reusable: boolean }) => Promise<void>
}

export interface ProviderSessionPool {
  readonly acquire: (input: {
    readonly sessionId: string
    readonly provider: ModelProvider
    readonly open: () => PromiseLike<ModelProviderSession> | ModelProviderSession
  }) => Promise<ProviderSessionLease>
  readonly evictOtherProviders: (provider: ModelProvider) => void
  readonly closeAll: () => void
  readonly size: () => number
}

export const makeProviderSessionPool = (options?: {
  readonly idleTtlMs?: number
  readonly maxIdleSessions?: number
}): ProviderSessionPool => {
  const idleTtlMs = options?.idleTtlMs ?? DEFAULT_IDLE_TTL_MS
  const maxIdleSessions = options?.maxIdleSessions ?? DEFAULT_MAX_IDLE_SESSIONS
  const idle = new Map<string, IdleEntry>()
  const inUse = new Set<string>()
  let generation = 0
  let activeProvider: ModelProvider | undefined

  const closeQuietly = (session: ModelProviderSession): void => {
    void Promise.resolve(session.close()).catch(() => undefined)
  }

  const removeIdle = (sessionId: string): IdleEntry | undefined => {
    const entry = idle.get(sessionId)
    if (entry === undefined) return undefined
    entry.timer.cancel()
    idle.delete(sessionId)
    return entry
  }

  const evictOverflow = (): void => {
    while (idle.size > maxIdleSessions) {
      const oldestKey = idle.keys().next().value
      if (oldestKey === undefined) return
      const evicted = removeIdle(oldestKey)
      if (evicted !== undefined) closeQuietly(evicted.session)
    }
  }

  const park = (
    sessionId: string,
    provider: ModelProvider,
    session: ModelProviderSession
  ): void => {
    const existing = removeIdle(sessionId)
    if (existing !== undefined && existing.session !== session) closeQuietly(existing.session)
    const timer = after(
      idleTtlMs,
      () => {
        const current = idle.get(sessionId)
        if (current?.session !== session) return
        idle.delete(sessionId)
        closeQuietly(session)
      },
      { unref: true }
    )
    idle.set(sessionId, { provider, session, timer })
    evictOverflow()
  }

  return {
    acquire: async ({ sessionId, provider, open }) => {
      if (inUse.has(sessionId)) {
        const oneShot = await open()
        let released = false
        return {
          session: oneShot,
          release: async () => {
            if (released) return
            released = true
            await oneShot.close()
          }
        }
      }
      inUse.add(sessionId)
      const acquiredGeneration = generation
      let session: ModelProviderSession
      try {
        const cached = removeIdle(sessionId)
        if (cached !== undefined && cached.provider === provider) {
          session = cached.session
        } else {
          if (cached !== undefined) closeQuietly(cached.session)
          session = await open()
        }
      } catch (cause) {
        inUse.delete(sessionId)
        throw cause
      }
      let released = false
      return {
        session,
        release: async ({ reusable }) => {
          if (released) return
          released = true
          inUse.delete(sessionId)
          if (
            reusable &&
            acquiredGeneration === generation &&
            (activeProvider === undefined || activeProvider === provider) &&
            maxIdleSessions > 0 &&
            idleTtlMs > 0
          ) {
            park(sessionId, provider, session)
            return
          }
          await session.close()
        }
      }
    },
    evictOtherProviders: (provider) => {
      activeProvider = provider
      for (const [sessionId, entry] of [...idle.entries()]) {
        if (entry.provider === provider) continue
        removeIdle(sessionId)
        closeQuietly(entry.session)
      }
    },
    closeAll: () => {
      generation += 1
      activeProvider = undefined
      for (const sessionId of [...idle.keys()]) {
        const entry = removeIdle(sessionId)
        if (entry !== undefined) closeQuietly(entry.session)
      }
    },
    size: () => idle.size
  }
}
