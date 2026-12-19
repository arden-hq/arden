import { SERVER_EVENT_TYPE } from "@arden-hq/protocol"
import { JOURNAL_DELIVERY } from "@arden-hq/journal/effect"
import { CHAT_MESSAGE_FAILURE } from "../chat/message-errors.js"
import { MESSAGE_PREVIEW, WORKFLOW_STATUS, recoverBy } from "@arden-hq/protocol/workflows"
import { Cause, Clock, Effect, Layer, Option, Stream } from "effect"

import { ManagedOutputs } from "../artifacts/managed-output/managed-output.js"
import { ChatMessage } from "../chat/message.js"
import { ScriptResults } from "../persistence/scripts/results.js"
import {
  SCRIPT_STORE_REASON,
  ScriptStore,
  type ScriptRecord
} from "../persistence/scripts/store.js"
import { scheduleScriptResults } from "./delivery.js"
import { WorkflowHost } from "./host.js"
import { ScriptRunner } from "./script-runner.js"
import { SessionLifecycleEvents } from "../persistence/sessions/events.js"
import { ApprovalPolicyStore } from "../persistence/permissions/approval-policy.js"
import { RunQueries } from "../persistence/runs/queries.js"
import { ScriptDurability } from "../persistence/scripts/durable.js"
import { DELIVERY_OUTBOX, DeliveryScheduler } from "../runtime/delivery-scheduler.js"
import { ServerClock } from "../runtime/clock.js"

const makeResumeOne = Effect.fn("ScriptBoot.makeResumeOne")(function* () {
  const store = yield* ScriptStore
  const runner = yield* ScriptRunner
  const message = yield* ChatMessage
  const workflowHost = yield* WorkflowHost
  const runs = Option.getOrUndefined(yield* Effect.serviceOption(RunQueries))
  const approvals = Option.getOrUndefined(yield* Effect.serviceOption(ApprovalPolicyStore))
  return (record: ScriptRecord) =>
    Effect.gen(function* () {
      if (runner.owns(record.ref)) return
      const detached = yield* message.detachedRun({
        sessionId: record.originSessionId,
        runId: record.originRunId
      })
      const current =
        runs === undefined ? detached.authority : yield* runs.wakeAuthority(record.originRunId)
      if (current === undefined) {
        yield* runner.cancel({ ref: record.ref, cancelAgent: detached.cancelAgent })
        return
      }
      const live =
        approvals === undefined
          ? undefined
          : yield* approvals.live({ runId: record.originRunId, authority: current })
      if (live !== undefined && live.state !== "active") {
        yield* runner.cancel({ ref: record.ref, cancelAgent: detached.cancelAgent })
        return
      }
      const run = {
        ...detached,
        authority: current,
        approvalMode: live?.mode ?? detached.approvalMode
      }
      yield* runner.resume({ record, binding: { run, host: workflowHost.forRun(run) } })
    }).pipe(
      Effect.catchTag("ChatMessageError", (error) =>
        error.reason === CHAT_MESSAGE_FAILURE.unavailable ||
        error.reason === CHAT_MESSAGE_FAILURE.storage
          ? Effect.logWarning("Script recovery is waiting for its runtime", {
              ref: record.ref,
              reason: error.reason
            })
          : Effect.fail(error)
      ),
      Effect.catchTag(["RunQueryError", "ApprovalPolicyError"], (error) =>
        Effect.logWarning("Script recovery is waiting for an authority check", {
          ref: record.ref,
          reason: error.reason
        })
      ),
      Effect.catchTag("ScriptStoreError", (error) =>
        error.reason === SCRIPT_STORE_REASON.storage ||
        error.reason === SCRIPT_STORE_REASON.conflict
          ? Effect.logWarning("Script recovery will retry", {
              ref: record.ref,
              reason: error.reason
            })
          : Effect.fail(error)
      ),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.void
          : Effect.logWarning("Could not continue a script after restart", {
              ref: record.ref,
              error: Cause.squash(cause)
            }).pipe(
              Effect.andThen(
                store.settle({
                  ref: record.ref,
                  attempt: record.attempt,
                  settlement: {
                    status: "failed",
                    value: null,
                    error: {
                      code: "interrupted",
                      message: "Arden restarted and could not continue the script",
                      retryable: true,
                      recovery: recoverBy("retry"),
                      preview: MESSAGE_PREVIEW
                    },
                    sourceRefs: []
                  }
                })
              ),
              Effect.catchCause(() => Effect.void)
            )
      )
    )
})

const resumeScripts = Effect.fn("ScriptBoot.resume")(function* () {
  const store = yield* ScriptStore
  const resumeOne = yield* makeResumeOne()
  yield* Effect.forEach(yield* store.running(), resumeOne, { discard: true })
})

const wakeScripts = Effect.fn("ScriptBoot.wake")(function* (
  durability: ScriptDurability["Service"]
) {
  const store = yield* ScriptStore
  const clock = yield* ServerClock
  const resumeOne = yield* makeResumeOne()
  const sweptAt = clock.now()
  const sweep = yield* durability.sweep(sweptAt)
  for (const ref of sweep.woken) {
    const record = yield* store
      .get(ref)
      .pipe(
        Effect.catchTag("ScriptStoreError", (error) =>
          error.reason === SCRIPT_STORE_REASON.not_found
            ? Effect.succeed(undefined)
            : Effect.fail(error)
        )
      )
    if (record === undefined) {
      yield* durability.release(ref)
      continue
    }
    if (record.status !== WORKFLOW_STATUS.running) {
      if (
        record.status === WORKFLOW_STATUS.succeeded ||
        record.status === WORKFLOW_STATUS.cancelled
      ) {
        yield* durability.release(ref, {
          sessionId: record.originSessionId,
          origin: { originRunId: record.originRunId, originToolCallId: record.originToolCallId }
        })
      }
      continue
    }
    yield* resumeOne(record)
  }
  if (sweep.nextWakeAt === undefined) return undefined
  return (yield* Clock.currentTimeMillis) + Math.max(0, sweep.nextWakeAt - sweptAt)
})

const scheduleResults = Effect.fn("ScriptBoot.results")(function* () {
  const results = yield* ScriptResults
  const message = yield* ChatMessage
  const outputs = yield* ManagedOutputs
  yield* scheduleScriptResults({
    results,
    limit: 25,
    send: (request) => Effect.runPromise(message.send(request)),
    outputs
  })
})

export const ScriptBoot = Layer.effectDiscard(
  Effect.gen(function* () {
    const message = yield* ChatMessage
    const lifecycle = yield* SessionLifecycleEvents
    const changes = yield* lifecycle.open().pipe(Effect.orDie)
    yield* Effect.forkScoped(
      Stream.mergeAll(
        [
          message.runnerAvailability.pipe(
            Stream.filter((available) => available),
            Stream.map(() => undefined)
          ),
          Stream.tick("1 minute"),
          changes.stream.pipe(
            Stream.filter(
              (change) =>
                change.kind === JOURNAL_DELIVERY.record &&
                change.event.type === SERVER_EVENT_TYPE.sessionActivity
            ),
            Stream.map(() => undefined),
            Stream.orDie
          )
        ],
        { concurrency: "unbounded" }
      ).pipe(
        Stream.runForEach(() =>
          resumeScripts().pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("Could not reconcile running scripts", cause)
            )
          )
        )
      )
    )
    yield* scheduleResults()
    const durability = yield* Effect.serviceOption(ScriptDurability)
    if (Option.isSome(durability)) {
      const scheduler = yield* DeliveryScheduler
      yield* scheduler.registerTask(
        DELIVERY_OUTBOX.scriptWaits,
        "script_waits",
        wakeScripts(durability.value)
      )
    }
  })
)
