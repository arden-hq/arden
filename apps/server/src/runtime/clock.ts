import { Context } from "effect"
import { readFileSync } from "node:fs"

export interface WallClock {
  readonly now: () => number
}

export const systemClock: WallClock = { now: () => Date.now() }

const CLOCK_STAMP = /^@?(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2}(?:\.\d+)?)(Z|[+-]\d{2}:?\d{2})?$/

export const readClockFile = (file: string): Date | undefined => {
  try {
    const raw = readFileSync(file, "utf8").trim()
    if (raw.length === 0) return undefined
    const match = CLOCK_STAMP.exec(raw)
    if (match === null) {
      throw new Error(`Invalid clockFile timestamp in ${file}: ${JSON.stringify(raw)}`)
    }
    const parsed = new Date(`${match[1]}T${match[2]}${match[3] ?? "Z"}`)
    if (Number.isNaN(parsed.getTime())) {
      throw new Error(`Invalid clockFile date in ${file}: ${JSON.stringify(raw)}`)
    }
    return parsed
  } catch (cause) {
    if (typeof cause === "object" && cause !== null && "code" in cause && cause.code === "ENOENT") {
      return undefined
    }
    throw cause
  }
}

export const fileClock = (file: string, fallback: WallClock = systemClock): WallClock => ({
  now: () => readClockFile(file)?.getTime() ?? fallback.now()
})

export const ServerClock = Context.Reference<WallClock>("@arden-hq/server/runtime/ServerClock", {
  defaultValue: () => systemClock
})

export const currentMillis = (clock: WallClock = systemClock): number => clock.now()

export const iso = (epochMillis: number): string => new Date(epochMillis).toISOString()

export const currentIso = (clock: WallClock = systemClock): string => iso(clock.now())
