import { parseJsonText } from "@arden-hq/protocol/common"
import { Schema } from "effect"

export const SCRATCH_MAX_SESSIONS = 256
export const SCRATCH_MAX_KEYS_PER_SESSION = 64
export const SCRATCH_MAX_KEY_LENGTH = 256
export const SCRATCH_MAX_VALUE_BYTES = 512 * 1024
export const SCRATCH_MAX_SESSION_BYTES = 8 * 1024 * 1024

export interface SessionScratchStoreOptions {
  readonly maxSessions?: number
  readonly maxKeysPerSession?: number
  readonly maxKeyLength?: number
  readonly maxValueBytes?: number
  readonly maxSessionBytes?: number
}

export interface ScriptScratchBridge {
  readonly get: (key: string) => Schema.Json
  readonly put: (key: string, value: Schema.Json) => boolean
  readonly delete: (key: string) => boolean
  readonly list: (prefix?: string) => ReadonlyArray<string>
}

export interface SessionScratchStore {
  readonly forSession: (sessionId: string) => ScriptScratchBridge
}

interface ScratchEntry {
  readonly json: string
  readonly bytes: number
}

interface SessionBucket {
  readonly entries: Map<string, ScratchEntry>
  totalBytes: number
}

const decodeJson = Schema.decodeUnknownSync(Schema.Json)

export const createSessionScratchStore = ({
  maxSessions = SCRATCH_MAX_SESSIONS,
  maxKeysPerSession = SCRATCH_MAX_KEYS_PER_SESSION,
  maxKeyLength = SCRATCH_MAX_KEY_LENGTH,
  maxValueBytes = SCRATCH_MAX_VALUE_BYTES,
  maxSessionBytes = SCRATCH_MAX_SESSION_BYTES
}: SessionScratchStoreOptions = {}): SessionScratchStore => {
  const sessions = new Map<string, SessionBucket>()

  const touchBucket = (sessionId: string): SessionBucket | undefined => {
    const bucket = sessions.get(sessionId)
    if (bucket === undefined) return undefined
    sessions.delete(sessionId)
    sessions.set(sessionId, bucket)
    return bucket
  }

  const assertValidKey = (key: string): void => {
    if (key.length === 0 || key.length > maxKeyLength) {
      throw new Error(`scratch key must be 1-${maxKeyLength} characters`)
    }
  }

  const serializeValue = (key: string, value: Schema.Json): ScratchEntry => {
    let serialized: string | undefined
    try {
      serialized = JSON.stringify(value)
    } catch {
      throw new Error(`scratch value for "${key}" must be JSON-serializable`)
    }
    if (serialized === undefined) {
      throw new Error(`scratch value for "${key}" must be JSON-serializable`)
    }
    const bytes = Buffer.byteLength(serialized, "utf8")
    if (bytes > maxValueBytes) {
      throw new Error(`scratch value for "${key}" exceeds ${maxValueBytes} bytes`)
    }
    return { json: serialized, bytes }
  }

  const evictOldestIfFull = (): void => {
    while (sessions.size >= maxSessions) {
      const oldest = sessions.keys().next().value
      if (oldest === undefined) break
      sessions.delete(oldest)
    }
  }

  return {
    forSession: (sessionId) => ({
      get: (key) => {
        assertValidKey(key)
        const bucket = touchBucket(sessionId)
        const entry = bucket?.entries.get(key)
        if (entry === undefined) return null
        return decodeJson(parseJsonText(entry.json))
      },
      put: (key, value) => {
        assertValidKey(key)
        const entry = serializeValue(key, value)
        const existingBucket = touchBucket(sessionId)
        const existingEntry = existingBucket?.entries.get(key)
        const currentKeys = existingBucket?.entries.size ?? 0
        if (existingEntry === undefined && currentKeys >= maxKeysPerSession) {
          throw new Error(`session scratch allows at most ${maxKeysPerSession} keys`)
        }
        const currentBytes = existingBucket?.totalBytes ?? 0
        const nextTotalBytes = currentBytes - (existingEntry?.bytes ?? 0) + entry.bytes
        if (nextTotalBytes > maxSessionBytes) {
          throw new Error(`session scratch exceeds ${maxSessionBytes} bytes`)
        }
        let bucket = existingBucket
        if (bucket === undefined) {
          evictOldestIfFull()
          bucket = { entries: new Map(), totalBytes: 0 }
          sessions.set(sessionId, bucket)
        }
        bucket.entries.set(key, entry)
        bucket.totalBytes = nextTotalBytes
        return true
      },
      delete: (key) => {
        assertValidKey(key)
        const bucket = touchBucket(sessionId)
        if (bucket === undefined) return false
        const existing = bucket.entries.get(key)
        if (existing === undefined) return false
        bucket.entries.delete(key)
        bucket.totalBytes -= existing.bytes
        if (bucket.entries.size === 0) {
          sessions.delete(sessionId)
        }
        return true
      },
      list: (prefix = "") => {
        const bucket = touchBucket(sessionId)
        if (bucket === undefined) return []
        return [...bucket.entries.keys()].filter((k) => k.startsWith(prefix)).sort()
      }
    })
  }
}
