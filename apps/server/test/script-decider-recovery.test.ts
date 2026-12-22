import { errorMessage } from "@arden-hq/std/errors"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { Effect, Schema, Semaphore, Stream } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { expect, it } from "vitest"
import type { ManagedOutputWriter } from "../src/artifacts/managed-output/managed-output.js"
import { makeDetachedRun } from "../src/chat/message-ops.js"
import type { RunServices } from "../src/chat/run-driver-support.js"
import {
  STRUCTURED_COMPLETION_FAILURE,
  StructuredCompletion,
  StructuredCompletionError,
  type StructuredCompletionInput
} from "../src/models/structured-completion.js"
import { ChatWriteStore } from "../src/persistence/chat/store.js"
import type { ContextVmStore } from "../src/persistence/context-vm/store.js"
import { RunQueries } from "../src/persistence/runs/queries.js"
import { ScriptDurability } from "../src/persistence/scripts/durable.js"
import { SessionStore } from "../src/persistence/sessions/store.js"
import { makeScriptRlmHost } from "../src/tools/code-mode-rlm.js"
import { makeDurableHost, scriptEventReach } from "../src/workflows/durable-host.js"
import { ScriptSuspended } from "../src/workflows/runtime/script-durable.js"
import { makeSubcallLedger } from "../src/workflows/runtime/script-rlm.js"
import { executeScript } from "../src/workflows/runtime/script-runtime.js"
import { makeHeldBackground } from "../src/chat/durable-tools.js"
import { runTestDatabase, withTempDatabaseFile } from "./fixtures/temp-database.js"
import { partialService } from "./kit.js"

const AT = "2026-12-18T10:00:00.000Z"

const answered = partialService<StructuredCompletion["Service"]>("StructuredCompletion", {
  run: <S extends Schema.ConstraintDecoder<unknown>>(
    input: StructuredCompletionInput<S>
  ): Effect.Effect<S["Type"], StructuredCompletionError> =>
    Effect.gen(function* () {
      if (input.usage.kind !== "run")
        return yield* new StructuredCompletionError({
          reason: STRUCTURED_COMPLETION_FAILURE.invalid_output,
          message: "decider must charge its Run"
        })
      const port = input.usage.run
      yield* Effect.promise(() => port.admit("decider-sample"))
      yield* Effect.promise(() =>
        port.record({
          sampleId: "decider-sample",
          usage: { prompt: 40, completion: 2, total: 42, cache_read: 0, cache_write: 0 }
        })
      )
      return yield* Schema.decodeUnknownEffect(input.output)({ paid: true }).pipe(
        Effect.mapError(
          () =>
            new StructuredCompletionError({
              reason: STRUCTURED_COMPLETION_FAILURE.invalid_output,
              message: "Invalid output"
            })
        )
      )
    }).pipe(
      Effect.catchDefect((defect) =>
        Effect.fail(
          new StructuredCompletionError({
            reason: STRUCTURED_COMPLETION_FAILURE.invalid_output,
            message: errorMessage(defect)
          })
        )
      )
    )
})

const code = [
  "await sleepUntil(2000);",
  'return await llm("Is invoice 42 paid?", {',
  '  over: "Invoice 42 was paid on Monday",',
  '  schema: { type: "object", properties: { paid: { type: "boolean" } }, required: ["paid"] }',
  "});"
].join("\n")

const resumeAfterWake = (input: { readonly sessionId: string; readonly runId: string }) =>
  Effect.gen(function* () {
    const runs = yield* RunQueries
    const durability = yield* ScriptDurability
    const runServices = yield* Effect.context<RunServices>()
    const run = yield* makeDetachedRun({
      runServices,
      runs,
      chatRunner: {
        current: () =>
          async function* () {
            yield* []
          },
        availability: Stream.succeed(true)
      },
      toolHost: () => ({
        lifecycle: Semaphore.makeUnsafe(1),
        launch: () => Effect.void,
        cancelAgent: () => Effect.void,
        sendMessage: () => Effect.die("sendMessage is outside this test"),
        detachedRun: () => Effect.die("detachedRun is outside this test"),
        draining: () => false,
        heldBackground: makeHeldBackground()
      })
    })(input)
    const signal = new AbortController().signal
    const origin = { originRunId: input.runId, originToolCallId: "call-decider" }
    const record = { ref: "wf-decider", sessionId: input.sessionId, origin }
    const segment = yield* durability.segment(record)
    return yield* Effect.promise(() =>
      executeScript({
        code,
        args: {},
        parentToolCallId: origin.originToolCallId,
        signal,
        executionProfileHash: "profile",
        agent: async () => null,
        tool: async () => null,
        rlm: makeScriptRlmHost({
          run,
          outputs: partialService<ManagedOutputWriter>("ManagedOutputWriter", {}),
          structured: answered,
          context: {
            store: partialService<ContextVmStore["Service"]>("ContextVmStore", {}),
            defaultMode: "epoch",
            contextWindow: async () => undefined
          }
        }),
        durable: makeDurableHost({
          durability,
          journal: undefined,
          origin,
          record,
          segment: segment.segment,
          clock: { now: () => 2_500 },
          reach: scriptEventReach(run),
          signal,
          beforeSuspend: async () => undefined
        })
      }).then(
        (outcome) => ({ kind: "outcome", outcome }) as const,
        (cause: unknown) => {
          if (cause instanceof ScriptSuspended) return { kind: "suspended" } as const
          throw cause
        }
      )
    )
  })

it("answers a fresh llm() after a durable wait and a restart, charged to the finished Run's budget", async () => {
  await withTempDatabaseFile(async (filename) => {
    const started = await runTestDatabase(
      filename,
      Effect.gen(function* () {
        const sessions = yield* SessionStore
        const chat = yield* ChatWriteStore
        const sql = yield* SqlClient.SqlClient
        const session = yield* sessions.create({ name: "Decider after wake" })
        const run = yield* chat.start({
          sessionId: session.sessionId,
          clientId: "start-1",
          requestHash: "hash-1",
          assistantMessageId: "assistant-1",
          message: {
            message_id: "start-1",
            client_id: "start-1",
            role: ROLE.user,
            content: "Check the invoice after lunch",
            created_at: AT
          }
        })
        const durability = yield* ScriptDurability
        yield* durability.wait({
          ref: "wf-decider",
          sessionId: session.sessionId,
          origin: { originRunId: run.runId, originToolCallId: "call-decider" },
          segment: 0,
          seq: 0,
          spec: { kind: "sleep", wakeAtMs: 2_000 },
          reach: { person: true, space_id: null, google: null },
          now: 1_000
        })
        yield* sql`UPDATE chat_runs SET status = 'completed', ended_at = updated_at
          WHERE run_id = ${run.runId}`
        yield* durability.sweep(2_500)
        return { sessionId: session.sessionId, runId: run.runId }
      })
    )
    const resumed = await runTestDatabase(
      filename,
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const outcome = yield* resumeAfterWake(started)
        const charged = yield* sql<{ readonly sample_id: string; readonly usage_json: string }>`
          SELECT sample_id, usage_json FROM run_model_usage WHERE run_id = ${started.runId}`
        return { outcome, charged }
      })
    )
    expect(resumed).toEqual({
      outcome: {
        kind: "outcome",
        outcome: expect.objectContaining({ status: "completed", value: { paid: true } })
      },
      charged: [
        {
          sample_id: "decider-sample",
          usage_json: JSON.stringify({
            prompt: 40,
            completion: 2,
            total: 42,
            cache_read: 0,
            cache_write: 0
          })
        }
      ]
    })
  })
})

it("isolates recorded answers by owner and segment until release", async () => {
  await withTempDatabaseFile(async (filename) => {
    await runTestDatabase(
      filename,
      Effect.gen(function* () {
        const durability = yield* ScriptDurability
        const sql = yield* SqlClient.SqlClient
        const ownerA = {
          ref: "wf-shared",
          sessionId: "sess-a",
          origin: { originRunId: "run-a", originToolCallId: "call-a" },
          segment: 0
        }
        const ownerB = {
          ref: "wf-shared",
          sessionId: "sess-b",
          origin: { originRunId: "run-b", originToolCallId: "call-b" },
          segment: 0
        }
        yield* durability.recordDecision({ ...ownerA, key: "k1", value: { ok: "a" }, now: 1_000 })
        yield* durability.recordDecision({ ...ownerB, key: "k1", value: { ok: "b" }, now: 1_001 })
        yield* durability.recordDecision({
          ...ownerA,
          segment: 1,
          key: "k2",
          value: { ok: "seg1" },
          now: 1_002
        })
        expect(yield* durability.decisions(ownerA)).toEqual([{ key: "k1", value: { ok: "a" } }])
        expect(yield* durability.decisions({ ...ownerA, segment: 1 })).toEqual([
          { key: "k2", value: { ok: "seg1" } }
        ])
        expect(yield* durability.decisions(ownerB)).toEqual([{ key: "k1", value: { ok: "b" } }])

        yield* durability.release("wf-shared", {
          sessionId: ownerA.sessionId,
          origin: ownerA.origin
        })
        expect(yield* durability.decisions(ownerA)).toEqual([])
        expect(yield* durability.decisions({ ...ownerA, segment: 1 })).toEqual([])
        expect(yield* durability.decisions(ownerB)).toEqual([{ key: "k1", value: { ok: "b" } }])

        yield* durability.release("wf-shared", {
          sessionId: ownerB.sessionId,
          origin: ownerB.origin
        })
        const remaining = yield* sql<{ readonly count: number }>`
          SELECT COUNT(*) AS count FROM script_decisions WHERE script_ref = 'wf-shared'`
        expect(remaining[0]?.count).toBe(0)
      })
    )
  })
})

const noProgress = () => undefined

it("replays a failed sample within the original call limit", async () => {
  const signal = new AbortController().signal
  const waitDecisions = new Map<string, Schema.Json>()
  const first = makeSubcallLedger({ maxCalls: 1, waitDecisions })
  const ask = () => Promise.reject(new Error("busy"))
  await expect(first.run("one", ask, signal, noProgress)).rejects.toThrow("busy")

  const settled = Array.from(waitDecisions, ([key, value]) => ({ key, value }))
  const resumed = makeSubcallLedger({ maxCalls: 1, settled })
  const sample = (key: string) => resumed.run(key, async () => "new", signal, noProgress)
  await expect(sample("one")).rejects.toThrow("busy")
  await expect(sample("two")).rejects.toThrow("at most 1")
  expect(resumed.stats()).toMatchObject({ completed: 0, failed: 1 })
})

it("keeps a model answer pending until the write completes", async () => {
  const writing = Promise.withResolvers<void>()
  const commit = Promise.withResolvers<void>()
  const ledger = makeSubcallLedger({
    onPersist: () => {
      writing.resolve()
      return commit.promise
    }
  })
  const signal = new AbortController().signal
  const first = ledger.run("key", async () => "ans", signal, noProgress)
  await writing.promise
  expect(ledger.stats()).toMatchObject({ active: 1, completed: 0 })
  commit.resolve()
  await expect(first).resolves.toBe("ans")
})

it("asks again when the first answer could not be saved", async () => {
  const signal = new AbortController().signal
  let full = true
  const retry = makeSubcallLedger({
    onPersist: async () => {
      if (full) throw new Error("disk full")
    }
  })
  const save = (text: string) => retry.run("same", async () => text, signal, noProgress)
  await expect(save("lost")).rejects.toThrow("disk full")
  expect(retry.stats()).toEqual({ active: 0, completed: 0, failed: 1 })
  full = false
  await expect(save("saved")).resolves.toBe("saved")
})
