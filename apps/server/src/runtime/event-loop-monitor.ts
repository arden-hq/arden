import { Effect, Layer } from "effect"
import { performance } from "node:perf_hooks"
import { Diagnostics } from "./diagnostics.js"

const STALL_MS = 100

export const EventLoopMonitor: Layer.Layer<never> = Layer.effectDiscard(
  Effect.gen(function* () {
    const diagnostics = yield* Diagnostics
    let before = performance.eventLoopUtilization()
    const tick = Effect.gen(function* () {
      yield* Effect.sleep(STALL_MS)
      const now = performance.eventLoopUtilization()
      const busyMs = performance.eventLoopUtilization(now, before).active
      before = now
      if (busyMs < STALL_MS) return
      yield* diagnostics.operational({
        code: "runtime.event_loop_stall",
        severity: "warning",
        stallMs: Math.round(busyMs)
      })
    })
    yield* Effect.forkScoped(Effect.forever(tick))
  })
)
