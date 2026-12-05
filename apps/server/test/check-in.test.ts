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
import { checkInHandler, makeCheckInRunner } from "../src/automations/handlers/system-handlers.js"
import { renderAutomationJob } from "../src/automations/runner.js"
import { screenEventWake, type PrefilterFallback } from "../src/automations/runtime.js"
import type { ChatMessage } from "../src/chat/message.js"
import { boundary, CHAT_BROWSE_SCOPE, VERDICT } from "../src/execution/decide.js"
import { StructuredCompletionError } from "../src/models/structured-completion.js"
import { AutomationCatalog } from "../src/persistence/automations/catalog.js"
import { chainMayWake } from "../src/persistence/automations/chain-depth.js"
import {
  AutomationId,
  CHECK_IN_AUTOMATION_ID,
  EVENTS_AUTOMATION_ID,
  SYSTEM_HANDLER
} from "../src/persistence/automations/model.js"
import { AutomationQueue } from "../src/persistence/automations/queue.js"
import type {
  AutomationJobLeaseRef,
  AutomationJobPrefilterEvent
} from "../src/persistence/automations/store.js"
import { AutomationTriggers, TRIGGER_FEED_KIND } from "../src/persistence/automations/triggers.js"
import { ChatWriteStore } from "../src/persistence/chat/store.js"
import { PostStore } from "../src/persistence/posts/store.js"
import { SessionStore } from "../src/persistence/sessions/store.js"
import { SpaceStore } from "../src/persistence/spaces/store.js"
import { appendMessagesInTransaction } from "../src/persistence/sqlite/chat-transcript.js"
import { iso } from "../src/runtime/clock.js"
import { admitted, policy } from "./authority-decide-kit.js"
import { claimAll, startChat } from "./fixtures/job-runs.js"
import { withTempDatabase } from "./fixtures/temp-database.js"

const TEN_MINUTES_MS = 10 * 60_000

const prefilterEvent = (key: string, prompt: string): AutomationJobPrefilterEvent => ({
  key,
  sentences: ["A concrete unaddressed follow-up."],
  prompt,
  event: {
    event_type: "chat.quiet",
    title: prompt,
    link: { kind: "none" }
  }
})

const prefilterLease = (
  handler: "events" | "check_in",
  events: readonly [AutomationJobPrefilterEvent, ...Array<AutomationJobPrefilterEvent>]
): AutomationJobLeaseRef => ({
  id: "1",
  token: "lease-1",
  attempt: 1,
  leasedAt: Date.now(),
  expiresAt: Date.now() + 30_000,
  payload: {
    purpose: "system",
    automationId: AutomationId.make(
      handler === "check_in" ? CHECK_IN_AUTOMATION_ID : EVENTS_AUTOMATION_ID
    ),
    taskItemId: null,
    name: handler === "check_in" ? "Check-in" : "Events",
    automationRunId: 77,
    sessionId: null,
    model: null,
    chatKind: "own",
    contextMode: "fresh",
    chatRun: null,
    occurrence: "event",
    triggeringChange: null,
    prefilter: { events },
    handler
  }
})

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

        yield* catalog.seedSystemAutomations([checkInHandler.spec])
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
              toolCallId: "post-prep",
              args: {
                space_ref: prepSpace.space_ref,
                text: "Stanford CS closes in 3 days.",
                task: {
                  title: "Prepare Stanford CS checklist",
                  brief: "Collect requirements and draft a checklist."
                },
                item_refs: []
              }
            },
            {
              toolCallId: "post-notify",
              args: {
                space_ref: notifySpace.space_ref,
                text: "New paper dropped on the reading list.",
                task: {
                  title: "Summarize paper",
                  brief: "Read and summarize the paper."
                }
              }
            }
          ],
          (entry) =>
            Effect.promise(async () => {
              const executed = await tools.execute({
                name: "post_message",
                args: entry.args,
                toolCallId: entry.toolCallId
              })
              return { toolCallId: entry.toolCallId, content: executed.content }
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
          return { toolCallId: "post-act", content: executed.content }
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

        const allCalls = [...calls, actCall]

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
            for (const call of allCalls) {
              yield* sql`INSERT INTO tool_calls (run_id, session_id, tool_call_id, tool_name,
                  arguments_json, changes_state, status, result_json, started_at, ended_at)
                VALUES (${started.runId}, ${input.sessionId}, ${call.toolCallId}, 'post_message',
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

        const outcome = yield* runner(renderAutomationJob(lease))
        expect(outcome.status).toBe("ended")
        expect(outcome.outcome).toBe("finished")

        const pending = yield* posts.pendingDeliveries()
        expect(pending).toHaveLength(3)
        for (const deliveryId of pending) {
          expect(yield* posts.deliver(deliveryId)).toBe(true)
        }

        const prepTasks = yield* sql<{
          readonly work_mode: string
          readonly token_budget: number | null
        }>`SELECT work_mode, token_budget FROM space_tasks WHERE space_id = ${prepSpace.space_id}`
        expect(prepTasks).toEqual([{ work_mode: SPACE_TASK_WORK_MODE.prep, token_budget: null }])

        const notifyTasks = yield* sql<{ readonly item_id: string }>`
          SELECT item_id FROM space_tasks WHERE space_id = ${notifySpace.space_id}`
        expect(notifyTasks).toEqual([])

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

        yield* catalog.seedSystemAutomations([checkInHandler.spec])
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
  it("fails closed for Check-in prefilter errors while keeping Events fail-open", async () => {
    const failingCompletion = {
      run: () =>
        Effect.fail(
          new StructuredCompletionError({ reason: "unavailable", message: "Helper offline" })
        )
    } as unknown as Parameters<typeof screenEventWake>[0]

    const checkInFallbacks: Array<PrefilterFallback> = []
    const checkInResult = await Effect.runPromise(
      screenEventWake(failingCompletion, undefined, {
        failurePolicy: (job) =>
          job.payload.handler === SYSTEM_HANDLER.checkIn ? "closed" : "open",
        onFallback: (fallback) =>
          Effect.sync(() => {
            checkInFallbacks.push(fallback)
          })
      })(prefilterLease("check_in", [prefilterEvent("c1", "Quick hello chat")]))
    )

    expect(checkInResult.fellBackCount).toBe(1)
    expect(checkInResult.screen?.passed).toEqual([])
    expect(checkInResult.screen?.skipped.map((entry) => entry.key)).toEqual(["c1"])
    expect(checkInFallbacks).toHaveLength(1)

    const eventsResult = await Effect.runPromise(
      screenEventWake(failingCompletion, undefined, {
        failurePolicy: (job) => (job.payload.handler === SYSTEM_HANDLER.checkIn ? "closed" : "open")
      })(prefilterLease("events", [prefilterEvent("e1", "Urgent email")]))
    )

    expect(eventsResult.fellBackCount).toBe(1)
    expect(eventsResult.screen).toBeUndefined()
  })

  it("excludes Space post messages from chat.quiet while arming on real user replies", async () => {
    await withTempDatabase(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const catalog = yield* AutomationCatalog
        const triggers = yield* AutomationTriggers
        const sessions = yield* SessionStore

        yield* catalog.seedSystemAutomations([checkInHandler.spec])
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

        yield* catalog.seedSystemAutomations([checkInHandler.spec])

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
