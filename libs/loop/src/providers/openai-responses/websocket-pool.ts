import { after, type Timer } from "@arden-hq/std/timer"
import type { InputItem } from "./request.js"
import type { ResponsesWebSocket } from "./websocket.js"

const DEFAULT_MAX_AGE_MS = 55 * 60_000
const DEFAULT_IDLE_TIMEOUT_MS = 5 * 60_000

export interface ResponseContinuation {
  readonly responseId: string
  readonly properties: string
  readonly input: ReadonlyArray<string>
  readonly pendingInput: ReadonlyArray<InputItem>
}

export interface WebSocketPoolOptions {
  readonly maxAgeMs?: number
  readonly idleTimeoutMs?: number
  readonly now?: () => number
}

export interface PooledResponsesConnection {
  readonly socket: ResponsesWebSocket
  readonly events: AsyncIterator<unknown>
  readonly createdAt: number
  readonly previous: ResponseContinuation | undefined
}

interface PoolEntry extends PooledResponsesConnection {
  readonly authKey: string
  readonly idleTimer: Timer
}

export interface ResponsesWebSocketPool {
  readonly now: () => number
  readonly checkout: (key: {
    readonly routeKey: string
    readonly authKey: string
  }) => PooledResponsesConnection | undefined
  readonly release: (
    entry: PooledResponsesConnection & {
      readonly routeKey: string
      readonly authKey: string
    }
  ) => void
  readonly invalidate: (routeKey: string) => void
}

const headerValue = (headers: Readonly<Record<string, string>>, name: string): string => {
  const lower = name.toLowerCase()
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lower) return value
  }
  return ""
}

export const authFingerprint = (headers: Readonly<Record<string, string>>): string =>
  JSON.stringify([
    headerValue(headers, "authorization"),
    headerValue(headers, "chatgpt-account-id"),
    headerValue(headers, "x-openai-internal-codex-residency")
  ])

export const makeResponsesWebSocketPool = (
  options: WebSocketPoolOptions = {}
): ResponsesWebSocketPool => {
  const maxAgeMs = options.maxAgeMs ?? DEFAULT_MAX_AGE_MS
  const idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS
  const now = options.now ?? Date.now
  const entries = new Map<string, PoolEntry>()

  const drop = (routeKey: string, closeSocket: boolean): void => {
    const existing = entries.get(routeKey)
    if (existing === undefined) return
    existing.idleTimer.cancel()
    entries.delete(routeKey)
    if (closeSocket) existing.socket.close()
  }

  const isFresh = (entry: PooledResponsesConnection): boolean =>
    !entry.socket.isClosed() && now() - entry.createdAt < maxAgeMs

  return {
    now,
    checkout: ({ routeKey, authKey }) => {
      const existing = entries.get(routeKey)
      if (existing === undefined) return undefined
      existing.idleTimer.cancel()
      entries.delete(routeKey)
      if (existing.authKey !== authKey || !isFresh(existing)) {
        existing.socket.close()
        return undefined
      }
      return {
        socket: existing.socket,
        events: existing.events,
        createdAt: existing.createdAt,
        previous: existing.previous
      }
    },
    release: (entry) => {
      drop(entry.routeKey, true)
      if (!isFresh(entry)) {
        entry.socket.close()
        return
      }
      const remaining = Math.min(idleTimeoutMs, Math.max(1, maxAgeMs - (now() - entry.createdAt)))
      const idleTimer = after(
        remaining,
        () => {
          drop(entry.routeKey, true)
        },
        { unref: true }
      )
      entries.set(entry.routeKey, {
        socket: entry.socket,
        events: entry.events,
        createdAt: entry.createdAt,
        previous: entry.previous,
        authKey: entry.authKey,
        idleTimer
      })
    },
    invalidate: (routeKey) => {
      drop(routeKey, true)
    }
  }
}
