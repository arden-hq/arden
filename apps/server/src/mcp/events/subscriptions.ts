import type { JsonValue } from "@arden-hq/protocol"
import type { McpEvent } from "@arden-hq/protocol/mcp"
import { errorMessage } from "@arden-hq/std/errors"
import { backoffDelayMs } from "@arden-hq/std/retry"
import { type Cause, Context, Effect, Fiber, Option, Queue, Result, Scope } from "effect"

import { currentMillis } from "../../runtime/clock.js"
import { operationalCauseText } from "../../runtime/operational-events.js"
import {
  MCP_EVENT_STREAM_END,
  McpEventRequestError,
  type McpChannel,
  type McpEventStreamEnd
} from "../channel.js"
import type { McpLiveEvents } from "../runtime.js"
import {
  decodeEventsPage,
  decodePollResult,
  EVENT_ERROR_CODES,
  MCP_STREAM_SIGNAL,
  type McpEventOccurrence,
  type McpStreamSignal
} from "./wire.js"

const LIST_TIMEOUT_MS = 30_000
const MAX_LIST_PAGES = 20
const MAX_EVENTS = 512
const POLL_TIMEOUT_MS = 60_000
const REPLAY_WINDOW_MS = 60 * 60_000
const POLL_MAX_EVENTS = 100
const DEFAULT_POLL_MS = 30_000
const MIN_POLL_MS = 1_000
const MAX_POLL_MS = 60 * 60_000
const STREAM_ACTIVATION_MS = 90_000
const STREAM_SILENCE_MS = 75_000
const STREAM_QUEUE = 1_024
const WAIT_FOR_APP_MS = 2_000
const BACKOFF = { initialMs: 1_000, maxMs: 5 * 60_000 }
const FORBIDDEN_RETRY_MS = 15 * 60_000

export const listMcpEvents = async (
  channel: Pick<McpChannel, "request">
): Promise<ReadonlyArray<McpEvent>> => {
  const deadline = currentMillis() + LIST_TIMEOUT_MS
  const seen = new Set<string>()
  const events: Array<McpEvent> = []
  let cursor: string | undefined
  for (let page = 0; page < MAX_LIST_PAGES; page += 1) {
    const remaining = deadline - currentMillis()
    if (remaining <= 0) throw new McpEventRequestError("MCP events/list timed out", undefined)
    const decoded = decodeEventsPage(
      await channel.request("events/list", cursor === undefined ? {} : { cursor }, {
        timeoutMs: remaining
      })
    )
    if (decoded === undefined)
      throw new McpEventRequestError("MCP events/list returned an unreadable page", undefined)
    for (const event of decoded.events) {
      if (seen.has(event.name)) continue
      seen.add(event.name)
      events.push(event)
    }
    if (events.length > MAX_EVENTS)
      throw new McpEventRequestError("MCP server lists too many events", undefined)
    if (decoded.nextCursor === undefined || decoded.nextCursor === cursor) return events
    cursor = decoded.nextCursor
  }
  throw new McpEventRequestError("MCP events/list has too many pages", undefined)
}

export interface McpEventSubscription {
  readonly key: string
  readonly server: string
  readonly event: string
  readonly arguments: Readonly<Record<string, JsonValue>>
}

interface McpEventBatch {
  readonly occurrences: ReadonlyArray<McpEventOccurrence>
  readonly cursor: string | undefined
}

export interface McpEventSink {
  readonly cursor: (
    subscription: McpEventSubscription
  ) => Effect.Effect<string | undefined, Cause.YieldableError>
  readonly deliver: (
    subscription: McpEventSubscription,
    batch: McpEventBatch
  ) => Effect.Effect<void, Cause.YieldableError>
}

export class McpEvents extends Context.Service<
  McpEvents,
  {
    readonly follow: (
      subscriptions: ReadonlyArray<McpEventSubscription>,
      sink: McpEventSink
    ) => Effect.Effect<void>
  }
>()("@arden-hq/server/mcp/McpEvents") {}

interface SessionEnd {
  readonly healthy: boolean
  readonly forbidden: boolean
  readonly why: string
}

type StreamItem =
  | { readonly kind: "signal"; readonly signal: McpStreamSignal }
  | { readonly kind: "end"; readonly end: McpEventStreamEnd }

interface LiveEvent extends McpLiveEvents {
  readonly event: McpEvent
}

export const makeMcpEventSubscriptions = Effect.fnUntraced(function* (
  live: (server: string) => McpLiveEvents | undefined
) {
  const scope = yield* Scope.Scope
  const running = new Map<string, Fiber.Fiber<never>>()
  let sink: McpEventSink | undefined

  const currentSink = Effect.suspend(() =>
    sink === undefined ? Effect.die(new Error("MCP event sink is not set")) : Effect.succeed(sink)
  )
  const annotate = (sub: McpEventSubscription) =>
    Effect.annotateLogs({ server: sub.server, event: sub.event })

  const awaitApp = Effect.fnUntraced(function* (sub: McpEventSubscription) {
    let warned = false
    while (true) {
      const connection = live(sub.server)
      const event = connection?.events.find((candidate) => candidate.name === sub.event)
      if (connection !== undefined && event !== undefined)
        return { ...connection, event } satisfies LiveEvent
      if (connection !== undefined && !warned) {
        warned = true
        yield* Effect.logWarning("MCP app does not list an event an Automation waits for").pipe(
          annotate(sub)
        )
      }
      yield* Effect.sleep(WAIT_FOR_APP_MS)
    }
  })

  const pollSession = Effect.fnUntraced(function* (sub: McpEventSubscription, app: LiveEvent) {
    let cursor = yield* (yield* currentSink).cursor(sub)
    let healthy = false
    while (live(sub.server)?.client === app.client) {
      const polled = yield* Effect.tryPromise({
        try: async (signal) => {
          const decoded = decodePollResult(
            await app.channel.request(
              "events/poll",
              {
                name: sub.event,
                arguments: sub.arguments,
                cursor: cursor ?? null,
                maxAgeMs: REPLAY_WINDOW_MS,
                maxEvents: POLL_MAX_EVENTS
              },
              { timeoutMs: POLL_TIMEOUT_MS, signal }
            )
          )
          if (decoded === undefined)
            throw new McpEventRequestError(
              "MCP events/poll returned an unreadable result",
              undefined
            )
          return decoded
        },
        catch: (cause) => cause
      }).pipe(Effect.result)
      if (Result.isFailure(polled)) return failedSession(healthy, polled.failure)
      const result = polled.success
      healthy = true
      if (result.truncated) yield* truncatedWarning(sub)
      if (result.events.length > 0 || result.cursor !== cursor) {
        yield* (yield* currentSink).deliver(sub, {
          occurrences: result.events,
          cursor: result.cursor
        })
      }
      cursor = result.cursor
      if (!result.hasMore) {
        yield* Effect.sleep(
          Math.min(Math.max(result.nextPollMs ?? DEFAULT_POLL_MS, MIN_POLL_MS), MAX_POLL_MS)
        )
      }
    }
    return { healthy, forbidden: false, why: "the app reconnected" } satisfies SessionEnd
  })

  const pushSession = Effect.fnUntraced(function* (sub: McpEventSubscription, app: LiveEvent) {
    const cursor = yield* (yield* currentSink).cursor(sub)
    const queue = yield* Queue.bounded<StreamItem>(STREAM_QUEUE)
    let overflowed = false
    const offer = (item: StreamItem) => {
      if (!Queue.offerUnsafe(queue, item)) overflowed = true
    }
    yield* Effect.acquireRelease(
      Effect.sync(() =>
        app.channel.openStream(
          { name: sub.event, arguments: sub.arguments, cursor, maxAgeMs: REPLAY_WINDOW_MS },
          {
            onSignal: (signal) => offer({ kind: "signal", signal }),
            onEnd: (end) => offer({ kind: "end", end })
          }
        )
      ),
      (stream) => Effect.sync(stream.cancel)
    )
    let active = false
    let saved = cursor
    const save = Effect.fnUntraced(function* (
      occurrences: ReadonlyArray<McpEventOccurrence>,
      next: string | undefined
    ) {
      if (occurrences.length === 0 && next === saved) return
      yield* (yield* currentSink).deliver(sub, { occurrences, cursor: next })
      saved = next
    })
    while (true) {
      if (overflowed) return { healthy: true, forbidden: false, why: "it fell behind" }
      const next = yield* Queue.take(queue).pipe(
        Effect.timeoutOption(active ? STREAM_SILENCE_MS : STREAM_ACTIVATION_MS)
      )
      if (Option.isNone(next)) {
        return {
          healthy: active,
          forbidden: false,
          why: active ? "it went silent" : "it never became active"
        } satisfies SessionEnd
      }
      const item = next.value
      if (item.kind === "end") {
        return item.end.kind === MCP_EVENT_STREAM_END.ended
          ? { healthy: active, forbidden: false, why: "the app ended it" }
          : refusedSession(active, item.end.error)
      }
      const { signal } = item
      switch (signal.kind) {
        case MCP_STREAM_SIGNAL.active:
          active = true
          if (signal.truncated) yield* truncatedWarning(sub)
          yield* save([], signal.cursor)
          break
        case MCP_STREAM_SIGNAL.event:
          active = true
          yield* save([signal.occurrence], signal.cursor)
          break
        case MCP_STREAM_SIGNAL.heartbeat:
          yield* save([], signal.cursor)
          break
        case MCP_STREAM_SIGNAL.error:
          yield* Effect.logWarning("MCP app reported an event delivery error").pipe(
            annotate(sub),
            Effect.annotateLogs({ code: signal.error.code, cause: signal.error.message })
          )
          break
        case MCP_STREAM_SIGNAL.terminated:
          return refusedSession(active, signal.error)
      }
    }
  }, Effect.scoped)

  const runSubscription = Effect.fnUntraced(function* (sub: McpEventSubscription) {
    let failures = 0
    while (true) {
      const app = yield* awaitApp(sub)
      const session = app.event.delivery.includes("push") ? pushSession : pollSession
      const end = yield* session(sub, app).pipe(
        Effect.catchCause((cause) =>
          Effect.succeed<SessionEnd>({
            healthy: false,
            forbidden: false,
            why: `its events could not be saved: ${operationalCauseText(cause)}`
          })
        )
      )
      failures = end.healthy ? 0 : failures + 1
      if (failures > 0) {
        yield* Effect.logWarning(`MCP event subscription stopped: ${end.why}`).pipe(annotate(sub))
      }
      yield* Effect.sleep(end.forbidden ? FORBIDDEN_RETRY_MS : backoffDelayMs(BACKOFF, failures))
    }
  })

  const follow = Effect.fn("McpEvents.follow")(function* (
    subscriptions: ReadonlyArray<McpEventSubscription>,
    nextSink: McpEventSink
  ) {
    sink = nextSink
    const wanted = new Map(subscriptions.map((sub) => [sub.key, sub]))
    for (const [key, fiber] of [...running]) {
      if (wanted.has(key)) continue
      running.delete(key)
      yield* Fiber.interrupt(fiber)
    }
    for (const [key, sub] of wanted) {
      if (running.has(key)) continue
      running.set(key, yield* Effect.forkIn(runSubscription(sub), scope))
    }
  })

  return McpEvents.of({ follow })
})

const truncatedWarning = (sub: McpEventSubscription) =>
  Effect.logWarning("MCP app skipped events it could no longer replay").pipe(
    Effect.annotateLogs({ server: sub.server, event: sub.event })
  )

const refusedSession = (
  healthy: boolean,
  error: { readonly code: number; readonly message: string }
): SessionEnd => ({
  healthy,
  forbidden: error.code === EVENT_ERROR_CODES.forbidden,
  why: `the app refused it (${error.code}: ${error.message})`
})

const failedSession = (healthy: boolean, cause: unknown): SessionEnd =>
  cause instanceof McpEventRequestError && cause.code !== undefined
    ? refusedSession(healthy, { code: cause.code, message: cause.message })
    : { healthy, forbidden: false, why: errorMessage(cause) }
