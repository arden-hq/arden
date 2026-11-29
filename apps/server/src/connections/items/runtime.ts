import { parseJsonBody } from "@arden-hq/protocol/common"
import { clipLine } from "@arden-hq/std/text"
import { DateTime, Effect, Layer, Option, Queue, Schema } from "effect"
import { hasReadyCalendar, watchedCalendars } from "../../automations/producers/calendar.js"
import type { PowerHost } from "../../config/options.js"
import { GoogleConnections } from "../../google/service.js"
import { timerSleep } from "../../lib/timer-sleep.js"
import { McpConnections } from "../../mcp/service.js"
import {
  CONNECTION_ITEM_KEEP_DAYS,
  ConnectionItemStore,
  type ConnectionItemDetail,
  type FetchedConnectionItem
} from "../../persistence/connections/store.js"
import { calendarItemAccount, fetchCalendar } from "./calendar.js"
import { FetchError, fetchGmail, hasReadyGmail, redactText } from "./gmail.js"

const GITHUB_ACCOUNT = "github"
const SUBJECT_URL = /^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/]+)\/(?:issues|pulls)\/(\d+)$/

const NotificationSchema = Schema.Struct({
  id: Schema.String,
  reason: Schema.String,
  updated_at: Schema.String,
  subject: Schema.Struct({
    title: Schema.String,
    url: Schema.NullOr(Schema.String),
    type: Schema.String
  }),
  repository: Schema.Struct({ full_name: Schema.String })
})

const words = (value: string): string =>
  value.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/_/g, " ")
const later = (left: string, right: string): boolean => Date.parse(left) > Date.parse(right)
const nextPage = (link: string | null): string | undefined =>
  /<([^>]+)>;\s*rel="next"/.exec(link ?? "")?.[1]

const fetchGitHub = Effect.fn("ConnectionItems.fetchGitHub")(function* (input: {
  readonly token: string
  readonly cursor: string | undefined
  readonly since: string | undefined
}): Effect.fn.Return<
  {
    readonly cursor: string | undefined
    readonly since: string | undefined
    readonly pollAfter: string
    readonly items: ReadonlyArray<FetchedConnectionItem>
  },
  FetchError
> {
  const now = yield* DateTime.now
  const oldest = DateTime.formatIso(DateTime.subtract(now, { days: CONNECTION_ITEM_KEEP_DAYS }))
  const asked = input.since ?? DateTime.formatIso(DateTime.subtract(now, { days: 3 }))
  const since = later(asked, oldest) ? asked : oldest
  const query = new URLSearchParams({ participating: "true", per_page: "50", since })
  const request = (url: string, first: boolean) =>
    Effect.tryPromise({
      try: () =>
        globalThis.fetch(url, {
          headers: {
            Accept: "application/vnd.github+json",
            Authorization: `Bearer ${input.token}`,
            "User-Agent": "Arden",
            "X-GitHub-Api-Version": "2022-11-28",
            ...(first && input.cursor !== undefined ? { "If-Modified-Since": input.cursor } : {})
          },
          signal: AbortSignal.timeout(15_000)
        }),
      catch: (cause) =>
        new FetchError({ source: "github", message: "GitHub could not be reached", cause })
    })
  const page = Effect.fnUntraced(function* (response: Response) {
    if (!response.ok)
      return yield* new FetchError({
        source: "github",
        message: `GitHub answered ${response.status} for notifications`
      })
    const body = yield* Effect.tryPromise({
      try: () => parseJsonBody(response),
      catch: (cause) =>
        new FetchError({ source: "github", message: "GitHub sent invalid data", cause })
    })
    return yield* Schema.decodeUnknownEffect(Schema.Array(NotificationSchema))(body).pipe(
      Effect.mapError(
        (cause) => new FetchError({ source: "github", message: "GitHub sent invalid data", cause })
      )
    )
  })
  const response = yield* request(`https://api.github.com/notifications?${query}`, true)
  const interval = Number(response.headers.get("x-poll-interval") ?? 60)
  const pollAfter = DateTime.formatIso(
    DateTime.add(now, { seconds: Number.isFinite(interval) && interval > 0 ? interval : 60 })
  )
  if (response.status === 304)
    return { cursor: input.cursor, since: input.since, pollAfter, items: [] }
  const notifications = [...(yield* page(response))]
  let next = nextPage(response.headers.get("link"))
  for (let pages = 1; next !== undefined && pages < 5; pages += 1) {
    const more = yield* request(next, false)
    notifications.push(...(yield* page(more)))
    next = nextPage(more.headers.get("link"))
  }
  const fresh = notifications.filter((n) => !later(since, n.updated_at))
  return {
    cursor: response.headers.get("last-modified") ?? input.cursor,
    since: fresh.reduce(
      (newest, n) => (later(n.updated_at, newest) ? n.updated_at : newest),
      since
    ),
    pollAfter,
    items: fresh
      .filter((n) => n.reason !== "ci_activity")
      .map((n): FetchedConnectionItem => {
        const match = SUBJECT_URL.exec(n.subject.url ?? "")
        const repository = n.repository.full_name
        return {
          source: "github",
          account: GITHUB_ACCOUNT,
          externalId: `${n.id}@${n.updated_at}`,
          threadKey: match === null ? `thread:${n.id}` : `${match[1]}#${match[2]}`,
          title: clipLine(`${repository}: ${redactText(n.subject.title, 300)}`, 300),
          sender: clipLine(repository, 200),
          receivedAt: n.updated_at,
          snippet: clipLine(`${words(n.subject.type)}, ${words(n.reason)}.`, 280),
          detail: undefined as ConnectionItemDetail | undefined
        }
      })
  }
})

export const connectionItemsRuntime = (options: {
  readonly power: PowerHost | undefined
}): Layer.Layer<never, never, ConnectionItemStore | GoogleConnections | McpConnections> =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const store = yield* ConnectionItemStore
      const google = yield* GoogleConnections
      const mcp = yield* McpConnections
      const wakes = yield* Queue.dropping<"wake">(1)
      const unsubscribe = options.power?.onSleep((asleep) => {
        if (!asleep) Queue.offerUnsafe(wakes, "wake")
      })
      yield* Effect.addFinalizer(() => Effect.sync(() => unsubscribe?.()))

      const gmail = Effect.gen(function* () {
        for (const account of (yield* google.list()).accounts.filter(hasReadyGmail)) {
          yield* Effect.gen(function* () {
            const cursor = yield* store.cursor("gmail", account.id)
            const fetched = yield* fetchGmail({ google, store, account, cursor: cursor?.cursor })
            yield* store.saveFetch({
              source: "gmail",
              account: account.id,
              cursor: fetched.cursor,
              pollAfter: undefined,
              since: undefined,
              items: fetched.items
            })
          }).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("Gmail items could not be fetched", { account: account.id, cause })
            )
          )
        }
      })

      const github = Effect.gen(function* () {
        const token = yield* mcp.github.token()
        if (token === undefined) return
        const cursor = yield* store.cursor("github", GITHUB_ACCOUNT)
        const now = DateTime.formatIso(yield* DateTime.now)
        if (cursor?.pollAfter !== undefined && cursor.pollAfter > now) return
        const fetched = yield* fetchGitHub({ token, cursor: cursor?.cursor, since: cursor?.since })
        yield* store.saveFetch({
          source: "github",
          account: GITHUB_ACCOUNT,
          cursor: fetched.cursor,
          pollAfter: fetched.pollAfter,
          since: fetched.since,
          items: fetched.items
        })
      })

      const calendar = Effect.gen(function* () {
        for (const account of (yield* google.list()).accounts.filter(hasReadyCalendar)) {
          const calendarIds = yield* watchedCalendars(account).pipe(
            Effect.provideService(GoogleConnections, google)
          )
          for (const calendarId of calendarIds) {
            const stored = calendarItemAccount(account.id, calendarId)
            yield* Effect.gen(function* () {
              const cursor = yield* store.cursor("calendar", stored)
              const fetched = yield* fetchCalendar({
                google,
                account,
                calendarId,
                cursor: cursor?.cursor
              })
              yield* store.saveFetch({
                source: "calendar",
                account: stored,
                cursor: fetched.cursor,
                pollAfter: undefined,
                since: undefined,
                items: fetched.items
              })
            }).pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("Calendar changes could not be fetched", {
                  account: stored,
                  cause
                })
              )
            )
          }
        }
      })

      const prune = Effect.gen(function* () {
        const before = DateTime.formatIso(
          DateTime.subtract(yield* DateTime.now, { days: CONNECTION_ITEM_KEEP_DAYS })
        )
        yield* store.prune(before)
      })

      const cycle = Effect.gen(function* () {
        yield* gmail.pipe(
          Effect.catchCause((cause) => Effect.logWarning("Gmail items fetch failed", cause))
        )
        yield* github.pipe(
          Effect.catchCause((cause) => Effect.logWarning("GitHub items fetch failed", cause))
        )
        yield* calendar.pipe(
          Effect.catchCause((cause) => Effect.logWarning("Calendar changes fetch failed", cause))
        )
        yield* prune.pipe(
          Effect.catchCause((cause) => Effect.logWarning("Old items could not be removed", cause))
        )
      })

      const next = Queue.take(wakes).pipe(
        Effect.timeoutOption("5 minutes"),
        Effect.flatMap((woken) => (Option.isSome(woken) ? timerSleep("15 seconds") : Effect.void))
      )

      yield* Effect.forkScoped(
        timerSleep("1 minute").pipe(
          Effect.andThen(cycle),
          Effect.andThen(next.pipe(Effect.andThen(cycle), Effect.forever))
        )
      )
    })
  )
