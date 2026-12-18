import {
  AUTOMATION_EVENT_TYPE,
  TRIGGER_TYPE,
  type EventAutomationTrigger
} from "@arden-hq/protocol/automations"
import {
  SPACE_CHANGE,
  SPACE_EXPECTED,
  SPACE_INSTRUCTIONS_INPUT,
  SPACE_PROACTIVITY
} from "@arden-hq/protocol/spaces"
import { SPACE_TASK_WORK_MODE } from "@arden-hq/protocol/spaces/work"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { createToolset, ToolExecutionError } from "@arden-hq/loop"
import { Effect, Schema } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { describe, expect, it } from "vitest"
import { postPrepHandler } from "../src/automations/handlers/post-prep.js"
import { checkInHandler, makeCheckInRunner } from "../src/automations/handlers/system-handlers.js"
import { renderAutomationJob } from "../src/automations/runner.js"
import type { ChatMessage } from "../src/chat/message.js"
import { boundary, CHAT_BROWSE_SCOPE, VERDICT } from "../src/execution/decide.js"
import { AutomationCatalog } from "../src/persistence/automations/catalog.js"
import { chainMayWake } from "../src/persistence/automations/chain-depth.js"
import { KEPT_EVENTS } from "../src/persistence/automations/event-batch.js"
import {
  CHECK_IN_AUTOMATION_ID,
  EVENTS_AUTOMATION_ID,
  SYSTEM_HANDLER
} from "../src/persistence/automations/model.js"
import { AutomationQueue } from "../src/persistence/automations/queue.js"
import { AutomationTriggers, TRIGGER_FEED_KIND } from "../src/persistence/automations/triggers.js"
import { ChatWriteStore } from "../src/persistence/chat/store.js"
import { PostStore } from "../src/persistence/posts/store.js"
import { SessionStore } from "../src/persistence/sessions/store.js"
import { SpaceStore } from "../src/persistence/spaces/store.js"
import { appendMessagesInTransaction } from "../src/persistence/sqlite/chat-transcript.js"
import { iso } from "../src/runtime/clock.js"
import { admitted, policy } from "./authority-decide-kit.js"
import {
  failing,
  handlersFor,
  screenEvent,
  screenLease,
  screenWith,
  storedScreen
} from "./fixtures/event-screen.js"
import { claimAll, startChat } from "./fixtures/job-runs.js"
import { withTempDatabase } from "./fixtures/temp-database.js"

const TEN_MINUTES_MS = 10 * 60_000

describe("Check-in built-in Automation", () => {
  it("seeds daily 09:00 and owner-only internal triggers and delivers through Space proactivity", async () => {
    await withTempDatabase(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const catalog = yield* AutomationCatalog
        const chatWrite = yield* ChatWriteStore
        const queue = yield* AutomationQueue
        const posts = yield* PostStore
        const spaces = yield* SpaceStore

        yield* catalog.seedSystemAutomations([checkInHandler.spec, postPrepHandler.spec])
        const seeded = yield* catalog.get(CHECK_IN_AUTOMATION_ID)
        expect(seeded).not.toBeNull()
        if (seeded === null) return

        expect(seeded.name).toBe("Check-in")
        expect(seeded.enabled).toBe(true)
        expect(seeded.cooldown).toEqual({ kind: "minutes", minutes: 240 })
        expect(seeded.tool_scope).toBe("read_only")
        expect(seeded.triggers.some((trigger) => trigger.type === TRIGGER_TYPE.time)).toBe(true)

        const eventTriggers = seeded.triggers.filter(
          (trigger): trigger is EventAutomationTrigger => trigger.type === TRIGGER_TYPE.event
        )
        expect(eventTriggers.map((trigger) => trigger.event_type)).toEqual([
          AUTOMATION_EVENT_TYPE.chat_quiet,
          AUTOMATION_EVENT_TYPE.wiki_changed,
          AUTOMATION_EVENT_TYPE.capture_arrived
        ])
        expect(eventTriggers[1]?.run_only_if).toEqual({ kind: "any_event" })

        const prepSpace = yield* spaces.create({
          name: "Grad Applications",
          instructions: { kind: SPACE_INSTRUCTIONS_INPUT.unwritten }
        })
        const notifySpace = yield* spaces.create({
          name: "Reading List",
          instructions: { kind: SPACE_INSTRUCTIONS_INPUT.unwritten }
        })
        yield* spaces.update(notifySpace.space_id, {
          expected: { kind: SPACE_EXPECTED.latest },
          changes: [{ kind: SPACE_CHANGE.proactivity, proactivity: SPACE_PROACTIVITY.notify }]
        })
        const actSpace = yield* spaces.create({
          name: "Ops",
          instructions: { kind: SPACE_INSTRUCTIONS_INPUT.unwritten }
        })
        yield* spaces.update(actSpace.space_id, {
          expected: { kind: SPACE_EXPECTED.latest },
          changes: [{ kind: SPACE_CHANGE.proactivity, proactivity: SPACE_PROACTIVITY.act }]
        })

        const queued = yield* queue.requestRun(CHECK_IN_AUTOMATION_ID)
        expect(queued).toBe(true)

        const claimed = yield* claimAll("check-in-worker", Date.now())
        const lease = claimed[0]
        if (lease === undefined) throw new Error("Expected Check-in manual lease")
        expect(lease.payload.handler).toBe(SYSTEM_HANDLER.checkIn)

        const emptyToolset = createToolset([], {
          toJsonSchema: (schema: Schema.Constraint) => Schema.toJsonSchemaDocument(schema).schema
        })(undefined)
        const tools = checkInHandler.tools?.(emptyToolset, {
          spaces,
          batchItems: [],
          hasNonItemEvents: false
        })
        if (tools === undefined) throw new Error("Expected post_message tool on Check-in")

        const calls = yield* Effect.forEach(
          [
            {
              toolCallId: "prep-grad",
              toolName: "prepare_privately" as const,
              args: {
                space_ref: prepSpace.space_ref,
                title: "Prepare Stanford CS checklist",
                brief: "Collect requirements and draft a checklist.",
                context_note: "Stanford CS closes in 3 days.",
                item_refs: []
              }
            },
            {
              toolCallId: "post-notify",
              toolName: "post_message" as const,
              args: {
                space_ref: notifySpace.space_ref,
                text: "New paper dropped on the reading list."
              }
            }
          ],
          (entry) =>
            Effect.promise(async () => {
              const executed = await tools.execute({
                name: entry.toolName,
                args: entry.args,
                toolCallId: entry.toolCallId
              })
              return {
                toolCallId: entry.toolCallId,
                toolName: entry.toolName,
                content: executed.content
              }
            })
        )

        const thirdRejected = yield* Effect.promise(() =>
          Promise.resolve(
            tools.execute({
              name: "post_message",
              args: {
                space_ref: actSpace.space_ref,
                text: "Third post should be rejected."
              },
              toolCallId: "post-third"
            })
          ).then(
            () => undefined,
            (cause: unknown) => cause
          )
        )
        expect(thirdRejected).toBeInstanceOf(ToolExecutionError)

        const dupTools = checkInHandler.tools?.(emptyToolset, {
          spaces,
          batchItems: [],
          hasNonItemEvents: false
        })
        if (dupTools === undefined) throw new Error("Expected post_message tool on Check-in")
        const actCall = yield* Effect.promise(async () => {
          const executed = await dupTools.execute({
            name: "post_message",
            args: {
              space_ref: actSpace.space_ref,
              text: "DNS renewal is due tomorrow.",
              task: {
                title: "Renew DNS record",
                brief: "Check and complete renewal."
              }
            },
            toolCallId: "post-act"
          })
          return {
            toolCallId: "post-act",
            toolName: "post_message" as const,
            content: executed.content
          }
        })
        const dupRejected = yield* Effect.promise(() =>
          Promise.resolve(
            dupTools.execute({
              name: "post_message",
              args: {
                space_ref: actSpace.space_ref,
                text: "Second post in Ops should be rejected."
              },
              toolCallId: "post-act-dup"
            })
          ).then(
            () => undefined,
            (cause: unknown) => cause
          )
        )
        expect(dupRejected).toBeInstanceOf(ToolExecutionError)

        const concurrentTools = checkInHandler.tools?.(emptyToolset, {
          spaces,
          batchItems: [],
          hasNonItemEvents: false
        })
        if (concurrentTools === undefined) throw new Error("Expected post_message tool on Check-in")
        const concurrentOutcomes = yield* Effect.promise(() =>
          Promise.allSettled([
            concurrentTools.execute({
              name: "post_message",
              args: { space_ref: prepSpace.space_ref, text: "Concurrent 1." },
              toolCallId: "conc-1"
            }),
            concurrentTools.execute({
              name: "post_message",
              args: { space_ref: notifySpace.space_ref, text: "Concurrent 2." },
              toolCallId: "conc-2"
            }),
            concurrentTools.execute({
              name: "post_message",
              args: { space_ref: actSpace.space_ref, text: "Concurrent 3." },
              toolCallId: "conc-3"
            })
          ])
        )
        expect(concurrentOutcomes.filter((o) => o.status === "fulfilled")).toHaveLength(2)
        expect(concurrentOutcomes.filter((o) => o.status === "rejected")).toHaveLength(1)

        const activeSpaces = yield* spaces.list()
        const mainSpace = activeSpaces.find((s) => s.kind === "main")
        if (mainSpace === undefined) throw new Error("Expected Main Space")
        const mainDupTools = checkInHandler.tools?.(emptyToolset, {
          spaces,
          batchItems: [],
          hasNonItemEvents: false
        })
        if (mainDupTools === undefined) throw new Error("Expected post_message tool on Check-in")
        yield* Effect.promise(() =>
          mainDupTools.execute({
            name: "post_message",
            args: { text: "Main post via omitted space_ref." },
            toolCallId: "main-1"
          })
        )
        const mainDupRejected = yield* Effect.promise(() =>
          Promise.resolve(
            mainDupTools.execute({
              name: "post_message",
              args: { space_ref: mainSpace.space_ref, text: "Main post via explicit ref." },
              toolCallId: "main-2"
            })
          ).then(
            () => undefined,
            (cause: unknown) => cause
          )
        )
        expect(mainDupRejected).toBeInstanceOf(ToolExecutionError)

        const at = iso(Date.now())
        const runCheckInWith = (
          activeLease: typeof lease,
          toolCalls: ReadonlyArray<{
            readonly toolCallId: string
            readonly toolName: string
            readonly content: string
          }>
        ) =>
          Effect.gen(function* () {
            const startAutomation: ChatMessage["Service"]["startAutomation"] = (input) =>
              Effect.gen(function* () {
                const started = yield* startChat(input.sessionId, input.clientId, {
                  automation: {
                    automationId: input.automation.automationId,
                    attemptId: input.automation.attemptId,
                    lease: input.lease
                  }
                })
                for (const call of toolCalls) {
                  yield* sql`INSERT INTO tool_calls (run_id, session_id, tool_call_id, tool_name,
                      arguments_json, changes_state, status, result_json, started_at, ended_at)
                    VALUES (${started.runId}, ${input.sessionId}, ${call.toolCallId}, ${call.toolName},
                      '{}', 0, 'completed',
                      ${JSON.stringify({ content: call.content, preview: "Message ready", is_error: false })},
                      ${at}, ${at})`
                }
                yield* chatWrite.finish({
                  runId: started.runId,
                  messages: [
                    ...started.activeMessages,
                    {
                      message_id: `${input.clientId}-answer`,
                      role: ROLE.assistant,
                      content: "Posted check-in updates.",
                      created_at: at
                    }
                  ]
                })
                return {
                  sessionId: input.sessionId,
                  runId: started.runId,
                  clientId: input.clientId,
                  status: "running" as const
                }
              })

            const runner = makeCheckInRunner({
              chat: { startAutomation },
              queue,
              posts,
              awaitRun: (runId) =>
                queue.observeChatRun(runId).pipe(
                  Effect.map((observed) => {
                    if (
                      observed === null ||
                      observed.status === "running" ||
                      observed.status === "paused"
                    )
                      throw new Error("Expected terminal run")
                    return observed
                  })
                )
            })
            return yield* runner(renderAutomationJob(activeLease))
          })

        const overBudgetOutcome = yield* runCheckInWith(lease, [...calls, actCall])
        expect(overBudgetOutcome.outcome).toBe("failed")
        yield* Effect.promise(() =>
          queue.jobs.complete({
            ...lease,
            completedAt: lease.expiresAt - 1_000,
            result: overBudgetOutcome
          })
        )

        yield* queue.requestRun(CHECK_IN_AUTOMATION_ID)
        const [validLease] = yield* Effect.promise(() =>
          queue.jobs.claim({ now: Date.now() + 90_000, limit: 1, leaseDurationMs: 60_000 })
        )
        if (validLease === undefined) throw new Error("Expected Check-in lease for 2-action run")
        const outcome = yield* runCheckInWith(validLease, calls)
        expect(outcome.status).toBe("ended")
        expect(outcome.outcome).toBe("finished")
        yield* Effect.promise(() =>
          queue.jobs.complete({
            ...validLease,
            completedAt: validLease.expiresAt - 1_000,
            result: outcome
          })
        )

        yield* queue.requestRun(CHECK_IN_AUTOMATION_ID)
        const [actLease] = yield* Effect.promise(() =>
          queue.jobs.claim({ now: Date.now() + 120_000, limit: 1, leaseDurationMs: 60_000 })
        )
        if (actLease === undefined) throw new Error("Expected second Check-in lease")
        const actOutcome = yield* runCheckInWith(actLease, [actCall])
        expect(actOutcome.status).toBe("ended")
        expect(actOutcome.outcome).toBe("finished")

        const pending = yield* posts.pendingDeliveries()
        expect(pending).toHaveLength(2)
        for (const deliveryId of pending) {
          expect(yield* posts.deliver(deliveryId)).toBe(true)
        }

        const prepTasks = yield* sql<{ readonly item_id: string }>`
          SELECT item_id FROM space_tasks WHERE space_id = ${prepSpace.space_id}`
        expect(prepTasks).toEqual([])

        const prepRows = yield* sql<{ readonly title: string; readonly status: string }>`
          SELECT title, status FROM post_preps WHERE space_id = ${prepSpace.space_id}`
        expect(prepRows).toEqual([{ title: "Prepare Stanford CS checklist", status: "pending" }])

        const notifyTasks = yield* sql<{ readonly item_id: string }>`
          SELECT item_id FROM space_tasks WHERE space_id = ${notifySpace.space_id}`
        expect(notifyTasks).toEqual([])

        const notifyPreps = yield* sql<{ readonly prep_id: string }>`
          SELECT prep_id FROM post_preps WHERE space_id = ${notifySpace.space_id}`
        expect(notifyPreps).toEqual([])

        const actTasks = yield* sql<{
          readonly work_mode: string
          readonly token_budget: number | null
        }>`SELECT work_mode, token_budget FROM space_tasks WHERE space_id = ${actSpace.space_id}`
        expect(actTasks).toEqual([{ work_mode: SPACE_TASK_WORK_MODE.full, token_budget: null }])
      })
    )
  })

  it("supports silent no_change on a daily or manual Check-in run", async () => {
    await withTempDatabase(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const catalog = yield* AutomationCatalog
        const chatWrite = yield* ChatWriteStore
        const queue = yield* AutomationQueue
        const posts = yield* PostStore

        yield* catalog.seedSystemAutomations([checkInHandler.spec, postPrepHandler.spec])
        yield* queue.requestRun(CHECK_IN_AUTOMATION_ID)

        const claimed = yield* claimAll("check-in-silent", Date.now())
        const lease = claimed[0]
        if (lease === undefined) throw new Error("Expected Check-in lease")

        const at = iso(Date.now())
        const startAutomation: ChatMessage["Service"]["startAutomation"] = (input) =>
          Effect.gen(function* () {
            const started = yield* startChat(input.sessionId, input.clientId, {
              automation: {
                automationId: input.automation.automationId,
                attemptId: input.automation.attemptId,
                lease: input.lease
              }
            })
            yield* chatWrite.finish({
              runId: started.runId,
              messages: [
                ...started.activeMessages,
                {
                  message_id: `${input.clientId}-answer`,
                  role: ROLE.assistant,
                  content: "Nothing concrete to move today.",
                  created_at: at
                }
              ]
            })
            return {
              sessionId: input.sessionId,
              runId: started.runId,
              clientId: input.clientId,
              status: "running" as const
            }
          })

        const runner = makeCheckInRunner({
          chat: { startAutomation },
          queue,
          posts,
          awaitRun: () =>
            Effect.succeed({
              status: "completed" as const,
              result: null,
              error: null,
              errorCode: null,
              wrote: false,
              noChange: "Nothing concrete to move today.",
              blocked: null
            })
        })

        const outcome = yield* runner(renderAutomationJob(lease))
        expect(outcome.status).toBe("ended")
        expect(outcome.outcome).toBe("no_change")
        expect(yield* sql`SELECT delivery_id FROM automation_deliveries`).toEqual([])
      })
    )
  })
})

describe("Internal-trigger safety guards", () => {
  it("records a skipped Check-in when every event fails screening, including the overflow", async () => {
    await withTempDatabase(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const catalog = yield* AutomationCatalog
        const queue = yield* AutomationQueue
        const triggers = yield* AutomationTriggers
        yield* catalog.seedSystemAutomations([checkInHandler.spec])
        yield* triggers.publishSourceEvents({
          eventType: AUTOMATION_EVENT_TYPE.capture_arrived,
          source: "check-in-overflow",
          cursor: "1",
          events: Array.from({ length: KEPT_EVENTS + 1 }, (_, index) => ({
            eventType: AUTOMATION_EVENT_TYPE.capture_arrived,
            eventKey: `capture-${index}`,
            producedBy: null,
            chainDepth: 0,
            context: { title: `Capture ${index}` }
          }))
        })
        const leases = yield* claimAll("check-in-overflow")
        const lease = leases.find(({ payload }) => payload.occurrence === "event")
        if (lease === undefined) return yield* Effect.die("Missing the Check-in event lease")
        yield* sql`UPDATE automation_event_queue
          SET context = json_set(context, '$.event_batch.unchecked', 1) WHERE id = ${Number(lease.id)}`
        const unchecked = yield* storedScreen(failing("Helper offline"), lease).pipe(Effect.result)
        expect(unchecked).toMatchObject({ _tag: "Failure", failure: { reason: "invalid" } })
        yield* sql`UPDATE automation_event_queue
          SET context = json_remove(context, '$.event_batch.unchecked') WHERE id = ${Number(lease.id)}`
        const result = yield* storedScreen(failing("Helper offline"), lease)
        if (result?.screen === undefined) return yield* Effect.die("Missing the Check-in verdict")
        expect(result.failed).toHaveLength(KEPT_EVENTS + 1)
        expect(result.screen.passed).toEqual([])
        expect(result.screen.skipped).toHaveLength(KEPT_EVENTS + 1)
        const expired = yield* queue
          .recordEventScreen({
            lease,
            screen: result.screen,
            now: lease.expiresAt
          })
          .pipe(Effect.exit)
        expect(expired._tag).toBe("Failure")
        const outcome = yield* queue.recordEventScreen({
          lease,
          screen: result.screen,
          now: lease.leasedAt + 1
        })
        expect(outcome.kind).toBe("skip")
      })
    )
  })

  it("fails closed for Check-in condition errors while keeping Events fail-open", async () => {
    const helperOffline = failing("Helper offline")
    const screenFor = (handler: "events" | "check_in", key: string, prompt: string) =>
      Effect.runPromise(
        screenWith(
          handlersFor({
            handler: undefined,
            sessionId: null,
            events: [
              screenEvent(key, { prompt, conditions: ["A concrete unaddressed follow-up."] })
            ],
            passThrough: [],
            overflow: "unchecked"
          }),
          helperOffline
        )(screenLease(handler))
      )

    const checkIn = await screenFor("check_in", "c1", "Quick hello chat")
    expect(checkIn?.failed).toEqual(["c1"])
    expect(checkIn?.screen?.passed).toEqual([])
    expect(checkIn?.screen?.skipped.map((entry) => entry.key)).toEqual(["c1"])

    const events = await screenFor("events", "e1", "Urgent email")
    expect(events?.failed).toEqual(["e1"])
    expect(events?.screen).toBeUndefined()
  })

  it("excludes Space post messages from chat.quiet while arming on real user replies", async () => {
    await withTempDatabase(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const catalog = yield* AutomationCatalog
        const triggers = yield* AutomationTriggers
        const sessions = yield* SessionStore

        yield* catalog.seedSystemAutomations([checkInHandler.spec, postPrepHandler.spec])
        const chat = yield* sessions.create({ name: "Space chat" })
        const t0 = Date.parse("2026-12-05T10:00:00.000Z")

        yield* appendMessagesInTransaction(
          sql,
          chat.sessionId,
          [
            {
              message_id: "post-1",
              role: ROLE.assistant,
              content: "Stanford CS closes in 3 days.",
              created_at: iso(t0),
              post: { automation_id: CHECK_IN_AUTOMATION_ID, run_id: "run-post-1" }
            }
          ],
          iso(t0),
          "post",
          "post-1"
        )

        const cursor = yield* triggers.triggerCursor()
        let seq = cursor.head
        const nextSeq = () => {
          seq += 1
          return seq
        }

        yield* triggers.applyTriggerFeedRecord({
          sequence: nextSeq(),
          atMs: t0,
          kind: TRIGGER_FEED_KIND.activity,
          sessionId: chat.sessionId,
          journal: undefined
        })

        const afterPostOnly = yield* sql<{ readonly id: number }>`
          SELECT id FROM automation_event_queue
          WHERE task_id = ${CHECK_IN_AUTOMATION_ID} AND source = 'event'`
        expect(afterPostOnly).toEqual([])

        const t1 = t0 + 60_000
        yield* appendMessagesInTransaction(
          sql,
          chat.sessionId,
          [
            {
              message_id: "user-1",
              client_id: "u1",
              role: ROLE.user,
              content: "Can you check the ICME deadline too?",
              created_at: iso(t1)
            }
          ],
          iso(t1),
          "start",
          "user-1"
        )
        yield* triggers.applyTriggerFeedRecord({
          sequence: nextSeq(),
          atMs: t1,
          kind: TRIGGER_FEED_KIND.inputCommitted,
          sessionId: chat.sessionId,
          journal: undefined
        })

        const afterUserReply = yield* sql<{ readonly id: number }>`
          SELECT id FROM automation_event_queue
          WHERE task_id = ${CHECK_IN_AUTOMATION_ID} AND source = 'event'`
        expect(afterUserReply).toHaveLength(1)

        const claimed = yield* claimAll("quiet-worker", t1 + TEN_MINUTES_MS + 1_000)
        expect(claimed.some((job) => job.payload.automationId === CHECK_IN_AUTOMATION_ID)).toBe(
          true
        )

        const t2 = t1 + TEN_MINUTES_MS + 60_000
        yield* appendMessagesInTransaction(
          sql,
          chat.sessionId,
          [
            {
              message_id: "post-2",
              role: ROLE.assistant,
              content: "Follow-up post from Events.",
              created_at: iso(t2),
              post: { automation_id: EVENTS_AUTOMATION_ID, run_id: "run-post-2" }
            }
          ],
          iso(t2),
          "post",
          "post-2"
        )
        yield* triggers.applyTriggerFeedRecord({
          sequence: nextSeq(),
          atMs: t2,
          kind: TRIGGER_FEED_KIND.activity,
          sessionId: chat.sessionId,
          journal: undefined
        })

        const afterFollowUpPost = yield* sql<{ readonly id: number }>`
          SELECT id FROM automation_event_queue
          WHERE task_id = ${CHECK_IN_AUTOMATION_ID} AND source = 'event' AND claimed_at IS NULL`
        expect(afterFollowUpPost).toEqual([])
      })
    )
  })

  it("blocks automation-produced and chained wiki.changed events from waking Check-in while allowing direct user edits", async () => {
    expect(chainMayWake(0, "system", SYSTEM_HANDLER.checkIn, null)).toBe(true)
    expect(chainMayWake(0, "system", SYSTEM_HANDLER.checkIn, "builtin-memory-capture")).toBe(false)
    expect(chainMayWake(1, "system", SYSTEM_HANDLER.checkIn, null)).toBe(false)
    expect(
      chainMayWake(1, "system", SYSTEM_HANDLER.wikiMaintenance, "builtin-memory-capture")
    ).toBe(true)

    const checkInAuthority = admitted({
      context: {
        origin: { kind: "automation", automation_id: CHECK_IN_AUTOMATION_ID, occurrence_id: "o1" },
        task: null
      },
      originOwner: {
        kind: "automation",
        key: CHECK_IN_AUTOMATION_ID,
        purpose: "system",
        handler: SYSTEM_HANDLER.checkIn
      },
      policy: { ...policy, space: null }
    })
    expect(
      boundary(checkInAuthority, { kind: "chat_browse", scope: CHAT_BROWSE_SCOPE.allSpaces }).kind
    ).toBe(VERDICT.allow)

    await withTempDatabase(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const catalog = yield* AutomationCatalog
        const triggers = yield* AutomationTriggers

        yield* catalog.seedSystemAutomations([checkInHandler.spec, postPrepHandler.spec])

        yield* triggers.dispatchEvent({
          eventType: AUTOMATION_EVENT_TYPE.wiki_changed,
          eventKey: "rev-auto-1",
          producedBy: "builtin-memory-capture",
          chainDepth: 1,
          context: {
            change: {
              paths: ["spaces/us/README.md"],
              page_count: 1,
              saved_at: "2026-12-05T10:00:00.000Z",
              source: "automation",
              has_space_page: true
            }
          }
        })

        yield* triggers.dispatchEvent({
          eventType: AUTOMATION_EVENT_TYPE.wiki_changed,
          eventKey: "rev-chained-user",
          producedBy: "other-automation",
          chainDepth: 1,
          context: {
            change: {
              paths: ["spaces/us/README.md"],
              page_count: 1,
              saved_at: "2026-12-05T10:01:00.000Z",
              source: "user",
              has_space_page: true
            }
          }
        })

        const afterBlocked = yield* sql<{ readonly id: number }>`
          SELECT id FROM automation_event_queue WHERE task_id = ${CHECK_IN_AUTOMATION_ID}`
        expect(afterBlocked).toEqual([])

        yield* triggers.dispatchEvent({
          eventType: AUTOMATION_EVENT_TYPE.wiki_changed,
          eventKey: "rev-user-direct",
          producedBy: null,
          chainDepth: 0,
          context: {
            change: {
              paths: ["spaces/us/README.md"],
              page_count: 1,
              saved_at: "2026-12-05T10:02:00.000Z",
              source: "user",
              has_space_page: true
            }
          }
        })

        const afterUserEdit = yield* sql<{ readonly event_key: string }>`
          SELECT event_key FROM automation_event_queue WHERE task_id = ${CHECK_IN_AUTOMATION_ID}`
        expect(afterUserEdit).toEqual([{ event_key: "wiki.changed:rev-user-direct" }])
      })
    )
  })
})
