import { ROLE } from "@arden-hq/std/message-vocabulary"
import { Effect, FiberMap, Scope, Semaphore } from "effect"
import { expect, it } from "vitest"

import { makeHeldBackground } from "../src/chat/durable-tools.js"
import { makeCancellation } from "../src/chat/message-ops.js"
import { makeRunStop, type ActiveRun } from "../src/chat/run-stop.js"
import type { StoredMessageEnvelope } from "../src/persistence/transcript/model.js"
import type { StoredRunTerminalResult } from "../src/persistence/runs/stored-result.js"

const reply: StoredMessageEnvelope = {
  message_id: "reply-1",
  role: ROLE.assistant,
  content: "Half a reply",
  created_at: "2026-11-28T12:00:00.000Z"
}

const result: StoredRunTerminalResult = {
  text: "Half a reply",
  data: null,
  usage: { prompt: 1, completion: 1, total: 2, cache_read: 0, cache_write: 0 },
  duration_ms: 1,
  tool_time_ms: 0,
  steps: 1,
  last_input_tokens: null
}

it("revokes the run before it waits for the stopped output, then ends the run with that output", async () => {
  const steps: Array<string> = []
  const stop = makeRunStop()
  stop.producing()
  const controller = new AbortController()
  controller.signal.addEventListener("abort", () => {
    steps.push("abort")
    setTimeout(() => {
      steps.push("handoff")
      stop.keep({ messages: [reply], result })
    }, 50)
  })
  const activeRuns = new Map<string, ActiveRun>([
    ["run-1", { controller, sessionId: "session-1", stop }]
  ])
  const ids = { runId: "run-1", sessionId: "session-1", descendantRunIds: [] }
  const committed = { sessionId: "session-1", records: [], headSequence: 0 }
  const stopped = await Effect.runPromise(
    Effect.gen(function* () {
      const cancellation = makeCancellation({
        store: {
          requestCancel: () =>
            Effect.sync(() => {
              steps.push("fence")
              return ids
            }),
          cancel: (_input, kept) =>
            Effect.sync(() => {
              steps.push(`end with ${(kept ?? []).map((message) => message.message_id).join()}`)
              return { ...ids, committed }
            }),
          recordLateOutcome: (input) =>
            Effect.sync(() => {
              steps.push(`late result ${input.result.text}`)
            }),
          stopEndedWork: () => Effect.succeed({ runIds: [], descendantRunIds: [] })
        },
        terminals: {
          stopRuns: () => {
            steps.push("stop commands")
          }
        },
        runs: { get: () => Effect.succeed(null) },
        serverScope: yield* Scope.Scope,
        fibers: yield* FiberMap.make<string, void, unknown>(),
        lifecycle: yield* Semaphore.make(1),
        activeRuns,
        heldBackground: makeHeldBackground()
      })
      return yield* cancellation.requestCancellation({ runId: "run-1" })
    }).pipe(Effect.scoped)
  )
  expect(stopped).toEqual({ runId: "run-1" })
  expect(steps).toEqual([
    "fence",
    "stop commands",
    "abort",
    "handoff",
    "end with reply-1",
    "late result Half a reply"
  ])
  expect(activeRuns.size).toBe(0)
})
