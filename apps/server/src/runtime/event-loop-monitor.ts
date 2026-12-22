import { Effect, Layer } from "effect"
import { performance } from "node:perf_hooks"
import { Diagnostics } from "./diagnostics.js"

const STALL_MS = 100
const LATE_MS = 10

export const EventLoopMonitor: Layer.Layer<never> = Layer.effectDiscard(
  Effect.gen(function* () {
    const diagnostics = yield* Diagnostics
    let before = performance.eventLoopUtilization()
    let startedAt = performance.now()
    const tick = Effect.gen(function* () {
      yield* Effect.sleep(STALL_MS)
      const now = performance.eventLoopUtilization()
      const busyMs = performance.eventLoopUtilization(now, before).active
      const lateMs = performance.now() - startedAt - STALL_MS
      before = now
      startedAt = performance.now()
      if (busyMs < STALL_MS || lateMs < LATE_MS) return
      yield* diagnostics.operational({
        code: "runtime.event_loop_stall",
        severity: "warning",
        stallMs: Math.round(busyMs)
      })
    })
    yield* Effect.forkScoped(Effect.forever(tick))
  })
)
