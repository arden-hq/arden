import {
  AutomationTriggerSchema,
  AutomationTriggerSpecInputSchema,
  MAX_EVENT_LEAD_MINUTES,
  type EventAutomationTrigger
} from "@arden-hq/protocol/automations"
import type { GoogleAccount } from "@arden-hq/protocol/google"
import { Effect, Layer, Schema } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { describe, expect, it } from "vitest"
import {
  calendarEndedEventProducer,
  calendarEventProducer
} from "../src/automations/producers/calendar.js"
import { GoogleConnections } from "../src/google/service.js"
import { AutomationCatalog } from "../src/persistence/automations/catalog.js"
import { renderEvent } from "../src/persistence/automations/event-text.js"
import { AutomationId } from "../src/persistence/automations/model.js"
import { AutomationQueue } from "../src/persistence/automations/queue.js"
import { AutomationTriggers } from "../src/persistence/automations/triggers.js"
import { threadTaken } from "../src/persistence/sqlite/permissions.js"
import { SpaceStore } from "../src/persistence/spaces/store.js"
import { ToolEventTriggerSchema } from "../src/tools/automation-tool-schema.js"
import { changes, newAutomation } from "./fixtures/automation-input.js"
import { claimAll } from "./fixtures/job-runs.js"
import { withTempDatabase } from "./fixtures/temp-database.js"

const account: GoogleAccount = {
  id: "acct-1",
  email: "me@example.com",
  authorizations: [{ service: "calendar", scopes: [], status: "ready" }]
}

const makeGoogleLayer = (items: ReadonlyArray<unknown>) =>
  Layer.succeed(GoogleConnections, {
    cancelOAuth: () => Effect.die("unused"),
    prepareClientReplacement: () => Effect.die("unused"),
    configureClient: () => Effect.die("unused"),
    list: () => Effect.succeed({ oauthConfigured: true, pendingOAuth: [], accounts: [account] }),
    accounts: () => [account],
    startOAuth: () => Effect.die("unused"),
    startGrantOAuth: () => Effect.die("unused"),
    disconnect: () => Effect.die("unused"),
    accessToken: () => Effect.die("unused"),
    verify: () => Effect.die("unused"),
    request: () => Effect.succeed({ account, value: { items } }),
    close: () => Promise.resolve()
  } satisfies GoogleConnections["Service"])

const approachingTrigger = (
  lead: { readonly kind: "default" } | { readonly kind: "minutes"; readonly minutes: number }
) => ({
  type: "event" as const,
  event_type: "event_approaching" as const,
  lead,
  run_only_if: { kind: "any_event" as const },
  condition: { kind: "none" as const }
})

describe("calendar event_approaching triggers and schemas", () => {
  it("caps lead_minutes at 10080 (7 days) at both protocol and tool schema boundaries", () => {
    const valid = approachingTrigger({ kind: "minutes", minutes: MAX_EVENT_LEAD_MINUTES })
    const tooLarge = approachingTrigger({ kind: "minutes", minutes: MAX_EVENT_LEAD_MINUTES + 1 })
    expect(Schema.decodeUnknownSync(AutomationTriggerSpecInputSchema)(valid)).toEqual(valid)
    expect(() => Schema.decodeUnknownSync(AutomationTriggerSpecInputSchema)(tooLarge)).toThrow()
    expect(
      Schema.decodeUnknownSync(ToolEventTriggerSchema)({
        type: "event",
        event_type: "event_approaching",
        lead_minutes: MAX_EVENT_LEAD_MINUTES
      })
    ).toMatchObject({ lead_minutes: MAX_EVENT_LEAD_MINUTES })
    expect(() =>
      Schema.decodeUnknownSync(ToolEventTriggerSchema)({
        type: "event",
        event_type: "event_approaching",
        lead_minutes: MAX_EVENT_LEAD_MINUTES + 1
      })
    ).toThrow()
  })

  it("default lead checks <= 60m and does not fire early at another automation's max lead", async () => {
    await withTempDatabase(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const catalog = yield* AutomationCatalog
        const triggers = yield* AutomationTriggers
        const defaultAuto = yield* catalog.create(
          newAutomation({
            name: "Default lead",
            prompt: "Prep 60m before",
            history: "fresh",
            triggers: [approachingTrigger({ kind: "default" })],
            idempotency_key: crypto.randomUUID()
          }),
          "owner"
        )
        const earlyAuto = yield* catalog.create(
          newAutomation({
            name: "Early lead",
            prompt: "Prep 180m before",
            history: "fresh",
            triggers: [approachingTrigger({ kind: "minutes", minutes: 180 })],
            idempotency_key: crypto.randomUUID()
          }),
          "owner"
        )
        const listening = (yield* triggers.listeningEventTriggers()).filter(
          (t): t is EventAutomationTrigger => t.event_type === "event_approaching"
        )
        const [first, ...rest] = listening
        if (first === undefined) return yield* Effect.die("expected approaching triggers")
        const now = Date.now()
        const start90m = new Date(now + 90 * 60_000).toISOString()
        const end120m = new Date(now + 120 * 60_000).toISOString()
        const poll =
          calendarEventProducer.source.kind === "on_demand"
            ? calendarEventProducer.source.poll([first, ...rest])
            : Effect.die("not on_demand")
        yield* poll.pipe(
          Effect.provide(
            makeGoogleLayer([
              {
                id: "ev-90m",
                summary: "Quarterly Review",
                description: "Bring Q3 deck",
                location: "Boardroom",
                htmlLink: "https://calendar.google.com/event?eid=q3",
                conferenceData: {
                  entryPoints: [
                    { entryPointType: "video", uri: "https://meet.google.com/q3-review" }
                  ]
                },
                attachments: [
                  {
                    fileUrl: "https://docs.google.com/presentation/d/q3",
                    title: "Q3 Deck",
                    mimeType: "application/vnd.google-apps.presentation"
                  }
                ],
                start: { dateTime: start90m },
                end: { dateTime: end120m },
                organizer: { email: "vp@example.com" }
              }
            ])
          )
        )
        const queued = yield* sql<{ readonly task_id: string; readonly context: string }>`
          SELECT task_id, context FROM automation_event_queue ORDER BY id`
        expect(queued.map((row) => row.task_id)).toEqual([earlyAuto.task_id])
        expect(queued.map((row) => row.task_id)).not.toContain(defaultAuto.task_id)
        const snapshot = JSON.parse(queued[0]?.context ?? "{}").trigger_context_snapshot
        expect(snapshot.context.event).toMatchObject({
          summary: "Quarterly Review",
          description: "Bring Q3 deck",
          meeting_link: "https://meet.google.com/q3-review",
          html_link: "https://calendar.google.com/event?eid=q3",
          end: end120m,
          attachments: [
            {
              title: "Q3 Deck",
              url: "https://docs.google.com/presentation/d/q3",
              mime_type: "application/vnd.google-apps.presentation"
            }
          ]
        })
        const rendered = renderEvent(
          {
            event_type: "event_approaching",
            event_key: snapshot.event_key,
            queued_at: snapshot.queued_at,
            produced_by: null,
            context: snapshot.context
          },
          now
        )
        expect(rendered).toContain("Meeting link: https://meet.google.com/q3-review")
        expect(rendered).toContain("Calendar link: https://calendar.google.com/event?eid=q3")
        expect(rendered).toContain("Description: Bring Q3 deck")
        expect(rendered).toContain("Q3 Deck (https://docs.google.com/presentation/d/q3)")
      })
    )
  })

  it("lead_minutes: 0 fires timed events right before start even when it is the only trigger", async () => {
    await withTempDatabase(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const catalog = yield* AutomationCatalog
        const triggers = yield* AutomationTriggers
        const onStart = yield* catalog.create(
          newAutomation({
            name: "On start",
            prompt: "Join the call",
            history: "fresh",
            triggers: [approachingTrigger({ kind: "minutes", minutes: 0 })],
            idempotency_key: crypto.randomUUID()
          }),
          "owner"
        )
        const listening = (yield* triggers.listeningEventTriggers()).filter(
          (t): t is EventAutomationTrigger => t.event_type === "event_approaching"
        )
        const [first, ...rest] = listening
        if (first === undefined) return yield* Effect.die("expected approaching trigger")
        const now = Date.now()
        const startIn30s = new Date(now + 30_000).toISOString()
        const poll =
          calendarEventProducer.source.kind === "on_demand"
            ? calendarEventProducer.source.poll([first, ...rest])
            : Effect.die("not on_demand")
        yield* poll.pipe(
          Effect.provide(
            makeGoogleLayer([
              {
                id: "ev-now",
                summary: "Standup",
                hangoutLink: "https://meet.google.com/standup",
                start: { dateTime: startIn30s },
                end: { dateTime: new Date(now + 15 * 60_000).toISOString() }
              }
            ])
          )
        )
        const queued = yield* sql<{ readonly task_id: string; readonly minutes_until: number }>`
          SELECT task_id,
            json_extract(context, '$.trigger_context_snapshot.context.event.minutes_until') AS minutes_until
          FROM automation_event_queue`
        expect(queued).toEqual([{ task_id: onStart.task_id, minutes_until: 0 }])
      })
    )
  })

  it("event_ended also decodes and passes description, meeting_link, html_link, and attachments", async () => {
    await withTempDatabase(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const catalog = yield* AutomationCatalog
        const auto = yield* catalog.create(
          newAutomation({
            name: "After meeting",
            prompt: "Follow up",
            history: "fresh",
            triggers: [
              {
                type: "event",
                event_type: "event_ended",
                run_only_if: { kind: "any_event" },
                condition: { kind: "none" }
              }
            ],
            idempotency_key: crypto.randomUUID()
          }),
          "owner"
        )
        const now = Date.now()
        const poll =
          calendarEndedEventProducer.source.kind === "on_demand"
            ? calendarEndedEventProducer.source.poll([
                {
                  id: "t1",
                  type: "event",
                  event_type: "event_ended",
                  run_only_if: { kind: "any_event" },
                  condition: { kind: "none" }
                }
              ])
            : Effect.die("not on_demand")
        yield* poll.pipe(
          Effect.provide(
            makeGoogleLayer([
              {
                id: "ev-ended",
                summary: "1:1",
                description: "Notes agenda",
                hangoutLink: "https://meet.google.com/one-on-one",
                htmlLink: "https://calendar.google.com/event?eid=1on1",
                attachments: [{ fileUrl: "https://docs.google.com/doc/1", title: "1:1 Notes" }],
                start: { dateTime: new Date(now - 40 * 60_000).toISOString() },
                end: { dateTime: new Date(now - 5 * 60_000).toISOString() }
              }
            ])
          )
        )
        const [row] = yield* sql<{ readonly task_id: string; readonly context: string }>`
          SELECT task_id, context FROM automation_event_queue`
        expect(row?.task_id).toBe(auto.task_id)
        expect(
          JSON.parse(row?.context ?? "{}").trigger_context_snapshot.context.event
        ).toMatchObject({
          description: "Notes agenda",
          meeting_link: "https://meet.google.com/one-on-one",
          html_link: "https://calendar.google.com/event?eid=1on1",
          attachments: [{ title: "1:1 Notes", url: "https://docs.google.com/doc/1" }]
        })
      })
    )
  })

  it("prunes stale event_approaching rows before claim once their start time has passed", async () => {
    await withTempDatabase(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const catalog = yield* AutomationCatalog
        const triggers = yield* AutomationTriggers
        const auto = yield* catalog.create(
          newAutomation({
            name: "Meeting prep",
            prompt: "Prep",
            history: "fresh",
            triggers: [approachingTrigger({ kind: "minutes", minutes: 60 })],
            idempotency_key: crypto.randomUUID()
          }),
          "owner"
        )
        const claimAt = Date.parse("2026-11-20T10:15:00.000Z")
        const pastStart = "2026-11-20T10:00:00.000Z"
        const futureStart = "2026-11-20T10:45:00.000Z"
        yield* triggers.dispatchEvent({
          eventType: "event_approaching",
          eventKey: "acct-1:past-ev",
          producedBy: null,
          chainDepth: 0,
          context: {
            event: {
              event_id: "past-ev",
              account: "me@example.com",
              summary: "Already Started",
              start: pastStart,
              minutes_until: 5
            }
          }
        })
        yield* triggers.dispatchEvent({
          eventType: "event_approaching",
          eventKey: "acct-1:future-ev",
          producedBy: null,
          chainDepth: 0,
          context: {
            event: {
              event_id: "future-ev",
              account: "me@example.com",
              summary: "Still Upcoming",
              start: futureStart,
              minutes_until: 30
            }
          }
        })
        expect(
          yield* sql`SELECT id FROM automation_event_queue WHERE task_id = ${auto.task_id}`
        ).toHaveLength(2)
        const claimed = yield* claimAll("prune-worker", claimAt)
        expect(claimed).toHaveLength(1)
        const text =
          claimed[0]?.payload.prompt.kind === "text"
            ? (claimed[0].payload.prompt.triggerContext ?? "")
            : ""
        expect(text).toContain("Still Upcoming")
        expect(text).not.toContain("Already Started")
      })
    )
  })

  it("keeps legacy persisted lead_minutes > 10080 decodable and repairable while clamping reads and capping new inputs", async () => {
    const legacyStored = { id: "t1", ...approachingTrigger({ kind: "minutes", minutes: 14_400 }) }
    expect(Schema.decodeUnknownSync(AutomationTriggerSchema)(legacyStored)).toEqual(legacyStored)
    await withTempDatabase(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const catalog = yield* AutomationCatalog
        const auto = yield* catalog.create(
          newAutomation({
            name: "Legacy calendar prep",
            prompt: "Prep early",
            history: "fresh",
            triggers: [approachingTrigger({ kind: "minutes", minutes: 60 })],
            idempotency_key: crypto.randomUUID()
          }),
          "owner"
        )
        yield* sql`UPDATE scheduled_tasks
          SET triggers = json_set(triggers, '$[0].lead.minutes', 14400)
          WHERE task_id = ${auto.task_id}`
        const autoId = AutomationId.make(auto.task_id)
        const loaded = yield* catalog.get(autoId)
        expect(loaded?.triggers).toMatchObject([
          { event_type: "event_approaching", lead: { kind: "minutes", minutes: 14_400 } }
        ])
        const renamed = yield* catalog.update(
          autoId,
          changes({ kind: "name", name: "Renamed legacy prep" }),
          "owner"
        )
        expect(renamed?.name).toBe("Renamed legacy prep")
        const [trigger] = loaded?.triggers ?? []
        if (trigger === undefined || trigger.type !== "event")
          return yield* Effect.die("expected event trigger")
        const accepts = calendarEventProducer.accepts
        expect(
          accepts?.(trigger, {
            eventType: "event_approaching",
            eventKey: "k1",
            producedBy: null,
            chainDepth: 0,
            context: { event: { minutes_until: MAX_EVENT_LEAD_MINUTES } }
          })
        ).toBe(true)
        expect(
          accepts?.(trigger, {
            eventType: "event_approaching",
            eventKey: "k2",
            producedBy: null,
            chainDepth: 0,
            context: { event: { minutes_until: MAX_EVENT_LEAD_MINUTES + 1 } }
          })
        ).toBe(false)
      })
    )
  })

  it("settles deferred and coalesced event_approaching occurrences as no_change once their start time expires", async () => {
    await withTempDatabase(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const catalog = yield* AutomationCatalog
        const queue = yield* AutomationQueue
        const triggers = yield* AutomationTriggers
        const auto = yield* catalog.create(
          newAutomation({
            name: "Deferred meeting prep",
            prompt: "Prep",
            history: "fresh",
            triggers: [approachingTrigger({ kind: "minutes", minutes: 60 })],
            idempotency_key: crypto.randomUUID()
          }),
          "owner"
        )
        const startAt = "2026-11-20T10:00:00.000Z"
        const beforeStart = Date.parse("2026-11-20T09:50:00.000Z")
        const afterStart = Date.parse("2026-11-20T10:05:00.000Z")
        yield* triggers.dispatchEvent({
          eventType: "event_approaching",
          eventKey: "acct-1:deferred-ev",
          producedBy: null,
          chainDepth: 0,
          context: {
            event: {
              event_id: "deferred-ev",
              account: "me@example.com",
              summary: "Deferred Standup",
              start: startAt,
              minutes_until: 10
            }
          }
        })
        const [lease] = yield* claimAll("first-claim", beforeStart)
        if (lease === undefined) return yield* Effect.die("expected initial lease")
        yield* Effect.promise(async () =>
          Promise.resolve(
            queue.jobs.complete({
              ...lease,
              completedAt: beforeStart + 1_000,
              result: {
                status: "deferred",
                cause: "session_busy",
                reason: "Chat busy",
                retryAt: beforeStart + 10_000,
                sessionId: lease.payload.sessionId
              }
            })
          )
        )
        const reclaimedAfterStart = yield* claimAll("after-start", afterStart)
        expect(reclaimedAfterStart).toEqual([])
        expect(
          yield* sql`SELECT id FROM automation_event_queue WHERE task_id = ${auto.task_id}`
        ).toEqual([])
        expect(
          yield* sql<{ readonly outcome: string | null; readonly chat_run_id: string | null }>`
            SELECT outcome, chat_run_id FROM automation_runs WHERE task_id = ${auto.task_id}`
        ).toEqual([{ outcome: "no_change", chat_run_id: null }])
      })
    )
  })
})

describe("threadTaken status semantics", () => {
  it("blocks only for unfinished Tasks (open/deferred) and active/rejected proposals", async () => {
    await withTempDatabase(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const spaces = yield* SpaceStore
        const space = yield* spaces.create({ name: "Ops", instructions: { kind: "unwritten" } })
        const at = "2026-11-20T00:00:00.000Z"
        const check = (itemId: string) =>
          threadTaken(sql, { itemIds: [itemId], exceptProposal: undefined })
        const seedThread = (itemId: string, threadKey: string) =>
          sql`INSERT INTO connection_item_threads (item_id, source, account, thread_key)
            VALUES (${itemId}, 'gmail', 'me@example.com', ${threadKey})`

        for (const [status, expected] of [
          ["open", true],
          ["deferred", true],
          ["done", false],
          ["cancelled", false]
        ] as const) {
          const itemId = `item-task-${status}`
          const taskId = `task-${status}`
          yield* seedThread(itemId, `thread-task-${status}`)
          yield* sql`INSERT INTO space_tasks (item_id, space_id, stable_key, task_ref, text, status, owner, created_at, updated_at)
            VALUES (${taskId}, ${space.space_id}, ${taskId}, ${taskId}, ${`Task ${status}`}, ${status}, 'worker', ${at}, ${at})`
          yield* sql`INSERT INTO space_task_sources (item_id, source_key, source, created_at)
            VALUES (${taskId}, ${`connection_item:${itemId}`}, ${JSON.stringify({ kind: "connection_item", item_id: itemId, revision: itemId })}, ${at})`
          expect(yield* check(itemId)).toBe(expected)
        }

        for (const [status, expected, settlementClientId, decision, settledAt, retirement] of [
          ["held", true, null, null, null, null],
          ["offered", true, null, null, null, null],
          ["rejected", true, "reject-client", "reject", at, null],
          ["accepted", false, "accept-client", "accept", at, null],
          ["expired", false, null, null, at, null],
          ["retired", false, null, null, at, '{"reason":"done"}']
        ] as const) {
          const itemId = `item-prop-${status}`
          const propId = `prop-${status}`
          yield* seedThread(itemId, `thread-prop-${status}`)
          yield* sql`INSERT INTO task_proposals (
              proposal_id, place, space_id, dedupe_key, stable_key, text, owner,
              capture_json, sources_json, evidence_revision_key, candidate_hash,
              seq, status, revision, settlement_client_id, settlement_decision,
              settled_at, retirement_json, created_at, updated_at
            ) VALUES (
              ${propId}, 'space', ${space.space_id}, ${propId}, ${propId}, ${`Offer ${status}`}, 'worker',
              '{"basis":"inferred","reason":"Test offer."}',
              ${JSON.stringify([{ kind: "connection_item", item_id: itemId, revision: itemId }])},
              ${propId}, ${propId},
              1, ${status}, 1, ${settlementClientId}, ${decision},
              ${settledAt}, ${retirement}, ${at}, ${at}
            )`
          expect(yield* check(itemId)).toBe(expected)
        }
      })
    )
  })
})
