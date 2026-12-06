import { parseCalendarDay } from "@arden-hq/std/time"
import { posix } from "node:path"

const LEADING_DAY = /^(\d{4}-\d{2}-\d{2})(?:$|[^\d])/u
const ANY_DAY = /(?:^|[^\d])(\d{4}-\d{2}-\d{2})(?:$|[^\d])/gu
const FILENAME_CLOCK = /(?:\d{4}-\d{2}-\d{2})[T _-](\d{2})[:-]?(\d{2})(?:[:-]?(\d{2}))?/u

export const extractCalendarDay = (
  path: string,
  mode: "leading" | "any" = "any"
): string | undefined => {
  const stem = posix.basename(path, posix.extname(path))
  if (mode === "leading") {
    const match = LEADING_DAY.exec(stem)?.[1]
    return match !== undefined && parseCalendarDay(match) !== undefined ? match : undefined
  }
  for (const match of stem.matchAll(ANY_DAY)) {
    const candidate = match[1]
    if (candidate !== undefined && parseCalendarDay(candidate) !== undefined) return candidate
  }
  return undefined
}

export const extractFilenameClockSeconds = (path: string): number | undefined => {
  const stem = posix.basename(path, posix.extname(path))
  const match = FILENAME_CLOCK.exec(stem)
  if (match === null) return undefined
  const hours = Number.parseInt(match[1] ?? "", 10)
  const minutes = Number.parseInt(match[2] ?? "", 10)
  const seconds = match[3] === undefined ? 0 : Number.parseInt(match[3], 10)
  if (hours > 23 || minutes > 59 || seconds > 59) return undefined
  return hours * 3_600 + minutes * 60 + seconds
}
