import { Duration, Effect } from "effect"

export const timerSleep = (duration: Duration.Input): Effect.Effect<void> =>
  Effect.suspend(() =>
    Effect.sleep(
      process.env["ARDEN_TIMERS_AT_ONCE"] === "1"
        ? Duration.min(Duration.fromInputUnsafe(duration), Duration.millis(250))
        : duration
    )
  )
