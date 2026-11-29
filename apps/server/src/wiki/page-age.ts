import { countOf } from "@arden-hq/std/count"
import { utcDay } from "@arden-hq/std/time"
import { DateTime, Effect, Option } from "effect"

import type { WikiListingMethods } from "./listing.js"
import type { PageTimes } from "./snapshot.js"

const DAY_MS = 86_400_000

const changedAgo = (updatedAt: string | null | undefined, now: number): string | undefined => {
  if (updatedAt === null || updatedAt === undefined) return undefined
  const at = DateTime.make(updatedAt)
  if (Option.isNone(at)) return undefined
  const days = Math.max(
    0,
    Math.floor(now / DAY_MS) - Math.floor(DateTime.toEpochMillis(at.value) / DAY_MS)
  )
  return days === 0 ? "today" : `${countOf(days, "day")} ago`
}

export const loadPageAges = Effect.fn("Wiki.loadPageAges")(function* (
  wiki: Pick<WikiListingMethods, "pageTimes">,
  head: Parameters<WikiListingMethods["pageTimes"]>[0]
) {
  const now = DateTime.toEpochMillis(yield* DateTime.now)
  const times = yield* wiki
    .pageTimes(head)
    .pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Memory page times unavailable", cause).pipe(
          Effect.as(new Map<string, PageTimes>())
        )
      )
    )
  return {
    lines: new Map(
      [...times].flatMap(([pageId, { updatedAt }]) => {
        const ago = changedAgo(updatedAt, now)
        return ago === undefined || updatedAt === null
          ? []
          : [[pageId, `Last changed: ${utcDay(updatedAt)} (${ago})`] as const]
      })
    ),
    ago: (pageId: string) => changedAgo(times.get(pageId)?.updatedAt, now)
  }
})

export const PAGE_AGE_RULE =
  "Nothing on a page is newer than its last change. A status, plan, price or date on it may have moved since: when that matters to the answer, say as of when, or check with a tool."
