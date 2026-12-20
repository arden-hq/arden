import { parseJsonText } from "@arden-hq/protocol/common"
import { errorMessage } from "@arden-hq/std/errors"
import { Schema } from "effect"
import {
  SCRIPT_SCRATCH_LIMITS,
  type ScriptKvOp,
  type ScriptScratchEntry
} from "../../persistence/scripts/durable.js"

const SCRATCH_MAX_SESSIONS = 256

export interface SessionScratchStoreOptions {
  readonly maxSessions?: number
  readonly maxKeysPerSession?: number
  readonly maxKeyLength?: number
  readonly maxValueBytes?: number
  readonly maxSessionBytes?: number
  readonly persistence?: ScratchPersistence | undefined
}

interface ScratchPersistence {
  readonly load: (sessionId: string) => Promise<ReadonlyArray<ScriptScratchEntry>>
  readonly commit: (sessionId: string, ops: ReadonlyArray<ScriptKvOp>) => Promise<void>
}

interface ScriptScratchRun {
  readonly get: (key: string) => Schema.Json
  readonly put: (key: string, value: Schema.Json) => boolean
  readonly delete: (key: string) => boolean
  readonly list: (prefix?: string) => ReadonlyArray<string>
  readonly commit: () => Promise<void>
  readonly pendingWrites: () => ReadonlyArray<ScriptKvOp>
}

export interface ScriptScratchBridge {
  readonly get: (key: string) => Schema.Json
  readonly put: (key: string, value: Schema.Json) => boolean
  readonly delete: (key: string) => boolean
  readonly list: (prefix?: string) => ReadonlyArray<string>
  readonly beginRun: (
    snapshot?: () => Promise<ReadonlyArray<ScriptScratchEntry>>
  ) => Promise<ScriptScratchRun>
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

type StagedOp = { readonly kind: "put"; readonly entry: ScratchEntry } | { readonly kind: "delete" }

const decodeJson = Schema.decodeUnknownSync(Schema.Json)

export const createSessionScratchStore = ({
  maxSessions = SCRATCH_MAX_SESSIONS,
  maxKeysPerSession = SCRIPT_SCRATCH_LIMITS.keys,
  maxKeyLength = SCRIPT_SCRATCH_LIMITS.keyLength,
  maxValueBytes = SCRIPT_SCRATCH_LIMITS.valueBytes,
  maxSessionBytes = SCRIPT_SCRATCH_LIMITS.sessionBytes,
  persistence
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

  const putIntoBucket = (bucket: SessionBucket, key: string, entry: ScratchEntry): void => {
    const existing = bucket.entries.get(key)
    if (existing === undefined && bucket.entries.size >= maxKeysPerSession) {
      throw new Error(`session scratch allows at most ${maxKeysPerSession} keys`)
    }
    const nextTotalBytes = bucket.totalBytes - (existing?.bytes ?? 0) + entry.bytes
    if (nextTotalBytes > maxSessionBytes) {
      throw new Error(`session scratch exceeds ${maxSessionBytes} bytes`)
    }
    bucket.entries.set(key, entry)
    bucket.totalBytes = nextTotalBytes
  }

  const deleteFromBucket = (bucket: SessionBucket, key: string): boolean => {
    const existing = bucket.entries.get(key)
    if (existing === undefined) return false
    bucket.entries.delete(key)
    bucket.totalBytes -= existing.bytes
    return true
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
        let bucket = touchBucket(sessionId)
        if (bucket === undefined) {
          const probe: SessionBucket = { entries: new Map(), totalBytes: 0 }
          putIntoBucket(probe, key, entry)
          evictOldestIfFull()
          sessions.set(sessionId, probe)
          return true
        }
        putIntoBucket(bucket, key, entry)
        return true
      },
      delete: (key) => {
        assertValidKey(key)
        const bucket = touchBucket(sessionId)
        if (bucket === undefined) return false
        const removed = deleteFromBucket(bucket, key)
        if (bucket.entries.size === 0) {
          sessions.delete(sessionId)
        }
        return removed
      },
      list: (prefix = "") => {
        const bucket = touchBucket(sessionId)
        if (bucket === undefined) return []
        return [...bucket.entries.keys()].filter((k) => k.startsWith(prefix)).sort()
      },
      beginRun: async (snapshot) => {
        const source = touchBucket(sessionId)
        const staged: SessionBucket = {
          entries: new Map(source?.entries ?? []),
          totalBytes: source?.totalBytes ?? 0
        }
        if (persistence !== undefined) {
          const rows = await (snapshot === undefined ? persistence.load(sessionId) : snapshot())
          for (const { key, json } of rows)
            putIntoBucket(staged, key, { json, bytes: Buffer.byteLength(json, "utf8") })
        }
        const ops = new Map<string, StagedOp>()
        let committed = false
        const pendingWrites = (): ReadonlyArray<ScriptKvOp> =>
          [...ops.entries()].map(([key, op]) =>
            op.kind === "delete"
              ? { kind: "delete", key }
              : { kind: "put", key, json: op.entry.json }
          )
        return {
          get: (key) => {
            assertValidKey(key)
            const entry = staged.entries.get(key)
            if (entry === undefined) return null
            return decodeJson(parseJsonText(entry.json))
          },
          put: (key, value) => {
            assertValidKey(key)
            const entry = serializeValue(key, value)
            putIntoBucket(staged, key, entry)
            ops.set(key, { kind: "put", entry })
            return true
          },
          delete: (key) => {
            assertValidKey(key)
            const removed = deleteFromBucket(staged, key)
            ops.set(key, { kind: "delete" })
            return removed
          },
          list: (prefix = "") =>
            [...staged.entries.keys()].filter((k) => k.startsWith(prefix)).sort(),
          pendingWrites,
          commit: async () => {
            if (committed || ops.size === 0) return
            if (persistence !== undefined) {
              await persistence.commit(sessionId, pendingWrites())
              committed = true
              return
            }
            const current = touchBucket(sessionId)
            const target: SessionBucket = {
              entries: new Map(current?.entries ?? []),
              totalBytes: current?.totalBytes ?? 0
            }
            for (const [key, op] of ops.entries()) {
              if (op.kind === "delete") deleteFromBucket(target, key)
              else putIntoBucket(target, key, op.entry)
            }
            committed = true
            if (target.entries.size === 0) {
              sessions.delete(sessionId)
              return
            }
            if (current === undefined) {
              evictOldestIfFull()
            }
            sessions.set(sessionId, target)
          }
        }
      }
    })
  }
}

const scratchFail = (message: string): Schema.Json => ({
  kind: "script_scratch_result",
  status: "failed",
  message
})

const scratchOk = (value: Schema.Json): Schema.Json => ({
  kind: "script_scratch_result",
  status: "succeeded",
  value
})

export const dispatchScratchRpc = async (
  request: Readonly<Record<string, Schema.Json>>,
  loadRun: (() => Promise<ScriptScratchRun>) | undefined
): Promise<Schema.Json> => {
  if (loadRun === undefined) {
    return scratchFail(
      "scratch is only available in inline Code Mode scripts; use state in saved scripts"
    )
  }
  try {
    const run = await loadRun()
    const op = request["op"]
    if (op === "list") {
      const prefix = typeof request["prefix"] === "string" ? request["prefix"] : undefined
      return scratchOk([...run.list(prefix)])
    }
    const key = request["key"]
    if (typeof key !== "string") return scratchFail("scratch key must be a string")
    if (op === "get") return scratchOk(run.get(key))
    if (op === "put") return scratchOk(run.put(key, request["value"] ?? null))
    if (op === "delete") return scratchOk(run.delete(key))
    return scratchFail("Unknown scratch operation")
  } catch (cause: unknown) {
    return scratchFail(errorMessage(cause, "Scratch operation failed"))
  }
}
