export const LOG_MAX_LINES = 200
const LOG_MAX_BYTES = 32_768
export const LOG_MAX_LINE_CHARS = 2_000
export const LOG_TRUNCATED_MARKER = "[code mode logs truncated]"

export interface LogCollector {
  readonly add: (message: string) => boolean
  readonly isTruncated: () => boolean
  readonly snapshot: () => ReadonlyArray<string>
}

export const createLogCollector = (): LogCollector => {
  const entries: Array<string> = []
  let usedBytes = 0
  let truncated = false

  return {
    add: (raw) => {
      if (truncated) return false
      const line = raw.length > LOG_MAX_LINE_CHARS ? raw.slice(0, LOG_MAX_LINE_CHARS) : raw
      const cost = Math.max(1, Buffer.byteLength(line, "utf8"))
      if (entries.length >= LOG_MAX_LINES || usedBytes + cost > LOG_MAX_BYTES) {
        truncated = true
        entries.push(LOG_TRUNCATED_MARKER)
        return false
      }
      entries.push(line)
      usedBytes += cost
      return true
    },
    isTruncated: () => truncated,
    snapshot: () => [...entries]
  }
}

export const formatLogSection = (logs: ReadonlyArray<string>): string | undefined => {
  if (logs.length === 0) return undefined
  const out: Array<string> = []
  let usedBytes = 0
  for (const line of logs) {
    if (line === LOG_TRUNCATED_MARKER) {
      out.push(line)
      break
    }
    const cost = Math.max(1, Buffer.byteLength(line, "utf8"))
    const separatorBytes = out.length === 0 ? 0 : 1
    if (usedBytes + separatorBytes + cost > LOG_MAX_BYTES) {
      out.push(LOG_TRUNCATED_MARKER)
      break
    }
    out.push(line)
    usedBytes += separatorBytes + cost
  }
  return out.join("\n")
}
