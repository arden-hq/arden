import { JOURNAL_DELIVERY } from "@arden-hq/journal/effect"
import type {
  FramedChatProjectionEvent,
  SnapshotProjectionEvent,
  StreamLiveEvent,
  StreamOverflowEvent,
  StreamSnapshotEvent
} from "@arden-hq/protocol"
import { HISTORY_WINDOW, type HistoryResponse } from "@arden-hq/protocol/chat"
import { errorMessage } from "@arden-hq/std/errors"
import { randomUUID } from "node:crypto"
import {
  Cause,
  Context,
  DateTime,
  type Duration,
  Effect,
  Exit,
  Layer,
  Ref,
  Result,
  Schedule,
  Schema,
  Scope,
  Stream
} from "effect"
import { Event as SseEvent } from "effect/unstable/encoding/Sse"
import { ACTIVE_PROJECTION } from "../persistence/events/active-projection.js"
import type { SessionEventRecord } from "../persistence/events/model.js"
import {
  ChatEventStore,
  type ChatEventDelivery,
  type ChatEventStoreError
} from "../persistence/events/store.js"
import { Persistence } from "../persistence/service.js"
import {
  boundConversationWindow,
  ChatHistory,
  encodeSnapshotJson,
  snapshotJsonBytes,
  stripHistoryRows,
  type HistoryRead
} from "./history.js"
import type { ChatHistoryFailure } from "./history-errors.js"
import {
  chatOpenTimer,
  chatOpenTracingEnabled,
  logChatOpenTiming,
  type ChatOpenTimingPhase,
  type ChatOpenTimer
} from "./open-timing.js"

const KEEPALIVE_INTERVAL = "5 seconds"
const RESUME_SNAPSHOT_CAPACITY_BYTES = 8 * 1024 * 1024
const RESUME_SNAPSHOT_CAPACITY_EVENTS = 4_096
const RESUME_REPLAY_PAGE_SIZE = 1_000
const RESUME_HISTORY_CAPACITY_BYTES = RESUME_SNAPSHOT_CAPACITY_BYTES / 2
const RESUME_HISTORY = { limit: 100, window: { kind: HISTORY_WINDOW.latest } } as const

export class ChatStreamError extends Schema.TaggedError<ChatStreamError>()("ChatStreamError", {
  message: Schema.String,
  cause: Schema.optionalKey(Schema.Defect())
}) {}

interface ChatEventStreamOptions {
  readonly sessionId: string
  readonly afterSeq?: number | undefined
  readonly requestId?: string | undefined
  readonly collectTiming?: boolean | undefined
}

interface ChatEventStreamOpenResult {
  readonly stream: Stream.Stream<SseEvent, ChatStreamError>
  readonly timings?: Readonly<Partial<Record<ChatOpenTimingPhase, number>>> | undefined
}

export interface ChatEventStreamShape {
  readonly open: (
    input: ChatEventStreamOptions
  ) => Effect.Effect<ChatEventStreamOpenResult, ChatStreamError, Scope.Scope>
}

export class ChatEventStream extends Context.Service<ChatEventStream, ChatEventStreamShape>()(
  "@arden-hq/server/chat/ChatEventStream"
) {
  static readonly layer = Layer.effect(
    ChatEventStream,
    Effect.gen(function* () {
      const events = yield* ChatEventStore
      const history = yield* ChatHistory
      const persistence = yield* Persistence

      const open = Effect.fn("ChatEventStream.open")(function* (
        input: ChatEventStreamOptions
      ): Effect.fn.Return<ChatEventStreamOpenResult, ChatStreamError, Scope.Scope> {
        const requestId = input.collectTiming === true ? input.requestId : undefined
        const timer = chatOpenTimer(requestId)
        const resumeId = timer === undefined ? undefined : (requestId ?? randomUUID())
        const stream = yield* openResumeStream({
          events,
          history,
          persistence,
          input,
          timer,
          resumeId
        }).pipe(
          Effect.onExit((exit) => {
            if (timer === undefined || !chatOpenTracingEnabled()) return Effect.void
            let result: "success" | "interrupted" | "failure"
            if (Exit.isSuccess(exit)) result = "success"
            else if (Cause.hasInterruptsOnly(exit.cause)) result = "interrupted"
            else result = "failure"
            return logChatOpenTiming("chat.resume_outcome", {
              resumeId,
              result,
              totalMs: timer.total()
            })
          })
        )
        return {
          stream,
          ...(requestId === undefined || timer === undefined ? {} : { timings: timer.timings() })
        }
      })

      return ChatEventStream.of({ open })
    })
  )
}

interface OpenResumeStreamInput {
  readonly events: ChatEventStore["Service"]
  readonly history: ChatHistory["Service"]
  readonly persistence: Persistence["Service"]
  readonly input: ChatEventStreamOptions
  readonly timer: ChatOpenTimer | undefined
  readonly resumeId: string | undefined
}

type ResumeProjection =
  | {
      readonly kind: "complete"
      readonly appliedSequence: number
      readonly snapshotData: string
    }
  | {
      readonly kind: "overflow"
      readonly safeCursor: number
    }

type DurableResumeRange =
  | {
      readonly kind: "complete"
      readonly records: ReadonlyArray<SessionEventRecord>
      readonly bytes: number
    }
  | { readonly kind: "overflow" }

interface ResumeSnapshotBudget {
  readonly bytes: number
  readonly eventCount: number
  readonly occupiedSequences: ReadonlySet<number>
}

type ResumeRead =
  | {
      readonly kind: "overflow"
      readonly result: "active_overflow" | "initial_budget_overflow" | "durable_overflow"
      readonly checkpointSequence: number
      readonly activeEventCount: number
      readonly initialSnapshotBytes: number | undefined
    }
  | {
      readonly kind: "complete"
      readonly loaded: HistoryRead
      readonly appliedSequence: number
      readonly checkpointSequence: number
      readonly active: ReadonlyArray<SessionEventRecord>
      readonly durable: ReadonlyArray<SessionEventRecord>
    }

type ResumeCoverage = "checked" | "trusted"

class ResumeSnapshotStale extends Schema.TaggedError<ResumeSnapshotStale>()("ResumeSnapshotStale", {
  appliedSequence: Schema.Int,
  checkpointSequence: Schema.Int,
  publishedThrough: Schema.Int,
  trimFloor: Schema.Int
}) {}

const projectionCoversSnapshot = (
  projection: { readonly publishedThrough: number; readonly trimFloor: number },
  snapshot: { readonly appliedSequence: number; readonly checkpointSequence: number }
): boolean =>
  projection.publishedThrough >= snapshot.appliedSequence &&
  projection.trimFloor <= snapshot.checkpointSequence

const resumeSnapshotRetry = {
  times: 3,
  schedule: Schedule.exponential("5 millis"),
  while: (error: unknown) => error instanceof ResumeSnapshotStale
}

const openResumeStream = Effect.fn("ChatEventStream.openResume")(function* (
  options: OpenResumeStreamInput
): Effect.fn.Return<Stream.Stream<SseEvent, ChatStreamError>, ChatStreamError, Scope.Scope> {
  const opened = yield* options.events
    .openFollow({ sessionId: options.input.sessionId, startAt: "latest" })
    .pipe(Effect.mapError(toStreamError))
  const followerMs = options.timer?.mark("resume_follower")

  const incremental =
    options.input.afterSeq !== undefined &&
    Number.isSafeInteger(options.input.afterSeq) &&
    options.input.afterSeq > 0 &&
    options.input.afterSeq <= opened.initialSequence
      ? yield* tryIncrementalResume({
          events: options.events,
          sessionId: options.input.sessionId,
          afterSequence: options.input.afterSeq,
          headSequence: opened.initialSequence
        }).pipe(Effect.mapError(toStreamError))
      : undefined

  if (incremental !== undefined) {
    const tail = opened.stream.pipe(
      Stream.filterMap((delivery) =>
        resumeDeliveryToSse(delivery, options.input.sessionId, incremental.appliedSequence)
      ),
      Stream.mapError(toStreamError)
    )
    const prefix = Stream.fromIterable([
      ...incremental.records.map((record) => eventRecordToSse(record, true)),
      liveEvent(options.input.sessionId, incremental.appliedSequence)
    ])
    return withKeepalives(
      prefix.pipe(Stream.concat(tail)),
      options.input.sessionId,
      incremental.appliedSequence
    )
  }

  const capture = captureResumeProjection({
    events: options.events,
    history: options.history,
    persistence: options.persistence,
    sessionId: options.input.sessionId,
    timer: options.timer
  })
  const projection = yield* (
    options.resumeId === undefined
      ? capture
      : capture.pipe(Effect.annotateLogs("resume_id", options.resumeId))
  ).pipe(Effect.mapError(toStreamError))
  const captureTotalMs = options.timer?.mark("resume_total")

  if (options.timer !== undefined && chatOpenTracingEnabled()) {
    yield* logChatOpenTiming("chat.resume_timing", {
      resumeId: options.resumeId,
      followerMs,
      captureTotalMs,
      totalMs: options.timer.total(),
      result: projection.kind
    })
  }

  if (projection.kind === "overflow") {
    return Stream.make(
      overflowEvent(options.input.sessionId, projection.safeCursor, "active_projection")
    )
  }

  const snapshot = snapshotEvent(projection.appliedSequence, projection.snapshotData)
  const live = liveEvent(options.input.sessionId, projection.appliedSequence)
  const tail = opened.stream.pipe(
    Stream.filterMap((delivery) =>
      resumeDeliveryToSse(delivery, options.input.sessionId, projection.appliedSequence)
    ),
    Stream.mapError(toStreamError)
  )
  return withKeepalives(
    Stream.make(snapshot, live).pipe(Stream.concat(tail)),
    options.input.sessionId,
    projection.appliedSequence
  )
})

const tryIncrementalResume = Effect.fn("ChatEventStream.tryIncrementalResume")(function* (input: {
  readonly events: ChatEventStore["Service"]
  readonly sessionId: string
  readonly afterSequence: number
  readonly headSequence: number
}): Effect.fn.Return<
  | { readonly appliedSequence: number; readonly records: ReadonlyArray<SessionEventRecord> }
  | undefined,
  ChatEventStoreError | ChatStreamError
> {
  const active = yield* input.events.activeProjection({
    sessionId: input.sessionId,
    afterSequence: input.afterSequence,
    throughSequence: input.headSequence
  })
  if (
    active.kind === ACTIVE_PROJECTION.overflow ||
    active.publishedThrough < input.headSequence ||
    active.trimFloor > input.afterSequence
  ) {
    return undefined
  }
  const watermarks = yield* input.events.watermarks(input.sessionId)
  if (
    input.afterSequence < watermarks.checkpointSequence ||
    watermarks.headSequence < input.headSequence
  ) {
    return undefined
  }
  if (input.afterSequence === input.headSequence) {
    if (input.afterSequence > watermarks.checkpointSequence) {
      const retained = yield* input.events.activeProjection({
        sessionId: input.sessionId,
        afterSequence: watermarks.checkpointSequence,
        throughSequence: input.headSequence
      })
      if (retained.kind === ACTIVE_PROJECTION.overflow || retained.records.length === 0) {
        return undefined
      }
    }
    return { appliedSequence: input.headSequence, records: [] }
  }
  const projectedActive = active.records.map(eventRecordToProjectionEvent)
  const initialBytes = snapshotJsonBytes(projectedActive)
  if (
    projectedActive.length > RESUME_SNAPSHOT_CAPACITY_EVENTS ||
    initialBytes > RESUME_SNAPSHOT_CAPACITY_BYTES
  ) {
    return undefined
  }
  const durable = yield* readDurableRange({
    events: input.events,
    sessionId: input.sessionId,
    afterSequence: input.afterSequence,
    throughSequence: input.headSequence,
    budget: {
      bytes: initialBytes,
      eventCount: projectedActive.length,
      occupiedSequences: new Set(active.records.map((record) => record.sequence))
    }
  })
  if (durable.kind !== "complete") return undefined
  const bySequence = new Map<number, SessionEventRecord>()
  for (const record of durable.records) bySequence.set(record.sequence, record)
  for (const record of active.records) bySequence.set(record.sequence, record)
  const records = [...bySequence.values()].sort((left, right) => left.sequence - right.sequence)
  if (records.some((record) => record.event.type === "transcript_changed")) return undefined
  return { appliedSequence: input.headSequence, records }
})

const captureResumeProjection = Effect.fn("ChatEventStream.captureResumeProjection")(function* (
  input: Pick<OpenResumeStreamInput, "events" | "history" | "persistence" | "timer"> & {
    readonly sessionId: string
  }
): Effect.fn.Return<ResumeProjection, unknown> {
  const { timer } = input
  const read = (coverage: ResumeCoverage) => readResume({ ...input, coverage })
  const captured = yield* input.persistence.snapshot(read("checked")).pipe(
    Effect.retry(resumeSnapshotRetry),
    Effect.catchTag("ResumeSnapshotStale", (stale) =>
      Effect.logInfo("Chat open read the write queue: the projection lagged the snapshot", {
        appliedSequence: stale.appliedSequence,
        checkpointSequence: stale.checkpointSequence,
        publishedThrough: stale.publishedThrough,
        trimFloor: stale.trimFloor
      }).pipe(Effect.andThen(input.persistence.consistentRead(read("trusted"))))
    )
  )
  const report = (result: string, fields: Readonly<Record<string, number | undefined>>) =>
    timer === undefined || !chatOpenTracingEnabled()
      ? Effect.void
      : logChatOpenTiming("chat.resume_capture_timing", {
          ...fields,
          totalMs: timer.total(),
          result
        })
  if (captured.kind === "overflow") {
    yield* report(captured.result, {
      activeEventCount: captured.activeEventCount,
      initialSnapshotBytes: captured.initialSnapshotBytes
    })
    return { kind: "overflow", safeCursor: captured.checkpointSequence }
  }

  const bySequence = new Map<number, SessionEventRecord>()
  for (const record of captured.durable) bySequence.set(record.sequence, record)
  for (const record of captured.active) bySequence.set(record.sequence, record)
  const activeEvents = [...bySequence.values()]
    .sort((left, right) => left.sequence - right.sequence)
    .map(eventRecordToProjectionEvent)
  const { context_budget: contextBudget } = yield* input.history.withBudget({
    history: stripHistoryRows(captured.loaded.history),
    budget: captured.loaded.budget
  })
  const nonHistoryBytes = snapshotEnvelopeWithBudgetBytes(
    input.sessionId,
    captured.appliedSequence,
    contextBudget,
    activeEvents
  )
  const historyCapacity = Math.min(
    RESUME_HISTORY_CAPACITY_BYTES,
    Math.max(0, RESUME_SNAPSHOT_CAPACITY_BYTES - nonHistoryBytes)
  )
  const bounded = boundConversationWindow(captured.loaded.history, historyCapacity)
  const history: HistoryResponse = { ...bounded, context_budget: contextBudget }
  const encoded = encodeSnapshotJson(
    snapshotProtocolEvent(input.sessionId, captured.appliedSequence, history, activeEvents)
  )
  if (
    activeEvents.length > RESUME_SNAPSHOT_CAPACITY_EVENTS ||
    encoded.bytes > RESUME_SNAPSHOT_CAPACITY_BYTES
  ) {
    yield* report("final_budget_overflow", { activeEventCount: activeEvents.length })
    return { kind: "overflow", safeCursor: captured.checkpointSequence }
  }
  yield* report("complete", {
    finalProjectionMs: timer?.mark("resume_final_projection"),
    activeEventCount: activeEvents.length,
    finalSnapshotBytes: encoded.bytes
  })
  return {
    kind: "complete",
    appliedSequence: captured.appliedSequence,
    snapshotData: encoded.data
  }
})

const readResume = Effect.fn("ChatEventStream.readResume")(function* (input: {
  readonly events: ChatEventStore["Service"]
  readonly history: ChatHistory["Service"]
  readonly sessionId: string
  readonly coverage: ResumeCoverage
  readonly timer: ChatOpenTimer | undefined
}): Effect.fn.Return<
  ResumeRead,
  ChatHistoryFailure | ChatEventStoreError | ChatStreamError | ResumeSnapshotStale
> {
  const { events, sessionId, timer } = input
  timer?.mark("resume_capture_queue")
  const loaded = yield* input.history.read({ sessionId, ...RESUME_HISTORY })
  timer?.mark("resume_history")
  const checkpointSequence = loaded.history.runtime.checkpoint_seq
  const appliedSequence = loaded.history.runtime.latest_event_seq
  const active = yield* events.activeProjection({
    sessionId,
    afterSequence: checkpointSequence,
    throughSequence: appliedSequence
  })
  timer?.mark("resume_active_projection")
  if (
    input.coverage === "checked" &&
    !projectionCoversSnapshot(active, { appliedSequence, checkpointSequence })
  ) {
    return yield* new ResumeSnapshotStale({
      appliedSequence,
      checkpointSequence,
      publishedThrough: active.publishedThrough,
      trimFloor: active.trimFloor
    })
  }
  if (active.kind === ACTIVE_PROJECTION.overflow) {
    return {
      kind: "overflow",
      result: "active_overflow",
      checkpointSequence,
      activeEventCount: 0,
      initialSnapshotBytes: undefined
    }
  }

  const projectedActive = active.records.map(eventRecordToProjectionEvent)
  const activeAndEnvelopeBytes = snapshotEnvelopeBytes(sessionId, appliedSequence, projectedActive)
  timer?.mark("resume_initial_projection")
  if (
    projectedActive.length > RESUME_SNAPSHOT_CAPACITY_EVENTS ||
    activeAndEnvelopeBytes > RESUME_SNAPSHOT_CAPACITY_BYTES
  ) {
    return {
      kind: "overflow",
      result: "initial_budget_overflow",
      checkpointSequence,
      activeEventCount: active.records.length,
      initialSnapshotBytes: activeAndEnvelopeBytes
    }
  }

  const durable = yield* readDurableRange({
    events,
    sessionId,
    afterSequence: checkpointSequence,
    throughSequence: appliedSequence,
    budget: {
      bytes: activeAndEnvelopeBytes,
      eventCount: projectedActive.length,
      occupiedSequences: new Set(active.records.map((record) => record.sequence))
    }
  })
  timer?.mark("resume_durable_range")
  if (durable.kind === "overflow") {
    return {
      kind: "overflow",
      result: "durable_overflow",
      checkpointSequence,
      activeEventCount: active.records.length,
      initialSnapshotBytes: activeAndEnvelopeBytes
    }
  }
  return {
    kind: "complete",
    loaded,
    appliedSequence,
    checkpointSequence,
    active: active.records,
    durable: durable.records
  }
})

const readDurableRange = Effect.fn("ChatEventStream.readDurableRange")(function* (input: {
  readonly events: ChatEventStore["Service"]
  readonly sessionId: string
  readonly afterSequence: number
  readonly throughSequence: number
  readonly budget: ResumeSnapshotBudget
}): Effect.fn.Return<DurableResumeRange, ChatEventStoreError | ChatStreamError> {
  const records: Array<SessionEventRecord> = []
  let cursor = input.afterSequence
  let bytes = input.budget.bytes
  let eventCount = input.budget.eventCount
  while (cursor < input.throughSequence) {
    const page = yield* input.events
      .readPage({
        sessionId: input.sessionId,
        afterSequence: cursor,
        throughSequence: input.throughSequence,
        limit: RESUME_REPLAY_PAGE_SIZE,
        capacityBytes: RESUME_SNAPSHOT_CAPACITY_BYTES - bytes,
        excludeSequences: input.budget.occupiedSequences
      })
      .pipe(Effect.catchTag("ChatEventPageOverflow", () => Effect.succeed(undefined)))
    if (page === undefined) return { kind: "overflow" }
    for (const record of page.records) {
      if (input.budget.occupiedSequences.has(record.sequence)) continue
      const projected = eventRecordToProjectionEvent(record)
      const nextBytes = bytes + snapshotJsonBytes(projected) + (eventCount === 0 ? 0 : 1)
      if (
        eventCount + 1 > RESUME_SNAPSHOT_CAPACITY_EVENTS ||
        nextBytes > RESUME_SNAPSHOT_CAPACITY_BYTES
      ) {
        return { kind: "overflow" }
      }
      records.push(record)
      bytes = nextBytes
      eventCount += 1
    }
    const next = page.records.at(-1)?.sequence
    if (!page.hasMore) break
    if (next === undefined || next <= cursor) {
      return yield* new ChatStreamError({ message: "Chat event replay did not advance" })
    }
    cursor = next
  }
  return { kind: "complete", records, bytes }
})

const snapshotEnvelopeBytes = (
  sessionId: string,
  appliedSequence: number,
  activeEvents: ReadonlyArray<SnapshotProjectionEvent>
): number =>
  snapshotJsonBytes({
    type: "stream_snapshot",
    session_id: sessionId,
    seq: appliedSequence,
    snapshot: {
      version: 1,
      applied_seq: appliedSequence,
      history: {},
      active_events: activeEvents
    }
  }) - 2

const snapshotEnvelopeWithBudgetBytes = (
  sessionId: string,
  appliedSequence: number,
  contextBudget: HistoryResponse["context_budget"],
  activeEvents: ReadonlyArray<SnapshotProjectionEvent>
): number =>
  snapshotJsonBytes({
    type: "stream_snapshot",
    session_id: sessionId,
    seq: appliedSequence,
    snapshot: {
      version: 1,
      applied_seq: appliedSequence,
      history: { context_budget: contextBudget },
      active_events: activeEvents
    }
  }) - 1

const chatEventFrame = (record: SessionEventRecord) => ({
  session_id: record.sessionId,
  seq: record.sequence,
  timestamp: DateTime.toEpochMillis(record.createdAt)
})

const eventRecordToProjectionEvent = (record: SessionEventRecord): SnapshotProjectionEvent => ({
  ...record.event,
  ...chatEventFrame(record),
  replay: true
})

const eventRecordToSse = (record: SessionEventRecord, replay = false): SseEvent => {
  const payload: FramedChatProjectionEvent = { ...record.event, ...chatEventFrame(record), replay }
  return {
    _tag: "Event",
    id: String(record.sequence),
    event: record.event.type,
    data: JSON.stringify(payload)
  }
}

const protocolEventToSse = (
  event: StreamSnapshotEvent | StreamLiveEvent | StreamOverflowEvent
): SseEvent => ({
  _tag: "Event",
  id: String(event.seq),
  event: event.type,
  data: JSON.stringify(event)
})

const snapshotEvent = (appliedSequence: number, data: string): SseEvent => ({
  _tag: "Event",
  id: String(appliedSequence),
  event: "stream_snapshot",
  data
})

const snapshotProtocolEvent = (
  sessionId: string,
  appliedSequence: number,
  history: HistoryResponse,
  activeEvents: ReadonlyArray<SnapshotProjectionEvent>
): StreamSnapshotEvent => ({
  type: "stream_snapshot",
  session_id: sessionId,
  seq: appliedSequence,
  snapshot: {
    version: 1,
    applied_seq: appliedSequence,
    history,
    active_events: activeEvents
  }
})

const liveEvent = (sessionId: string, caughtUpThrough: number): SseEvent =>
  protocolEventToSse({
    type: "stream_live",
    session_id: sessionId,
    seq: caughtUpThrough,
    caught_up_through: caughtUpThrough
  })

const overflowEvent = (
  sessionId: string,
  cursor: number,
  reason: StreamOverflowEvent["reason"]
): SseEvent =>
  protocolEventToSse({
    type: "stream_overflow",
    session_id: sessionId,
    seq: cursor,
    cursor,
    reason
  })

const keepaliveEvent = (sessionId: string, sequence: number): SseEvent => ({
  _tag: "Event",
  id: String(sequence),
  event: "stream_keepalive",
  data: JSON.stringify({
    type: "stream_keepalive",
    session_id: sessionId,
    seq: sequence,
    latest_seq: sequence
  })
})

const resumeDeliveryToSse = (
  delivery: ChatEventDelivery,
  sessionId: string,
  appliedSequence: number
): Result.Result<SseEvent, void> => {
  if (delivery.kind === JOURNAL_DELIVERY.record) {
    return delivery.record.sequence <= appliedSequence
      ? Result.fail(undefined)
      : Result.succeed(eventRecordToSse(delivery.record, delivery.replayed))
  }
  return Result.succeed(overflowEvent(sessionId, delivery.cursor, "follower_buffer"))
}

const parseSequence = (id: string | undefined): number | undefined => {
  if (id === undefined || id.trim().length === 0) return undefined
  const sequence = Number(id)
  return Number.isSafeInteger(sequence) && sequence >= 0 ? sequence : undefined
}

type KeepaliveDelivery =
  | { readonly _tag: "Event"; readonly event: SseEvent }
  | { readonly _tag: "Keepalive" }

export const withKeepalives = <E>(
  source: Stream.Stream<SseEvent, E>,
  sessionId: string,
  initialSequence: number,
  interval: Duration.Input = KEEPALIVE_INTERVAL
): Stream.Stream<SseEvent, E> =>
  Stream.unwrap(
    Ref.make(initialSequence).pipe(
      Effect.map((lastSequence) =>
        Stream.merge(
          source.pipe(Stream.map((event): KeepaliveDelivery => ({ _tag: "Event", event }))),
          Stream.fromSchedule(Schedule.spaced(interval)).pipe(
            Stream.map((): KeepaliveDelivery => ({ _tag: "Keepalive" }))
          ),
          { haltStrategy: "left" }
        ).pipe(
          Stream.mapEffect((delivery) => {
            if (delivery._tag === "Keepalive") {
              return Ref.get(lastSequence).pipe(
                Effect.map((sequence) => keepaliveEvent(sessionId, sequence))
              )
            }

            const sequence = parseSequence(delivery.event.id)
            return (
              sequence === undefined
                ? Effect.void
                : Ref.update(lastSequence, (current) => Math.max(current, sequence))
            ).pipe(Effect.as(delivery.event))
          })
        )
      )
    )
  )

const toStreamError = (cause: unknown): ChatStreamError =>
  new ChatStreamError({
    message: errorMessage(cause, "Chat event stream failed"),
    cause
  })
