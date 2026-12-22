import { sleep } from "@arden-hq/std/sleep"
import type { OperationalEvent } from "@arden-hq/protocol/daemon"
import { Effect, Layer } from "effect"
import { expect, it } from "vitest"
import { diagnosticsLayer } from "../src/runtime/diagnostics.js"
import { EventLoopMonitor } from "../src/runtime/event-loop-monitor.js"

it("reports work that stops the server, and stays quiet while the server is idle", async () => {
  const events: Array<OperationalEvent> = []
  const diagnostics = diagnosticsLayer({
    startupPhase: () => undefined,
    migration: () => undefined,
    operational: (event) => events.push(event)
  })
  const stalls = await Effect.runPromise(
    Effect.gen(function* () {
      yield* Effect.promise(() => sleep(250))
      const idle = events.length
      const end = performance.now() + 160
      while (performance.now() < end);
      yield* Effect.promise(() => sleep(250))
      const reported = events.length
      const until = performance.now() + 300
      yield* Effect.promise(async () => {
        while (performance.now() < until) {
          const pause = performance.now() + 2
          while (performance.now() < pause);
          await new Promise((resolve) => setImmediate(resolve))
        }
      })
      return { idle, reported, afterShortWork: events.length }
    }).pipe(Effect.provide(EventLoopMonitor.pipe(Layer.provide(diagnostics))))
  )
  expect(stalls).toEqual({ idle: 0, reported: 1, afterShortWork: 1 })
  expect(events[0]).toMatchObject({ code: "runtime.event_loop_stall" })
})
