import { Schema } from "effect"
import fc from "fast-check"
import { expect, it } from "vitest"

import {
  type ChatEventFrame,
  type Framed,
  ProtocolError,
  isKnownServerEventType,
  decodeServerEvent,
  decodeServerEventStream,
  SSE_DECODE_DEFAULTS,
  sseFrameId,
  type SseDecodeOptions
} from "@arden-hq/protocol"
import { reasoningStreamEventSchemas, textStreamEventSchemas } from "@arden-hq/protocol/effect/chat"
import { isChatEventFrame } from "@arden-hq/protocol/effect/common"
import { collect } from "./kit.js"

const resumeHistory = {
  messages: [],
  active_work_tail: { kind: "idle" },
  runtime: {
    session_id: "session-1",
    latest_event_seq: 1,
    checkpoint_seq: 0,
    active_run: { kind: "idle" },
    blocking_work: false,
    pending_approvals: [],
    pending_connections: []
  },
  page: {
    has_more_before: false,
    has_more_after: false,
    bounds: { kind: "empty" }
  },
  context_budget: {
    kind: "resolved",
    model: "test",
    hard_limit: 100,
    compaction_trigger: 80,
    input_tokens: 0,
    message_count: 0
  },
  turn_shells: [],
  transcript: { rows: [], active_activity_id: null }
}

const decodeStreamText = (text: string, options?: SseDecodeOptions) =>
  collect(
    decodeServerEventStream(
      (async function* () {
        yield text
      })(),
      options
    )
  )

it("rejects headers that disagree with the data and accepts mixed live frames", async () => {
  await expect(
    decodeStreamText(
      'event: TEXT_MESSAGE_START\ndata: {"type":"TEXT_MESSAGE_CONTENT","message_id":"m","delta":"x"}\n\n'
    )
  ).rejects.toThrow(ProtocolError)
  await expect(
    decodeStreamText(
      'id: 8\nevent: TEXT_MESSAGE_CONTENT\ndata: {"type":"TEXT_MESSAGE_CONTENT","seq":7,"message_id":"m","delta":"x"}\n\n'
    )
  ).rejects.toThrow(ProtocolError)

  const mixed = await decodeStreamText(
    [
      'id: 7\nevent: stream_keepalive\ndata: {"type":"stream_keepalive","session_id":"automation:events","seq":7,"latest_seq":7}\n\n',
      'event: session_run_activity\ndata: {"type":"session_run_activity","session_id":"agent-1","activity":{"kind":"idle","run_id":"run-1","sequence":4}}\n\n'
    ].join("")
  )
  expect(mixed.map((frame) => frame.data.type)).toEqual([
    "stream_keepalive",
    "session_run_activity"
  ])
})

it("skips an event type this build does not know and keeps the stream open", async () => {
  expect(isKnownServerEventType("RUN_STARTED")).toBe(true)
  expect(isKnownServerEventType("run_teleported")).toBe(false)

  await expect(
    decodeStreamText('event: RUN_FINISHED\ndata: {"type":"RUN_FINISHED"}\n\n', {
      ...SSE_DECODE_DEFAULTS,
      onUnknownEvent: () => {
        throw new Error("must not be called")
      }
    })
  ).rejects.toThrow(ProtocolError)

  const snapshot = decodeServerEvent({
    type: "stream_snapshot",
    session_id: "session-1",
    seq: 2,
    snapshot: {
      version: 1,
      applied_seq: 2,
      history: { ...resumeHistory, runtime: { ...resumeHistory.runtime, latest_event_seq: 2 } },
      active_events: [
        {
          type: "TEXT_MESSAGE_CONTENT",
          session_id: "session-1",
          seq: 1,
          timestamp: 1,
          replay: true,
          message_id: "message-1",
          delta: "partial"
        },
        {
          type: "run_teleported",
          session_id: "session-1",
          seq: 2,
          timestamp: 2,
          replay: true,
          run_id: "run-1"
        }
      ]
    }
  })
  if (snapshot.type !== "stream_snapshot") throw new Error("expected a snapshot")
  expect(snapshot.snapshot.active_events.map((event) => event.type)).toEqual([
    "TEXT_MESSAGE_CONTENT"
  ])
})

it("streams any mix of known and unknown events, split anywhere: known ones arrive in order, unknown ones are reported and skipped", async () => {
  const EventSchema = Schema.Union([...textStreamEventSchemas, ...reasoningStreamEventSchemas])
  const FramedSchema = EventSchema.pipe(
    Schema.refine((event): event is Framed<typeof EventSchema.Type, ChatEventFrame> =>
      isChatEventFrame(event)
    )
  )
  const known = fc
    .tuple(Schema.toArbitrary(EventSchema)(fc), fc.nat({ max: 99 }), fc.boolean())
    .map(([event, seq, replay]): unknown =>
      JSON.parse(JSON.stringify({ ...event, session_id: "session-1", seq, timestamp: seq, replay }))
    )
    .filter(Schema.is(FramedSchema))
    .map((event) => ({ known: true as const, event }))
  const unknown = fc
    .record({
      type: fc.stringMatching(/^[a-z_]{1,12}$/).filter((type) => !isKnownServerEventType(type)),
      id: fc.option(fc.nat({ max: 99 }).map(String), { nil: undefined }),
      payload: fc.dictionary(fc.string(), fc.jsonValue({ maxDepth: 1 }), { maxKeys: 3 })
    })
    .map((frame) => ({ known: false as const, ...frame }))
  await fc.assert(
    fc.asyncProperty(
      fc.array(fc.oneof(known, unknown), { maxLength: 6 }),
      fc.array(fc.nat(), { maxLength: 5 }),
      async (items, cuts) => {
        const text = items
          .map((item) =>
            item.known
              ? `id: ${item.event.seq}\nevent: ${item.event.type}\ndata: ${JSON.stringify(item.event)}\n\n`
              : `${item.id === undefined ? "" : `id: ${item.id}\n`}event: ${item.type}\ndata: ${JSON.stringify({ ...item.payload, type: item.type })}\n\n`
          )
          .join("")
        const bytes = new TextEncoder().encode(text)
        const points = [...new Set(cuts.map((cut) => cut % (bytes.length + 1)))].sort(
          (a, b) => a - b
        )
        const chunks = [0, ...points].map((start, index) =>
          bytes.slice(start, [...points, bytes.length][index])
        )
        const dropped: Array<unknown> = []
        const decoded = await collect(
          decodeServerEventStream(
            (async function* () {
              yield* chunks
            })(),
            { ...SSE_DECODE_DEFAULTS, onUnknownEvent: (frame) => dropped.push(frame) }
          )
        )
        let lastId: string | undefined
        const expected: Array<unknown> = []
        const expectedDropped: Array<unknown> = []
        for (const item of items) {
          const id = item.known ? item.event.seq : item.id
          if (id !== undefined) lastId = String(id)
          const withId = { id: sseFrameId(lastId) }
          if (item.known) expected.push({ ...withId, event: item.event.type, data: item.event })
          else expectedDropped.push({ ...withId, event: item.type, type: item.type })
        }
        expect({ decoded, dropped }).toEqual({ decoded: expected, dropped: expectedDropped })
      }
    ),
    { numRuns: 50 }
  )
})
