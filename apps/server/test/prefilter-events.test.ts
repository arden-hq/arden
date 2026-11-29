import { Effect, Schema } from "effect"
import { OperationalEventSchema } from "@arden-hq/protocol/effect/daemon"
import { describe, expect, it } from "vitest"
import { eventsHandler } from "../src/automations/handlers/system-handlers.js"
import { screenEventWake, type PrefilterFallback } from "../src/automations/runtime.js"
import { StructuredCompletionError } from "../src/models/structured-completion.js"
import { AutomationId, EVENTS_AUTOMATION_ID } from "../src/persistence/automations/model.js"
import type {
  AutomationJobLeaseRef,
  AutomationJobPrefilterEvent
} from "../src/persistence/automations/store.js"
import { PROMPTS } from "../src/prompts/catalog.js"

const event = (
  key: string,
  prompt: string,
  sentence = "Matters to the user."
): AutomationJobPrefilterEvent => ({
  key,
  sentences: [sentence],
  prompt,
  event: {
    event_type: "email.received",
    event_key: key,
    summary: prompt
  }
})

const leaseWithEvents = (
  events: readonly [AutomationJobPrefilterEvent, ...Array<AutomationJobPrefilterEvent>]
): AutomationJobLeaseRef => ({
  id: 1,
  token: "lease-1",
  attempt: 1,
  maxAttempts: 3,
  expiresAt: Date.now() + 30_000,
  payload: {
    purpose: "system",
    automationId: AutomationId.make(EVENTS_AUTOMATION_ID),
    taskItemId: null,
    name: "Events",
    automationRunId: 42,
    sessionId: null,
    model: null,
    chatKind: "own",
    contextMode: "fresh",
    chatRun: null,
    occurrence: "event",
    triggeringChange: null,
    prefilter: { events },
    handler: "events",
    itemIds: events.map((entry) => entry.key)
  }
})

describe("prefilter fallback observability", () => {
  it("emits onFallback and reports fellBackCount even when every event fails open", async () => {
    const fallbacks: Array<PrefilterFallback> = []
    const completion = {
      run: () =>
        Effect.fail(
          new StructuredCompletionError({ reason: "unavailable", message: "Helper unavailable" })
        )
    } as unknown as Parameters<typeof screenEventWake>[0]

    const result = await Effect.runPromise(
      screenEventWake(completion, undefined, {
        onFallback: (fallback) =>
          Effect.sync(() => {
            fallbacks.push(fallback)
          })
      })(leaseWithEvents([event("e1", "CI check 1"), event("e2", "CI check 2")]))
    )

    expect(result.screen).toBeUndefined()
    expect(result.fellBackCount).toBe(2)
    expect(fallbacks).toEqual([
      {
        automationId: EVENTS_AUTOMATION_ID,
        automationRunId: 42,
        eventCount: 2,
        fellBackCount: 2,
        eventKeys: ["e1", "e2"]
      }
    ])

    const first = fallbacks[0]
    expect(first).toBeDefined()
    if (first === undefined) return

    const decoded = Schema.decodeUnknownSync(OperationalEventSchema)({
      version: 1,
      occurredAt: "2026-11-26T12:00:00.000Z",
      code: "automation.prefilter_fallback",
      severity: "warning",
      automationTaskId: first.automationId,
      automationRunId: first.automationRunId,
      eventCount: first.eventCount,
      fellBackCount: first.fellBackCount
    })
    expect(decoded.code).toBe("automation.prefilter_fallback")
  })

  it("counts only fell-back events in mixed wakes and does not fire onFallback when decisions succeed", async () => {
    const fallbacks: Array<PrefilterFallback> = []
    const mixedCompletion = {
      run: (request: { readonly user: string }) =>
        request.user.includes("fallback")
          ? Effect.fail(
              new StructuredCompletionError({ reason: "provider", message: "Provider failed" })
            )
          : Effect.succeed({ matches: request.user.includes("keep") })
    } as unknown as Parameters<typeof screenEventWake>[0]

    const mixed = await Effect.runPromise(
      screenEventWake(mixedCompletion, undefined, {
        onFallback: (fallback) =>
          Effect.sync(() => {
            fallbacks.push(fallback)
          })
      })(
        leaseWithEvents([
          event("e-keep", "keep this mail"),
          event("e-skip", "skip this newsletter"),
          event("e-fb", "fallback event")
        ])
      )
    )

    expect(mixed.fellBackCount).toBe(1)
    expect(mixed.screen?.passed).toEqual(["e-keep", "e-fb"])
    expect(mixed.screen?.skipped.map((entry) => entry.key)).toEqual(["e-skip"])
    expect(mixed.screen?.skipped[0]?.skip.backend).toBe("llm")
    expect(fallbacks).toEqual([
      {
        automationId: EVENTS_AUTOMATION_ID,
        automationRunId: 42,
        eventCount: 3,
        fellBackCount: 1,
        eventKeys: ["e-fb"]
      }
    ])

    const cleanFallbacks: Array<PrefilterFallback> = []
    const clean = await Effect.runPromise(
      screenEventWake(mixedCompletion, undefined, {
        onFallback: (fallback) =>
          Effect.sync(() => {
            cleanFallbacks.push(fallback)
          })
      })(leaseWithEvents([event("e-keep", "keep this mail"), event("e-skip", "skip newsletter")]))
    )
    expect(clean.fellBackCount).toBe(0)
    expect(cleanFallbacks).toEqual([])
  })
})

describe("Events handler cooldown and prompt", () => {
  it("coalesces bursty events with a 2-minute cooldown and guides PR CI check noise handling", () => {
    expect(eventsHandler.spec.cooldownMinutes).toBe(2)
    expect(PROMPTS.events).toContain("pull request")
    expect(PROMPTS.events).toContain("no_change")
  })
})
