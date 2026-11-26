import type { OperationalEvent } from "@arden-hq/protocol/daemon"
import { Effect } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { describe, expect, it } from "vitest"
import { ChatMessage } from "../src/chat/message.js"
import { CHAT_CONFLICT_KIND, ChatMessageConflictError } from "../src/chat/message-errors.js"
import type { ChatRunner } from "../src/chat/runner-contract.js"
import { ChatWriteStore, REQUEST_HASH_VERSION } from "../src/persistence/chat/store.js"
import { CommunicationStore } from "../src/persistence/continuity/store.js"
import { ScriptResults } from "../src/persistence/scripts/results.js"
import { SessionStore } from "../src/persistence/sessions/store.js"
import { WorkStore } from "../src/persistence/work/store.js"
import { drainOutbox } from "../src/runtime/outbox.js"
import { workArrivals } from "../src/work/arrivals-runtime.js"
import { drainScriptResults } from "../src/workflows/delivery.js"
import {
  admissionCounts,
  arrivalsLayer,
  deliveryIdOf,
  holdChat,
  insertOriginChat,
  insertPendingArrival,
  openTurn,
  readDelivery,
  stopsAfterOneAdmission,
  withArrivalsDatabase
} from "./fixtures/work-arrivals.js"

const receipts = (sql: SqlClient.SqlClient, sessionId: string) =>
  sql<{
    readonly client_id: string
    readonly run_id: string | null
    readonly status: string
  }>`SELECT client_id, run_id, status FROM chat_idempotency_keys
    WHERE session_id = ${sessionId} AND client_id IN (SELECT message_id FROM automation_deliveries) ORDER BY created_at, client_id`

const settled = (sessionId: string, destination: string) => ({
  status: "delivered",
  delivered_at: expect.any(String),
  destinations: JSON.stringify([`chat:${destination}`]),
  attempt_count: 0,
  next_attempt_at: null,
  last_error: null,
  session_id: sessionId
})

describe("the work arrivals adapter", () => {
  it("settles the admitted arrivals of a batch and retries only the refused one", async () => {
    const events: Array<OperationalEvent> = []
    await withArrivalsDatabase((filename) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient
          const sessions = yield* SessionStore
          const work = yield* WorkStore
          const chat = yield* ChatMessage
          yield* insertOriginChat(sql)
          const busy = yield* sessions.create({ name: "Busy chat" })
          const held = yield* sessions.create({ name: "Held chat" })
          yield* holdChat(sql, yield* ChatWriteStore, held.sessionId)
          const starts = yield* insertPendingArrival(sql, {
            name: "starts",
            sessionId: busy.sessionId,
            parentId: "origin",
            createdAt: "2026-11-01T00:00:01.000Z"
          })
          const queues = yield* insertPendingArrival(sql, {
            name: "queues",
            sessionId: busy.sessionId,
            parentId: "origin",
            createdAt: "2026-11-01T00:00:02.000Z"
          })
          const refused = yield* insertPendingArrival(sql, {
            name: "refused",
            sessionId: busy.sessionId,
            parentId: "origin",
            kind: "answer",
            createdAt: "2026-11-01T00:00:03.000Z"
          })
          const stored = yield* insertPendingArrival(sql, {
            name: "stored",
            sessionId: held.sessionId,
            parentId: "origin",
            createdAt: "2026-11-01T00:00:04.000Z"
          })

          expect(yield* drainOutbox(workArrivals(work, chat))).toBe(1)

          const admitted = yield* receipts(sql, busy.sessionId)
          expect(admitted.map((row) => row.client_id)).toEqual([
            `arrival:${starts}`,
            `arrival:${queues}`
          ])
          expect(yield* readDelivery(sql, starts)).toMatchObject([{ status: "delivered" }])
          expect(yield* readDelivery(sql, queues)).toMatchObject([{ status: "delivered" }])
          expect(yield* readDelivery(sql, refused)).toMatchObject([
            { status: "pending", destinations: "[]", attempt_count: 1 }
          ])
          expect(yield* readDelivery(sql, stored)).toMatchObject([{ status: "delivered" }])
          expect(
            events.flatMap((event) =>
              event.code === "delivery.retry_scheduled" ? [event.deliveryId] : []
            )
          ).toEqual([refused])
        }).pipe(
          Effect.provide(arrivalsLayer({ filename, runner: openTurn, events })),
          Effect.scoped
        )
      )
    )
  })

  it("keeps an arrival settled when the server stops before the launch, and the next boot runs it once", async () => {
    await withArrivalsDatabase(async (filename) => {
      const deliveryId = deliveryIdOf("before-launch")
      const launched: Array<string> = []
      const resumed = Promise.withResolvers<string>()
      const runner: ChatRunner = async function* ({ runId, signal }) {
        launched.push(runId)
        resumed.resolve(runId)
        await new Promise<void>((resolve) => {
          signal.addEventListener("abort", () => resolve(), { once: true })
        })
        throw new Error("The test closed this turn")
      }

      const stopped = await Effect.runPromise(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient
          const sessions = yield* SessionStore
          const work = yield* WorkStore
          const chat = yield* ChatMessage
          const arrivals = workArrivals(work, chat)
          yield* insertOriginChat(sql)
          const { sessionId } = yield* sessions.create({ name: "Destination" })
          yield* insertPendingArrival(sql, {
            name: "before-launch",
            sessionId,
            parentId: "origin"
          })

          expect(yield* drainOutbox(arrivals)).toBe(1)
          const [receipt] = yield* receipts(sql, sessionId)
          const runId = receipt?.run_id
          if (runId === null || runId === undefined) throw new Error("The arrival started no run")
          const row = yield* readDelivery(sql, deliveryId)
          expect(row).toEqual([settled(sessionId, runId)])
          expect(launched).toEqual([])

          yield* work.deferDelivery(deliveryId, "The run was not launched")
          expect(yield* drainOutbox(arrivals)).toBe(0)
          expect(yield* readDelivery(sql, deliveryId)).toEqual(row)
          return { sessionId, runId, row }
        }).pipe(
          Effect.provide(arrivalsLayer({ filename, runner, lifecycle: stopsAfterOneAdmission })),
          Effect.scoped
        )
      )
      expect(launched).toEqual([])

      await Effect.runPromise(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient
          const work = yield* WorkStore
          const chat = yield* ChatMessage

          expect(yield* Effect.promise(() => resumed.promise)).toBe(stopped.runId)
          expect(yield* drainOutbox(workArrivals(work, chat))).toBe(0)
          expect(yield* readDelivery(sql, deliveryId)).toEqual(stopped.row)
          expect(yield* admissionCounts(sql, stopped.sessionId, deliveryId)).toEqual({
            receipts: 1,
            messages: 1,
            runs: 1
          })
          expect(launched).toEqual([stopped.runId])
        }).pipe(Effect.provide(arrivalsLayer({ filename, runner })), Effect.scoped)
      )
    })
  })

  it("dead-letters permanent delivery conflicts immediately without scheduling a retry", async () => {
    const events: Array<OperationalEvent> = []
    await withArrivalsDatabase((filename) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient
          const sessions = yield* SessionStore
          const work = yield* WorkStore
          const chat = yield* ChatMessage
          yield* insertOriginChat(sql)
          const { sessionId } = yield* sessions.create({ name: "Conflict chat" })
          const deliveryId = yield* insertPendingArrival(sql, {
            name: "permanent-conflict",
            sessionId,
            parentId: "origin"
          })
          yield* sql`INSERT INTO chat_idempotency_keys (
            session_id, client_id, request_hash, request_hash_version, run_id, status, created_at, updated_at
          ) VALUES (
            ${sessionId}, ${`arrival:${deliveryId}`}, 'different-hash', ${REQUEST_HASH_VERSION},
            NULL, 'accepted', '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z'
          )`

          expect(yield* drainOutbox(workArrivals(work, chat))).toBe(0)
          expect(yield* readDelivery(sql, deliveryId)).toMatchObject([
            {
              status: "discarded",
              attempt_count: 1,
              next_attempt_at: null,
              last_error: expect.stringContaining("different request")
            }
          ])
          expect(events.filter((event) => event.code === "delivery.retry_scheduled")).toEqual([])
          expect(yield* work.pendingDeliveries()).toEqual([])
        }).pipe(
          Effect.provide(arrivalsLayer({ filename, runner: openTurn, events })),
          Effect.scoped
        )
      )
    )
  })

  it("retries transient arrival failures up to the cap and dead-letters on the final attempt", async () => {
    const events: Array<OperationalEvent> = []
    await withArrivalsDatabase((filename) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient
          const sessions = yield* SessionStore
          const work = yield* WorkStore
          yield* insertOriginChat(sql)
          const { sessionId } = yield* sessions.create({ name: "Retry cap chat" })
          const deliveryId = yield* insertPendingArrival(sql, {
            name: "transient-cap",
            sessionId,
            parentId: "origin"
          })

          for (let attempt = 1; attempt < 20; attempt += 1) {
            yield* work.deferDelivery(deliveryId, "Transient delivery failure")
          }
          expect(yield* readDelivery(sql, deliveryId)).toMatchObject([
            {
              status: "pending",
              attempt_count: 19,
              next_attempt_at: expect.any(String),
              last_error: "Transient delivery failure"
            }
          ])
          expect(events.filter((event) => event.code === "delivery.retry_scheduled")).toHaveLength(
            19
          )

          yield* work.deferDelivery(deliveryId, "Transient delivery failure")
          expect(yield* readDelivery(sql, deliveryId)).toMatchObject([
            {
              status: "discarded",
              attempt_count: 20,
              next_attempt_at: null,
              last_error: "Transient delivery failure"
            }
          ])
          expect(events.filter((event) => event.code === "delivery.retry_scheduled")).toHaveLength(
            19
          )

          yield* work.deferDelivery(deliveryId, "After dead letter")
          expect(yield* readDelivery(sql, deliveryId)).toMatchObject([
            {
              status: "discarded",
              attempt_count: 20,
              next_attempt_at: null,
              last_error: "Transient delivery failure"
            }
          ])
          expect(yield* work.pendingDeliveries()).toEqual([])
        }).pipe(
          Effect.provide(arrivalsLayer({ filename, runner: openTurn, events })),
          Effect.scoped
        )
      )
    )
  })

  it("delivers worker progress updates cleanly without triggering a content mismatch conflict", async () => {
    await withArrivalsDatabase((filename) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient
          const sessions = yield* SessionStore
          const work = yield* WorkStore
          const chat = yield* ChatMessage
          yield* insertOriginChat(sql)
          const { sessionId } = yield* sessions.create({ name: "Progress chat" })
          const deliveryId = yield* insertPendingArrival(sql, {
            name: "worker-progress",
            sessionId,
            parentId: "origin",
            progress: true
          })

          expect(yield* drainOutbox(workArrivals(work, chat))).toBe(1)
          expect(yield* readDelivery(sql, deliveryId)).toMatchObject([
            {
              status: "delivered",
              attempt_count: 0,
              next_attempt_at: null,
              last_error: null
            }
          ])
        }).pipe(Effect.provide(arrivalsLayer({ filename, runner: openTurn })), Effect.scoped)
      )
    )
  })

  it("caps retries and dead-letters stuck communication deliveries at the retry limit", async () => {
    await withArrivalsDatabase((filename) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient
          const communication = yield* CommunicationStore
          const deliveryId = deliveryIdOf("comm-cap")
          yield* sql`INSERT INTO automation_deliveries (
            delivery_id, subject, body, payload, status, created_at, destinations
          ) VALUES (
            ${deliveryId}, 'Communication', 'Body',
            ${JSON.stringify({ kind: "communication", visible: true, destinationSessionId: "missing" })},
            'pending', '2026-11-01T00:00:00.000Z', '[]'
          )`

          for (let attempt = 0; attempt < 19; attempt += 1) {
            yield* communication.deferDelivery({ deliveryId, attempt }, "Destination unavailable")
          }
          expect(yield* readDelivery(sql, deliveryId)).toMatchObject([
            {
              status: "pending",
              attempt_count: 19,
              next_attempt_at: expect.any(String),
              last_error: "Destination unavailable"
            }
          ])

          yield* communication.deferDelivery({ deliveryId, attempt: 19 }, "Destination unavailable")
          expect(yield* readDelivery(sql, deliveryId)).toMatchObject([
            {
              status: "discarded",
              attempt_count: 20,
              next_attempt_at: null,
              last_error: "Destination unavailable"
            }
          ])
          expect(yield* communication.pendingDeliveries()).toEqual([])
        }).pipe(Effect.provide(arrivalsLayer({ filename, runner: openTurn })), Effect.scoped)
      )
    )
  })

  it("dead-letters an arrival immediately when admission sees destination or content changed", async () => {
    const events: Array<OperationalEvent> = []
    await withArrivalsDatabase((filename) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient
          const sessions = yield* SessionStore
          const work = yield* WorkStore
          const chat = yield* ChatMessage
          yield* insertOriginChat(sql)
          const { sessionId } = yield* sessions.create({ name: "Mismatch chat" })
          const deliveryId = yield* insertPendingArrival(sql, {
            name: "body-mismatch",
            sessionId,
            parentId: "origin"
          })
          const mutatedChat: ChatMessage["Service"] = {
            ...chat,
            sendTogether: (inputs) =>
              sql`UPDATE automation_deliveries SET body = 'Changed after read'
                WHERE delivery_id = ${deliveryId}`.pipe(
                Effect.orDie,
                Effect.andThen(chat.sendTogether(inputs))
              )
          }

          expect(yield* drainOutbox(workArrivals(work, mutatedChat))).toBe(0)
          expect(yield* readDelivery(sql, deliveryId)).toMatchObject([
            {
              status: "discarded",
              attempt_count: 1,
              next_attempt_at: null,
              last_error: expect.stringContaining("Arrival destination or content changed")
            }
          ])
          expect(events.filter((event) => event.code === "delivery.retry_scheduled")).toEqual([])
          expect(yield* work.pendingDeliveries()).toEqual([])
        }).pipe(
          Effect.provide(arrivalsLayer({ filename, runner: openTurn, events })),
          Effect.scoped
        )
      )
    )
  })

  it("abandons a script result immediately on permanent ChatMessageConflictError", async () => {
    await withArrivalsDatabase((filename) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient
          const sessions = yield* SessionStore
          const results = yield* ScriptResults
          const { sessionId } = yield* sessions.create({ name: "Script chat" })
          const deliveryId = deliveryIdOf("script-permanent-conflict")
          yield* sql`INSERT INTO automation_deliveries (
            delivery_id, subject, body, payload, status, created_at, destinations
          ) VALUES (
            ${deliveryId}, 'Script result', 'Done',
            ${JSON.stringify({
              kind: "script_result",
              sessionId,
              sessionRef: "script-chat-ref",
              originRunId: "origin-run",
              workflowRef: "wf-conflict",
              attempt: 1,
              status: "succeeded",
              preview: null,
              sourceRefs: []
            })},
            'pending', '2026-11-01T00:00:00.000Z', '[]'
          )`
          const outputs = {
            copyToSession: async () => ({ descriptor: null }),
            localizeText: async (input: { readonly text: string }) => ({
              content: input.text,
              descriptor: null
            })
          }

          expect(
            yield* drainScriptResults({
              results,
              limit: 10,
              outputs,
              send: () =>
                Promise.reject(
                  new ChatMessageConflictError({
                    sessionId,
                    clientId: "workflow:wf-conflict:1",
                    message: "The client id was already used for a different request",
                    kind: CHAT_CONFLICT_KIND.permanent
                  })
                )
            })
          ).toBe(0)
          expect(yield* readDelivery(sql, deliveryId)).toMatchObject([
            {
              status: "pending",
              attempt_count: 20,
              next_attempt_at: null
            }
          ])
          expect(yield* results.pending(10)).toEqual([])
        }).pipe(Effect.provide(arrivalsLayer({ filename, runner: openTurn })), Effect.scoped)
      )
    )
  })
})
