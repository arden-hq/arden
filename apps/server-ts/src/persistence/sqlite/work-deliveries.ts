import { DateTime, Effect, Schema } from "effect"
import { DELIVERY_SETTLEMENT_MODE, DELIVERY_SETTLEMENT_REASON } from "../deliveries/model.js"
import { WorkStoreError, type WorkStore } from "../work/store.js"
import { runAuthorityState } from "./run-context.js"
import { workError } from "./work-records.js"
import { quietRunOutcome } from "./run-outcomes.js"
import { personRunSql } from "./authority-sql.js"
import type { PersistenceDeps } from "./deps.js"
import { nextOutboxRetry, OUTBOX_RETRY_DECISION } from "../../runtime/outbox.js"
import { activeRunStatusList, modelTurnRunStatusList } from "./status-sets.js"
import { deliverySourceSql } from "./work-delivery-routing.js"
import { makePendingDeliveries } from "./work-pending-deliveries.js"

const deliveryFailureSchema = Schema.Struct({
  cause: Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(2_000)),
  deliveryId: Schema.NonEmptyString
})

export const makeWorkDeliverySql = ({
  writer,
  sessionEvents,
  diagnostics
}: Pick<PersistenceDeps, "writer" | "sessionEvents" | "diagnostics">): Pick<
  WorkStore["Service"],
  | "pendingDeliveries"
  | "discardStoppedResults"
  | "deferDelivery"
  | "deadLetterDelivery"
  | "revokedRuns"
  | "reportNoChange"
> => {
  const sql = writer.sql
  const reportNoChange: WorkStore["Service"]["reportNoChange"] = Effect.fn(
    function* (runId, reason) {
      const valid = yield* Schema.decodeUnknownEffect(
        Schema.Struct({
          runId: Schema.NonEmptyString,
          reason: Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(2_000))
        })
      )({ runId, reason }).pipe(
        Effect.mapError((cause) =>
          workError("invalid", "A no-change report requires evidence", cause)
        )
      )
      return yield* writer
        .transact(
          Effect.gen(function* () {
            const rows =
              yield* sql`UPDATE chat_runs SET metadata_json = json_set(metadata_json, '$.no_change_reason', ${valid.reason})
        WHERE run_id = ${valid.runId} AND status IN ${modelTurnRunStatusList}
          AND NOT ${personRunSql(sql, sql`authority_json`)}
        RETURNING run_id`
            if (rows.length === 0)
              return yield* workError("conflict", "Only an active worker can report no change")
            const eligible =
              yield* sql`SELECT 1 FROM chat_runs AS run WHERE run.run_id = ${valid.runId} AND ${quietRunOutcome(sql, "run")}`
            return { quiet: eligible.length > 0 }
          })
        )
        .pipe(
          Effect.mapError((cause) =>
            cause instanceof WorkStoreError
              ? cause
              : workError("storage", "Could not record no-change outcome", cause)
          )
        )
    }
  )
  const pendingDeliveries = makePendingDeliveries({ writer, sessionEvents, diagnostics })
  const discardStoppedResults: WorkStore["Service"]["discardStoppedResults"] = Effect.fn(
    function* (runIds) {
      if (runIds.length === 0) return
      const now = DateTime.formatIso(yield* DateTime.now)
      yield* writer
        .run(
          sql`UPDATE automation_deliveries SET status = 'discarded',
      payload = json_set(payload, '$.settlement', json_object(
        'at', ${now}, 'reason', 'chat_stopped', 'mode', 'discarded'))
      WHERE status = 'pending' AND json_extract(payload, '$.kind') = 'result'
        AND json_extract(payload, '$.runIds[0]') IN ${sql.in(runIds)}
        AND EXISTS (SELECT 1 FROM chat_runs AS run
          WHERE run.run_id = json_extract(payload, '$.runIds[0]') AND run.status = 'cancelled')`
        )
        .pipe(
          Effect.mapError((cause) =>
            workError("storage", "Could not discard the stopped runs' results", cause)
          ),
          Effect.asVoid
        )
    }
  )
  const readPendingFailureState = Effect.fn(function* (deliveryId: string, cause: string) {
    const valid = yield* Schema.decodeUnknownEffect(deliveryFailureSchema)({
      cause,
      deliveryId
    }).pipe(
      Effect.mapError((error) =>
        workError("invalid", "Delivery retry requires a bounded cause", error)
      )
    )
    const observedAt = yield* DateTime.now
    const current = (yield* sql<{
      readonly attempt_count: number
      readonly destination_session_id: string
      readonly source_run_id: string
    }>`SELECT attempt_count,
      json_extract(payload, '$.sessionId') AS destination_session_id,
      ${deliverySourceSql(sql, sql`payload`)} AS source_run_id
    FROM automation_deliveries
    WHERE delivery_id = ${valid.deliveryId} AND status = 'pending'`.pipe(
      Effect.mapError((error) =>
        workError("storage", "Could not read the arrival retry state", error)
      )
    ))[0]
    return { valid, observedAt, current }
  })

  const markDeadLettered = Effect.fn(function* (input: {
    readonly deliveryId: string
    readonly expectedAttemptCount: number
    readonly attempt: number
    readonly observedAt: DateTime.Utc
    readonly cause: string
  }) {
    const now = DateTime.formatIso(input.observedAt)
    return yield* writer
      .run(
        sql`UPDATE automation_deliveries SET
      status = 'discarded',
      attempt_count = ${input.attempt},
      next_attempt_at = NULL,
      last_error = ${input.cause},
      payload = json_set(COALESCE(json(payload), '{}'), '$.settlement', json_object(
        'at', ${now},
        'reason', ${DELIVERY_SETTLEMENT_REASON.deliveryFailed},
        'mode', ${DELIVERY_SETTLEMENT_MODE.discarded}
      ))
      WHERE delivery_id = ${input.deliveryId} AND status = 'pending'
        AND attempt_count = ${input.expectedAttemptCount}
      RETURNING delivery_id`
      )
      .pipe(
        Effect.mapError((error) =>
          workError("storage", "Could not dead-letter the failed arrival", error)
        )
      )
  })

  const deferDelivery: WorkStore["Service"]["deferDelivery"] = Effect.fn(
    function* (deliveryId, cause) {
      const { valid, observedAt, current } = yield* readPendingFailureState(deliveryId, cause)
      if (current === undefined) return
      const decision = nextOutboxRetry(
        DateTime.toEpochMillis(observedAt),
        current.attempt_count + 1
      )
      if (decision.kind === OUTBOX_RETRY_DECISION.deadLetter) {
        const updated = yield* markDeadLettered({
          deliveryId: valid.deliveryId,
          expectedAttemptCount: current.attempt_count,
          attempt: decision.attempt,
          observedAt,
          cause: valid.cause
        })
        if (updated.length === 0) return
        yield* Effect.logError("Run arrival dead-lettered after retry cap", {
          deliveryId: valid.deliveryId,
          attempt: decision.attempt,
          error: valid.cause
        })
        return
      }
      const updated = yield* writer
        .run(
          sql`UPDATE automation_deliveries SET
      attempt_count = ${decision.attempt}, next_attempt_at = ${decision.nextAttemptAt},
      last_error = ${valid.cause}
      WHERE delivery_id = ${valid.deliveryId} AND status = 'pending'
        AND attempt_count = ${current.attempt_count}
      RETURNING delivery_id`
        )
        .pipe(
          Effect.mapError((error) =>
            workError("storage", "Could not schedule the arrival retry", error)
          )
        )
      if (updated.length === 0) return
      yield* diagnostics.operational({
        code: "delivery.retry_scheduled",
        severity: "warning",
        cause: valid.cause,
        deliveryId: valid.deliveryId,
        sourceRunId: current.source_run_id,
        destinationSessionId: current.destination_session_id,
        attempt: decision.attempt,
        nextAttemptAt: decision.nextAttemptAt
      })
    }
  )

  const deadLetterDelivery: WorkStore["Service"]["deadLetterDelivery"] = Effect.fn(
    function* (deliveryId, cause) {
      const { valid, observedAt, current } = yield* readPendingFailureState(deliveryId, cause)
      if (current === undefined) return
      const attempt = current.attempt_count + 1
      const updated = yield* markDeadLettered({
        deliveryId: valid.deliveryId,
        expectedAttemptCount: current.attempt_count,
        attempt,
        observedAt,
        cause: valid.cause
      })
      if (updated.length === 0) return
      yield* Effect.logError("Run arrival dead-lettered on permanent failure", {
        deliveryId: valid.deliveryId,
        attempt,
        error: valid.cause
      })
    }
  )
  const revokedRuns: WorkStore["Service"]["revokedRuns"] = Effect.fn(function* () {
    return yield* sql<{ readonly runId: string; readonly sessionId: string }>`
      SELECT run.run_id AS runId, run.session_id AS sessionId FROM chat_runs AS run
      WHERE run.status IN ${activeRunStatusList}
        AND (${runAuthorityState(sql, sql`run.metadata_json`, sql`run.run_id`, sql`run.session_id`)} = 'revoked'
          -- Never two chats on one thread: the run that asked stops once the
          -- thread moves, and the target's runs since the move stop once it
          -- comes back (thread-location.ts).
          OR EXISTS (SELECT 1 FROM run_questions AS question
            WHERE question.focus_choice_json IS NOT NULL
              AND json_extract(question.focus_choice_json, '$.transitioned_at') IS NOT NULL
              AND run.started_at < json_extract(question.focus_choice_json, '$.transitioned_at')
              AND ((json_extract(question.focus_choice_json, '$.decision') = 'open_target'
                  AND run.run_id = question.run_id)
                OR (json_extract(question.focus_choice_json, '$.transition') = 'brought_back'
                  AND run.session_id = json_extract(question.focus_choice_json, '$.target_session_id')
                  AND run.started_at >= json_extract(question.focus_choice_json, '$.settled_at')))))
      LIMIT 100
    `.pipe(
      Effect.mapError((cause) => workError("storage", "Could not inspect revoked attempts", cause))
    )
  })
  return {
    pendingDeliveries,
    discardStoppedResults,
    deferDelivery,
    deadLetterDelivery,
    revokedRuns,
    reportNoChange
  }
}
