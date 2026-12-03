import { Effect } from "effect"
import { describe, expect, test } from "vitest"
import { MODEL_CALL_KIND } from "@arden-hq/protocol/runs"
import { meteredModelCall } from "../src/models/call-usage.js"
import { USAGE_OWNER, type UsageStore } from "../src/persistence/usage/store.js"
import { wireSessionRun } from "../src/http/runs/usage-wire.js"

describe("served_model and stop_reason recording", () => {
  test("wireSessionRun includes served_model and stop_reason when persisted", () => {
    const wired = wireSessionRun(
      {
        run_id: "run-1",
        turn_id: "turn-1",
        turn_index: 0,
        status: "completed",
        started_at: "2026-12-02T10:00:00.000Z",
        ended_at: "2026-12-02T10:00:05.000Z",
        model_id: "claude-sonnet-4",
        reasoning_effort: null,
        timing: null,
        calls: [
          {
            usage: { prompt: 10, completion: 5, cache_read: 0, cache_write: 0, total: 15 },
            admitted_at: "2026-12-02T10:00:01.000Z",
            responded_at: "2026-12-02T10:00:02.000Z",
            served_model: "claude-sonnet-4-safety-fallback",
            stop_reason: "content_filter"
          }
        ]
      },
      200_000
    )

    expect(wired.calls).toEqual([
      {
        usage: {
          kind: "metered",
          usage: {
            prompt: 10,
            completion: 5,
            cache_read: 0,
            cache_write: 0,
            total: 15,
            cost: { kind: "unreported" }
          }
        },
        admitted: { kind: "at", at: "2026-12-02T10:00:01.000Z" },
        responded: { kind: "at", at: "2026-12-02T10:00:02.000Z" },
        served_model: { kind: "model", model_id: "claude-sonnet-4-safety-fallback" },
        stop_reason: { kind: "recorded", reason: "content_filter" }
      }
    ])
  })

  test("meteredModelCall records the served model when origin differs from requested", async () => {
    const recorded: Array<{ readonly modelId: string }> = []
    const usageStore: Pick<UsageStore["Service"], "recordModelCall"> = {
      recordModelCall: (entry) =>
        Effect.sync(() => {
          recorded.push({ modelId: entry.modelId })
        })
    }

    await Effect.runPromise(
      meteredModelCall(
        usageStore as UsageStore["Service"],
        {
          owner: { type: USAGE_OWNER.session, sessionId: "s1" },
          kind: MODEL_CALL_KIND.compaction,
          modelId: "requested-model"
        },
        (onResponse) =>
          Effect.sync(() => {
            onResponse({
              model: "requested-model",
              message: {
                role: "assistant",
                content: "ok",
                origin: {
                  provider: "anthropic",
                  api: "messages",
                  model: "actual-served-model",
                  requested_model: "requested-model"
                }
              },
              usage: { prompt_tokens: 12, completion_tokens: 4 }
            })
          })
      )
    )

    expect(recorded).toEqual([{ modelId: "actual-served-model" }])
  })
})
