import { Effect } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { TestClock } from "effect/testing"
import { describe, expect, it } from "vitest"
import {
  ENDING_DETAIL,
  ENDING_PURPOSE,
  ENDING_STATUS,
  PLACE_KIND
} from "../src/persistence/runs/ending.js"
import {
  ATTENTION_VERDICT,
  EXECUTION_OUTCOME,
  classifyAttention,
  executionOutcomeOf,
  isEndingShown,
  type EndingAttentionFacts,
  type ExecutionOutcome
} from "../src/persistence/runs/outcome-verdict.js"
import { recordEnding } from "../src/persistence/sqlite/run-ending.js"
import { withTempDatabase } from "./fixtures/temp-database.js"

const outcome = (
  kind: ExecutionOutcome["kind"],
  text = "Done.",
  detail: string | null = null
): ExecutionOutcome => ({ kind, detail, text })

describe("classifyAttention", () => {
  it("keeps non-deliverable outcomes, empty text, non-chat places, and system runs silent", () => {
    expect(
      classifyAttention(outcome(EXECUTION_OUTCOME.cancelled, "Cancelled."), {
        kind: "ending",
        purpose: ENDING_PURPOSE.userAutomation,
        placeKind: PLACE_KIND.chat
      })
    ).toEqual({ kind: ATTENTION_VERDICT.silent })

    expect(
      classifyAttention(outcome(EXECUTION_OUTCOME.waiting, "Waiting."), {
        kind: "ending",
        purpose: ENDING_PURPOSE.userAutomation,
        placeKind: PLACE_KIND.chat
      })
    ).toEqual({ kind: ATTENTION_VERDICT.silent })

    expect(
      classifyAttention(outcome(EXECUTION_OUTCOME.silent, "No change."), {
        kind: "ending",
        purpose: ENDING_PURPOSE.userAutomation,
        placeKind: PLACE_KIND.chat
      })
    ).toEqual({ kind: ATTENTION_VERDICT.silent })

    expect(
      classifyAttention(outcome(EXECUTION_OUTCOME.finished, "   "), {
        kind: "ending",
        purpose: ENDING_PURPOSE.userAutomation,
        placeKind: PLACE_KIND.chat
      })
    ).toEqual({ kind: ATTENTION_VERDICT.silent })

    expect(
      classifyAttention(outcome(EXECUTION_OUTCOME.finished, "Done."), {
        kind: "ending",
        purpose: ENDING_PURPOSE.userAutomation,
        placeKind: PLACE_KIND.own
      })
    ).toEqual({ kind: ATTENTION_VERDICT.silent })

    expect(
      classifyAttention(outcome(EXECUTION_OUTCOME.failed, "Boom."), {
        kind: "ending",
        purpose: ENDING_PURPOSE.system,
        placeKind: PLACE_KIND.chat
      })
    ).toEqual({ kind: ATTENTION_VERDICT.silent })
  })

  it("classifies repeating user automations as digest unless news, changed, blocked, or failed", () => {
    const base: EndingAttentionFacts = {
      purpose: ENDING_PURPOSE.userAutomation,
      placeKind: PLACE_KIND.chat,
      repeats: true
    }
    expect(
      classifyAttention(outcome(EXECUTION_OUTCOME.finished, "Checked."), {
        kind: "ending",
        ...base
      })
    ).toEqual({ kind: ATTENTION_VERDICT.digest })

    expect(
      classifyAttention(outcome(EXECUTION_OUTCOME.finished, "New item."), {
        kind: "ending",
        ...base,
        news: true
      })
    ).toEqual({ kind: ATTENTION_VERDICT.interrupt, urgency: "news" })

    expect(
      classifyAttention(outcome(EXECUTION_OUTCOME.finished, "Updated file."), {
        kind: "ending",
        ...base,
        changed: true
      })
    ).toEqual({ kind: ATTENTION_VERDICT.interrupt, urgency: "news" })

    expect(
      classifyAttention(outcome(EXECUTION_OUTCOME.failed, "Failed."), { kind: "ending", ...base })
    ).toEqual({ kind: ATTENTION_VERDICT.interrupt, urgency: "owed" })

    expect(
      classifyAttention(outcome(EXECUTION_OUTCOME.blocked, "Need input.", ENDING_DETAIL.needsYou), {
        kind: "ending",
        ...base
      })
    ).toEqual({ kind: ATTENTION_VERDICT.interrupt, urgency: "owed" })

    expect(
      classifyAttention(outcome(EXECUTION_OUTCOME.blocked, "Upstream down.", "dependency"), {
        kind: "ending",
        ...base
      })
    ).toEqual({ kind: ATTENTION_VERDICT.interrupt, urgency: "news" })
  })

  it("routes task step updates to news interrupt while keeping task non-step finishes in digest", () => {
    const stepOutcome = outcome(EXECUTION_OUTCOME.finished, "Finished step 1.", ENDING_DETAIL.step)
    const facts: EndingAttentionFacts = {
      purpose: ENDING_PURPOSE.taskExecution,
      placeKind: PLACE_KIND.chat
    }
    expect(isEndingShown(stepOutcome, facts)).toBe(false)
    expect(classifyAttention(stepOutcome, { kind: "ending", ...facts })).toEqual({
      kind: ATTENTION_VERDICT.interrupt,
      urgency: "news"
    })
    expect(
      classifyAttention(outcome(EXECUTION_OUTCOME.finished, "Finished."), {
        kind: "ending",
        ...facts
      })
    ).toEqual({ kind: ATTENTION_VERDICT.digest })
    expect(
      classifyAttention(outcome(EXECUTION_OUTCOME.finished, "Done."), {
        kind: "ending",
        ...facts,
        closedTask: true
      })
    ).toEqual({ kind: ATTENTION_VERDICT.interrupt, urgency: "news" })
    expect(
      classifyAttention(outcome(EXECUTION_OUTCOME.finished, "Done again."), {
        kind: "ending",
        ...facts,
        closedTask: true,
        recurring: true
      })
    ).toEqual({ kind: ATTENTION_VERDICT.digest })
    expect(
      classifyAttention(outcome(EXECUTION_OUTCOME.failed, "Crashed."), {
        kind: "ending",
        ...facts
      })
    ).toEqual({ kind: ATTENTION_VERDICT.interrupt, urgency: "owed" })
    expect(
      classifyAttention(outcome(EXECUTION_OUTCOME.failed, "Retrying."), {
        kind: "ending",
        ...facts,
        retryPending: true
      })
    ).toEqual({ kind: ATTENTION_VERDICT.digest })
    expect(
      classifyAttention(
        outcome(EXECUTION_OUTCOME.blocked, "Need capability.", ENDING_DETAIL.capability),
        { kind: "ending", ...facts }
      )
    ).toEqual({ kind: ATTENTION_VERDICT.interrupt, urgency: "owed" })
  })

  it("agrees between full ending policy and stored_ending policy across all combinations", () => {
    const outcomes: ReadonlyArray<ExecutionOutcome> = [
      executionOutcomeOf({ status: ENDING_STATUS.finished, detail: null, text: "Done." }),
      executionOutcomeOf({
        status: ENDING_STATUS.finished,
        detail: ENDING_DETAIL.step,
        text: "Step."
      }),
      executionOutcomeOf({
        status: ENDING_STATUS.blocked,
        detail: ENDING_DETAIL.needsInput,
        text: "Need input."
      }),
      executionOutcomeOf({ status: ENDING_STATUS.blocked, detail: "dependency", text: "Blocked." }),
      executionOutcomeOf({ status: ENDING_STATUS.failed, detail: null, text: "Failed." }),
      executionOutcomeOf({ status: ENDING_STATUS.cancelled, detail: null, text: "Cancelled." }),
      executionOutcomeOf({ status: ENDING_STATUS.waiting, detail: "q1", text: "Waiting." }),
      executionOutcomeOf({ status: ENDING_STATUS.silent, detail: ENDING_DETAIL.empty, text: "" })
    ]
    const policies: ReadonlyArray<EndingAttentionFacts> = [
      { purpose: ENDING_PURPOSE.chat, placeKind: PLACE_KIND.chat },
      { purpose: ENDING_PURPOSE.userAutomation, placeKind: PLACE_KIND.chat, repeats: false },
      { purpose: ENDING_PURPOSE.userAutomation, placeKind: PLACE_KIND.chat, repeats: true },
      {
        purpose: ENDING_PURPOSE.userAutomation,
        placeKind: PLACE_KIND.chat,
        repeats: true,
        news: true
      },
      { purpose: ENDING_PURPOSE.userAutomation, placeKind: PLACE_KIND.gone },
      { purpose: ENDING_PURPOSE.taskExecution, placeKind: PLACE_KIND.chat },
      { purpose: ENDING_PURPOSE.taskExecution, placeKind: PLACE_KIND.chat, closedTask: true },
      { purpose: ENDING_PURPOSE.taskExecution, placeKind: PLACE_KIND.chat, retryPending: true },
      { purpose: ENDING_PURPOSE.taskExecution, placeKind: PLACE_KIND.gone },
      { purpose: ENDING_PURPOSE.spaceReview, placeKind: PLACE_KIND.chat },
      { purpose: ENDING_PURPOSE.spaceReview, placeKind: PLACE_KIND.gone },
      { purpose: ENDING_PURPOSE.system, placeKind: PLACE_KIND.chat },
      { purpose: ENDING_PURPOSE.system, placeKind: PLACE_KIND.gone },
      { purpose: ENDING_PURPOSE.userAutomation, placeKind: PLACE_KIND.own }
    ]
    for (const current of outcomes) {
      for (const policy of policies) {
        const direct = classifyAttention(current, { kind: "ending", ...policy })
        const shown = isEndingShown(current, policy)
        const stored = classifyAttention(current, {
          kind: "stored_ending",
          purpose: policy.purpose,
          placeKind: policy.placeKind,
          shown
        })
        expect(stored).toEqual(direct)
      }
    }
  })

  it("delivers digest endings as quiet transcript lines and interrupt endings via outbox updates", async () => {
    const T = "2026-11-26T08:00:00.000Z"
    const ENDED = "2026-11-26T08:05:00.000Z"
    const result = await withTempDatabase(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        yield* Effect.forEach(
          [
            `INSERT INTO sessions (session_id, public_ref, started_at, last_activity, session_type, name)
              VALUES ('thread-a', 'ref-thread-a', '${T}', '${T}', 'chat', 'Thread A'),
                     ('job', 'ref-job', '${T}', '${T}', 'channel', 'Job')`,
            `INSERT INTO scheduled_tasks (task_id, automation_ref, name, prompt, triggers, created_at, thread_id, purpose)
              VALUES ('auto-repeat', 'ref-auto-repeat', 'Repeat check', 'Check.', '[]', '${T}', 'thread-a', 'user_automation')`,
            `INSERT INTO chat_runs (run_id, session_id, status, started_at, updated_at, ended_at, metadata_json, assistant_message_id)
              VALUES
                ('r-digest', 'job', 'completed', '${T}', '${ENDED}', '${ENDED}',
                  '{"run_context":{"origin":{"kind":"automation","automation_id":"auto-repeat","occurrence_id":"o2"},"task":null}}', 'am-1'),
                ('r-interrupt', 'job', 'failed', '${T}', '${ENDED}', '${ENDED}',
                  '{"run_context":{"origin":{"kind":"automation","automation_id":"auto-repeat","occurrence_id":"o3"},"task":null}}', 'am-2')`,
            `INSERT INTO automation_runs (id, task_id, automation_ref, chat_run_id, started_at, ended_at, status, outcome, trigger_json)
              VALUES
                (1, 'auto-repeat', 'ref-auto-repeat', NULL, '${T}', '${T}', 'completed', 'finished', '{"source":"schedule"}'),
                (2, 'auto-repeat', 'ref-auto-repeat', 'r-digest', '${T}', '${ENDED}', 'completed', 'finished', '{"source":"schedule"}'),
                (3, 'auto-repeat', 'ref-auto-repeat', 'r-interrupt', '${T}', '${ENDED}', 'failed', 'failed', '{"source":"schedule"}')`
          ],
          (statement) => sql.unsafe(statement),
          { discard: true }
        )

        const digestRecord = yield* recordEnding(sql, {
          kind: "occurrence",
          purpose: ENDING_PURPOSE.userAutomation,
          run: {
            id: 2,
            outcome: "finished",
            endedAt: ENDED,
            result: "Routine check completed.",
            error: null,
            chatRunId: "r-digest",
            chatSessionId: "job",
            skip: null
          }
        })
        const interruptRecord = yield* recordEnding(sql, {
          kind: "occurrence",
          purpose: ENDING_PURPOSE.userAutomation,
          run: {
            id: 3,
            outcome: "failed",
            endedAt: ENDED,
            result: null,
            error: "Service returned 503.",
            chatRunId: "r-interrupt",
            chatSessionId: "job",
            skip: null
          }
        })
        const deliveries = yield* sql<{ readonly payload: string }>`
          SELECT payload FROM automation_deliveries ORDER BY delivery_id`
        return {
          digestShown: digestRecord?.shown,
          interruptShown: interruptRecord?.shown,
          deliveries: deliveries.map((row) => JSON.parse(row.payload) as Record<string, unknown>)
        }
      }).pipe(Effect.provide(TestClock.layer()))
    )

    expect(result.digestShown).toBe(false)
    expect(result.interruptShown).toBe(true)
    const digestDelivery = result.deliveries.find((entry) => entry["kind"] === "communication")
    const interruptDelivery = result.deliveries.find((entry) => entry["kind"] === "update")
    expect(digestDelivery).toMatchObject({
      kind: "communication",
      destinationSessionId: "thread-a",
      shown: false
    })
    expect(interruptDelivery).toMatchObject({
      kind: "update",
      sessionId: "thread-a",
      update: { weight: "owed", event: "failed", line: "Service returned 503." }
    })
  })
})
