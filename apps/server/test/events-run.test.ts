import { SPACE_CHANGE, SPACE_EXPECTED, SPACE_PROACTIVITY } from "@arden-hq/protocol/spaces"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { createToolset, ToolExecutionError } from "@arden-hq/loop"
import { Effect, Schema } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { expect, it } from "vitest"
import type { ChatMessage } from "../src/chat/message.js"
import { eventsHandler, makeEventsRunner } from "../src/automations/handlers/system-handlers.js"
import { renderAutomationJob, withScreenedEvents } from "../src/automations/runner.js"
import type { PostMessageInput } from "../src/automations/handlers/system-handlers.js"
import type { AwaitAutomationRun, SystemHandlerToolServices } from "../src/automations/runner.js"
import { AutomationCatalog } from "../src/persistence/automations/catalog.js"
import {
  AutomationQueue,
  type AutomationBlockedReport
} from "../src/persistence/automations/queue.js"
import type {
  AutomationJobResult,
  ClaimedAutomationJobLease
} from "../src/persistence/automations/store.js"
import { AutomationTriggers } from "../src/persistence/automations/triggers.js"
import { ChatWriteStore } from "../src/persistence/chat/store.js"
import { connectionItemRef } from "../src/persistence/connections/item-ref.js"
import { PostStore } from "../src/persistence/posts/store.js"
import { SpaceStore } from "../src/persistence/spaces/store.js"
import { PROMPTS } from "../src/prompts/catalog.js"
import { changes, newTriggers, sentenceTrigger } from "./fixtures/automation-input.js"
import { answering, storedScreen } from "./fixtures/event-screen.js"
import { claimAll, startChat } from "./fixtures/job-runs.js"
import {
  runTestDatabase,
  withTempDatabase,
  withTempDatabaseFile
} from "./fixtures/temp-database.js"

const AT = "2026-11-20T00:00:00.000Z"

interface FakeCall {
  readonly tool: string
  readonly args: object
  readonly content: string
  readonly isError?: boolean | undefined
}

interface FakeEnding {
  readonly reply?: string
  readonly blocked?: AutomationBlockedReport
  readonly noChange?: string
}

const fakeModel = (calls: ReadonlyArray<FakeCall>, ending: FakeEnding = {}) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const chat = yield* ChatWriteStore
    const runs: Array<string> = []
    const prompts: Array<string> = []
    const startAutomation: ChatMessage["Service"]["startAutomation"] = (input) =>
      Effect.gen(function* () {
        prompts.push(input.prompt)
        const started = yield* startChat(input.sessionId, input.clientId, {
          automation: {
            automationId: input.automation.automationId,
            attemptId: input.automation.attemptId,
            lease: input.lease
          }
        })
        const runId = started.runId
        for (const [index, call] of calls.entries())
          yield* sql`INSERT INTO tool_calls (run_id, session_id, tool_call_id, tool_name,
              arguments_json, changes_state, status, result_json, started_at, ended_at)
            VALUES (${runId}, ${input.sessionId}, ${`call-${index}`}, ${call.tool},
              ${JSON.stringify(call.args)}, 0, 'completed',
              ${JSON.stringify({ content: call.content, preview: "Done", is_error: call.isError ?? false })},
              ${AT}, ${AT})`
        if (ending.noChange !== undefined)
          yield* sql`UPDATE chat_runs
            SET metadata_json = json_set(metadata_json, '$.no_change_reason', ${ending.noChange})
            WHERE run_id = ${runId}`
        yield* chat.finish({
          runId,
          messages: [
            ...started.activeMessages,
            {
              message_id: `${input.clientId}-answer`,
              role: ROLE.assistant,
              content: ending.reply ?? "Done.",
              created_at: AT
            }
          ]
        })
        runs.push(runId)
        return {
          runId,
          sessionId: input.sessionId,
          clientId: input.clientId,
          status: "running" as const
        }
      }).pipe(Effect.provideService(ChatWriteStore, chat), Effect.orDie)
    const awaitRun: AwaitAutomationRun = () =>
      Effect.succeed({
        status: "completed",
        result: ending.reply ?? "Done.",
        error: null,
        errorCode: null,
        blocked: ending.blocked ?? null,
        noChange: ending.noChange ?? null,
        wrote: false
      })
    return { chat: { startAutomation }, awaitRun, runs, prompts }
  })

const defaultToolServices: SystemHandlerToolServices = {
  spaces: { getByRef: () => Effect.succeed(null), list: () => Effect.succeed([]) },
  batchItems: [],
  hasNonItemEvents: false
}

const makeEventsTools = (services: Partial<SystemHandlerToolServices> = {}) =>
  (eventsHandler.tools ?? ((base) => base))(
    createToolset([], {
      toJsonSchema: (schema: Schema.Constraint) => Schema.toJsonSchemaDocument(schema).schema
    })(undefined),
    { ...defaultToolServices, ...services }
  )

const posting = (input: PostMessageInput, services?: Partial<SystemHandlerToolServices>) =>
  Effect.promise(async () => {
    const tools = makeEventsTools(services)
    const result = await tools.execute({
      name: "post_message",
      args: input,
      toolCallId: "post"
    })
    return {
      tool: "post_message",
      args: input,
      content: result.content,
      isError: result.is_error
    } satisfies FakeCall
  })

const mail = (itemId: string) => ({
  eventType: "email.received" as const,
  eventKey: itemId,
  producedBy: null,
  chainDepth: 0,
  context: {
    item: {
      item_id: itemId,
      title: `Mail ${itemId}`,
      sender: "A <a@x.test>",
      received_at: AT,
      snippet: "Can you confirm?"
    }
  }
})

const setup = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* (yield* AutomationCatalog).seedSystemAutomations([eventsHandler.spec])
  const queue = yield* AutomationQueue
  const posts = yield* PostStore
  const spaces = yield* SpaceStore
  const triggers = yield* AutomationTriggers
  let claimNow = Date.now() + 60 * 60_000
  const arrive = (...itemIds: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      for (const itemId of itemIds)
        yield* sql`INSERT OR IGNORE INTO connection_item_threads (item_id, source, account, thread_key)
          VALUES (${itemId}, 'gmail', 'me@example.com', ${`thread-of-${itemId}`})`
      yield* triggers.publishSourceEvents({
        eventType: "email.received",
        source: "made-up",
        cursor: itemIds.join(","),
        events: itemIds.map(mail)
      })
      claimNow += 5 * 60_000
      const lease = (yield* claimAll(`events-${itemIds.join("-")}`, claimNow)).find(
        (entry) => entry.payload.automationId === eventsHandler.spec.automationId
      )
      if (lease === undefined) return yield* Effect.die("Events was not claimed")
      return lease
    })
  const runEvents = (
    lease: ClaimedAutomationJobLease,
    calls: ReadonlyArray<FakeCall>,
    ending: FakeEnding = {}
  ) =>
    Effect.gen(function* () {
      const model = yield* fakeModel(calls, ending)
      const result = yield* makeEventsRunner({ ...model, queue, posts })(renderAutomationJob(lease))
      return { result, runs: model.runs, prompts: model.prompts }
    })
  const settle = (lease: ClaimedAutomationJobLease, result: AutomationJobResult) =>
    Effect.promise(async () =>
      Promise.resolve(
        queue.jobs.complete({ ...lease, completedAt: lease.expiresAt - 1_000, result })
      )
    )
  const drain = Effect.gen(function* () {
    for (const pending of yield* posts.pendingDeliveries()) yield* posts.deliver(pending)
  })
  const postedIn = (sessionId: string) =>
    sql<{ readonly role: string; readonly content: string }>`
      SELECT json_extract(message_json, '$.role') AS role,
        json_extract(message_json, '$.content') AS content
      FROM session_messages WHERE session_id = ${sessionId} ORDER BY seq`
  return { sql, queue, spaces, arrive, runEvents, settle, drain, postedIn }
})

it.each([
  { phase: "before delivery", alreadyDelivered: false, initialStatus: "pending" },
  { phase: "after delivery", alreadyDelivered: true, initialStatus: "delivered" }
])(
  "an Events job reclaimed $phase produces one post and Task",
  async ({ alreadyDelivered, initialStatus }) => {
    await withTempDatabaseFile(async (filename) => {
      const text = "The bank needs a form by Friday."
      const task = { title: "Send the form", brief: "Fill in the bank form and send it." }
      const first = await runTestDatabase(
        filename,
        Effect.gen(function* () {
          const { sql, spaces, arrive, runEvents, drain, postedIn } = yield* setup
          const taxes = yield* spaces.create({ name: "Taxes", instructions: { kind: "unwritten" } })
          yield* spaces.update(taxes.space_id, {
            expected: { kind: SPACE_EXPECTED.latest },
            changes: [{ kind: SPACE_CHANGE.proactivity, proactivity: SPACE_PROACTIVITY.act }]
          })
          const lease = yield* arrive("mail-1")
          const call = yield* posting({ space_ref: taxes.space_ref, text, task }, { spaces })
          const { result } = yield* runEvents(lease, [call])
          expect(result).toMatchObject({ status: "ended", outcome: "finished" })
          if (alreadyDelivered) yield* drain
          const posts = yield* sql<{
            readonly session_id: string
            readonly message_id: string
            readonly status: string
          }>`SELECT json_extract(payload, '$.sessionId') AS session_id,
          json_extract(payload, '$.messageId') AS message_id, status
          FROM automation_deliveries WHERE task_id = ${eventsHandler.spec.automationId}`
          expect(posts).toHaveLength(1)
          const [post] = posts
          if (post === undefined) return yield* Effect.die("The Events run did not save a post")
          expect(post.status).toBe(initialStatus)
          expect(yield* postedIn(post.session_id)).toEqual(
            alreadyDelivered ? [{ role: ROLE.assistant, content: text }] : []
          )
          expect(
            yield* sql`SELECT text, body, origin_message_id FROM space_tasks
          WHERE space_id = ${taxes.space_id}`
          ).toEqual(
            alreadyDelivered
              ? [{ text: task.title, body: task.brief, origin_message_id: post.message_id }]
              : []
          )
          return { lease, result, spaceId: taxes.space_id, post }
        })
      )

      await runTestDatabase(
        filename,
        Effect.gen(function* () {
          const { sql, queue, runEvents, settle, drain, postedIn } = yield* setup
          yield* Effect.promise(async () => queue.jobs.recoverExpired(Date.now()))
          const [reclaimed] = yield* Effect.promise(async () =>
            queue.jobs.claim({
              workerId: "restarted-events",
              now: first.lease.expiresAt,
              limit: 1,
              leaseDurationMs: 60_000
            })
          )
          if (reclaimed === undefined)
            return yield* Effect.die("The restarted worker did not claim the job")
          expect(reclaimed).toMatchObject({
            id: first.lease.id,
            attempt: 2,
            payload: { automationRunId: first.lease.payload.automationRunId }
          })
          expect(reclaimed.token).not.toBe(first.lease.token)
          const again = yield* runEvents(reclaimed, [])
          expect(again.runs).toEqual([])
          expect(again.result).toEqual(first.result)
          yield* settle(reclaimed, again.result)
          yield* drain

          expect(yield* postedIn(first.post.session_id)).toEqual([
            { role: ROLE.assistant, content: text }
          ])
          expect(
            yield* sql`SELECT text, body, origin_message_id FROM space_tasks
          WHERE space_id = ${first.spaceId}`
          ).toEqual([
            { text: task.title, body: task.brief, origin_message_id: first.post.message_id }
          ])
          expect(yield* sql`SELECT status FROM automation_deliveries`).toEqual([
            { status: "delivered" }
          ])
          expect(
            yield* sql`SELECT id, status, claim_count FROM automation_runs
          WHERE task_id = ${eventsHandler.spec.automationId}`
          ).toEqual([
            { id: first.lease.payload.automationRunId, status: "completed", claim_count: 2 }
          ])
          expect(
            yield* sql`SELECT id FROM automation_event_queue
          WHERE task_id = ${eventsHandler.spec.automationId}`
          ).toEqual([])
        })
      )
    })
  }
)

it("report no_change followed by free text posts nothing and completes with no change", async () => {
  await withTempDatabase(
    Effect.gen(function* () {
      const { sql, arrive, runEvents } = yield* setup
      const { result } = yield* runEvents(
        yield* arrive("mail-1"),
        [{ tool: "report", args: { event: "no_change" }, content: "Recorded." }],
        { reply: "Nothing here matches the rule.", noChange: "A newsletter." }
      )
      expect(result).toMatchObject({
        status: "ended",
        outcome: "no_change",
        result: "A newsletter."
      })
      expect(yield* sql`SELECT 1 FROM automation_deliveries`).toEqual([])
    })
  )
})

it("a refused post_message followed by free text ends failed, not with no change", async () => {
  await withTempDatabase(
    Effect.gen(function* () {
      const { sql, arrive, runEvents } = yield* setup
      const { result } = yield* runEvents(
        yield* arrive("mail-1"),
        [{ ...(yield* posting({ text: "Refused." })), isError: true }],
        { reply: "I tried to tell you about a mail." }
      )
      expect(result).toMatchObject({
        status: "ended",
        outcome: "failed",
        result: "I tried to tell you about a mail."
      })
      expect(yield* sql`SELECT 1 FROM automation_deliveries`).toEqual([])
    })
  )
})

it("a post with a task starts it in the post's Space, under the message; a second event of the thread starts none", async () => {
  await withTempDatabase(
    Effect.gen(function* () {
      const { sql, spaces, arrive, runEvents, settle, drain } = yield* setup
      const home = yield* spaces.create({ name: "Home", instructions: { kind: "unwritten" } })
      yield* spaces.update(home.space_id, {
        expected: { kind: SPACE_EXPECTED.latest },
        changes: [{ kind: SPACE_CHANGE.proactivity, proactivity: SPACE_PROACTIVITY.act }]
      })
      const task = { title: "Send the form", brief: "Fill in the bank form and send it." }
      const lease = yield* arrive("mail-1")
      const first = yield* runEvents(lease, [
        yield* posting(
          { space_ref: home.space_ref, text: "The bank needs a form.", task },
          { spaces }
        )
      ])
      yield* settle(lease, first.result)
      yield* drain
      yield* sql`INSERT INTO connection_item_threads (item_id, source, account, thread_key)
        VALUES ('mail-2', 'gmail', 'me@example.com', 'thread-of-mail-1')`
      const second = yield* arrive("mail-2")
      yield* runEvents(second, [yield* posting({ text: "The bank sent a reminder.", task })])
      yield* drain
      const tasks = yield* sql<{
        readonly space_id: string
        readonly text: string
        readonly origin_message_id: string
      }>`SELECT space_id, text, origin_message_id FROM space_tasks`
      const posted = yield* sql<{ readonly message_id: string; readonly session_id: string }>`
        SELECT message_id, session_id FROM session_messages
        WHERE session_id IN (SELECT session_id FROM sessions WHERE space_id = ${home.space_id})
        ORDER BY message_rowid`
      expect(tasks).toEqual([
        { space_id: home.space_id, text: "Send the form", origin_message_id: posted[0]?.message_id }
      ])
      expect(posted).toHaveLength(2)
      expect(posted[1]?.session_id).toBe(posted[0]?.session_id)
    })
  )
})

it("Events gets the item ids of the screened batch only, so a skipped mail is neither mapped nor cited", async () => {
  await withTempDatabase(
    Effect.gen(function* () {
      const { sql, spaces, queue, arrive, runEvents, drain } = yield* setup
      const main = (yield* spaces.list()).find((space) => space.kind === "main")
      if (main === undefined) return yield* Effect.die("no Main Space")
      yield* spaces.update(main.space_id, {
        expected: { kind: SPACE_EXPECTED.latest },
        changes: [{ kind: SPACE_CHANGE.proactivity, proactivity: SPACE_PROACTIVITY.act }]
      })
      const lease = yield* arrive("kept", "skipped")
      expect(lease.payload).toMatchObject({ handler: "events" })
      expect(lease.payload.handler === "events" ? [...lease.payload.itemIds].sort() : []).toEqual([
        "kept",
        "skipped"
      ])
      const completion = answering(
        (request) => ({ answer: request.user.includes("Mail kept") }),
        []
      )
      const verdict = (yield* storedScreen(completion, lease))?.screen
      if (verdict === undefined) return yield* Effect.die("the wake was not screened")
      const screen = yield* queue.recordEventScreen({
        lease,
        screen: verdict,
        now: lease.expiresAt - 1_000
      })
      if (screen.kind !== "run") return yield* Effect.die("the batch was skipped")
      const screened = withScreenedEvents(lease, screen)
      expect(screened.payload).toMatchObject({ handler: "events", itemIds: ["kept"] })
      yield* runEvents(screened, [
        yield* posting({ text: "Kept mail.", task: { title: "Answer", brief: "Answer the mail." } })
      ])
      yield* drain
      expect(yield* sql`SELECT thread_key FROM event_threads`).toEqual([
        { thread_key: "thread-of-kept" }
      ])
      expect(
        yield* sql`SELECT json_extract(source, '$.item_id') AS item_id FROM space_task_sources
          WHERE json_extract(source, '$.kind') = 'connection_item'`
      ).toEqual([{ item_id: "kept" }])
    })
  )
})

it("Events keeps listening after runs that fail one after another", async () => {
  await withTempDatabase(
    Effect.gen(function* () {
      const { sql, arrive, settle } = yield* setup
      for (const itemId of ["mail-1", "mail-2", "mail-3", "mail-4"])
        yield* settle(yield* arrive(itemId), {
          status: "ended",
          outcome: "failed",
          result: null,
          error: "The model is down.",
          chatRunId: null,
          chatSessionId: null
        })
      expect(
        yield* sql`SELECT enabled, paused_at FROM scheduled_tasks
          WHERE task_id = ${eventsHandler.spec.automationId}`
      ).toEqual([{ enabled: 1, paused_at: null }])
      expect(yield* sql`SELECT 1 FROM entity_events WHERE event = 'paused'`).toEqual([])
    })
  )
})

it("a run that reports it is blocked ends blocked with its reason, and posts nothing", async () => {
  await withTempDatabase(
    Effect.gen(function* () {
      const { sql, arrive, runEvents } = yield* setup
      const { result } = yield* runEvents(
        yield* arrive("mail-1"),
        [{ tool: "report", args: { event: "blocked" }, content: "Recorded." }],
        {
          reply: "I could not read the mail.",
          blocked: { kind: "dependency", reason: "The mail could not be read." }
        }
      )
      expect(result).toMatchObject({
        status: "ended",
        outcome: "blocked",
        result: "I could not read the mail.",
        error: "The mail could not be read."
      })
      expect(yield* sql`SELECT 1 FROM automation_deliveries`).toEqual([])
    })
  )
})

it("a no-change verdict counts only while it still holds", async () => {
  await withTempDatabase(
    Effect.gen(function* () {
      const { sql, queue, arrive } = yield* setup
      const lease = yield* arrive("mail-1")
      const sessionId = yield* queue.prepareRunSession(renderAutomationJob(lease))
      const started = yield* startChat(sessionId, "verdict", {
        automation: {
          automationId: lease.payload.automationId,
          attemptId: lease.payload.automationRunId,
          lease: { id: lease.id, token: lease.token }
        }
      })
      const report = (id: string, event: string, at: string) =>
        sql`INSERT INTO tool_calls (run_id, session_id, tool_call_id, tool_name, arguments_json,
            changes_state, status, result_json, started_at, ended_at, effect)
          VALUES (${started.runId}, ${sessionId}, ${id}, 'report', ${JSON.stringify({ event })},
            0, 'completed', '{"content":"Recorded.","preview":"Recorded"}', ${at}, ${at},
            'run_record')`
      yield* report("no-change", "no_change", "2026-11-20T00:00:01.000Z")
      yield* sql`UPDATE chat_runs
        SET metadata_json = json_set(metadata_json, '$.no_change_reason', 'A newsletter.')
        WHERE run_id = ${started.runId}`
      yield* (yield* ChatWriteStore).finish({
        runId: started.runId,
        messages: [
          ...started.activeMessages,
          { message_id: "verdict-answer", role: ROLE.assistant, content: "Done.", created_at: AT }
        ]
      })
      const verdict = Effect.map(queue.observeChatRun(started.runId), (observed) =>
        observed !== null && "noChange" in observed ? observed.noChange : undefined
      )
      expect(yield* verdict).toBe("A newsletter.")
      yield* report("issue", "issue", "2026-11-20T00:00:01.500Z")
      expect(yield* verdict).toBe("A newsletter.")
      yield* sql`INSERT INTO tool_calls (run_id, session_id, tool_call_id, tool_name, arguments_json,
          changes_state, status, result_json, started_at, ended_at, effect)
        VALUES (${started.runId}, ${sessionId}, 'failed-call', 'web_fetch', '{}',
          0, 'completed', '{"content":"Failed.","is_error":true}', '2026-11-20T00:00:01.600Z',
          '2026-11-20T00:00:01.600Z', 'none')`
      yield* sql`INSERT INTO tool_calls (run_id, session_id, tool_call_id, tool_name, arguments_json,
          changes_state, status, result_json, started_at, ended_at, effect)
        VALUES (${started.runId}, ${sessionId}, 'issue-with-kind', 'report',
          ${JSON.stringify({ event: "issue", kind: "no_change", category: "environment", detail: "Retry failed." })},
          0, 'completed', '{"content":"Recorded.","preview":"Recorded"}', '2026-11-20T00:00:01.800Z',
          '2026-11-20T00:00:01.800Z', 'run_record')`
      expect(yield* verdict).toBeNull()
      yield* sql`DELETE FROM tool_calls WHERE tool_call_id IN ('failed-call', 'issue-with-kind')`
      yield* report("news", "news", "2026-11-20T00:00:02.000Z")
      expect(yield* verdict).toBeNull()
    })
  )
})

it("a job with no item to check ends without starting a run", async () => {
  await withTempDatabase(
    Effect.gen(function* () {
      const { arrive, runEvents } = yield* setup
      const lease = yield* arrive("mail-1")
      const empty = {
        ...lease,
        payload: {
          ...lease.payload,
          handler: "events" as const,
          itemIds: [],
          eventCount: 0,
          rules: []
        }
      }
      const { result, runs } = yield* runEvents(empty, [])
      expect(result).toMatchObject({
        status: "ended",
        outcome: "no_input",
        chatRunId: null,
        chatSessionId: null
      })
      expect(runs).toEqual([])
    })
  )
})

it("Events coalesces waiting burst events at claim after cooldown without manual SQL batching", async () => {
  await withTempDatabase(
    Effect.gen(function* () {
      const { sql, arrive, runEvents, settle } = yield* setup
      const triggers = yield* AutomationTriggers
      const firstLease = yield* arrive("seed-mail")
      const firstRun = yield* runEvents(firstLease, [yield* posting({ text: "Initial notice." })])
      yield* settle(firstLease, firstRun.result)
      const [ended] = yield* sql<{ readonly ended_at: string }>`
        SELECT ended_at FROM automation_runs
        WHERE task_id = ${eventsHandler.spec.automationId}
        ORDER BY id DESC LIMIT 1`
      if (ended === undefined) return yield* Effect.die("no completed run")
      const endedMs = Date.parse(ended.ended_at)
      for (const itemId of ["burst-1", "burst-2", "burst-3"])
        yield* sql`INSERT OR IGNORE INTO connection_item_threads (item_id, source, account, thread_key)
          VALUES (${itemId}, 'gmail', 'me@example.com', ${`thread-of-${itemId}`})`
      yield* triggers.publishSourceEvents({
        eventType: "email.received",
        source: "burst",
        cursor: "b1",
        events: ["burst-1", "burst-2", "burst-3"].map(mail)
      })
      expect(yield* claimAll("too-early", endedMs + 60_000)).toEqual([])
      const afterCooldown = yield* claimAll("after-cooldown", endedMs + 3 * 60_000)
      expect(afterCooldown).toHaveLength(1)
      const [batched] = afterCooldown
      if (batched === undefined) return yield* Effect.die("Events batch was not claimed")
      expect(
        batched.payload.handler === "events" ? [...batched.payload.itemIds].sort() : []
      ).toEqual(["burst-1", "burst-2", "burst-3"])
      expect(
        yield* sql`SELECT id FROM automation_event_queue WHERE task_id = ${eventsHandler.spec.automationId}`
      ).toHaveLength(1)
    })
  )
})

it("withScreenedEvents filters prefilter rules to kept events and reclaimed runs preserve them", async () => {
  const emailRule = "Only urgent emails from Alice."
  const githubRule = "Only production CI failures."
  await withTempDatabaseFile(async (filename) => {
    const first = await runTestDatabase(
      filename,
      Effect.gen(function* () {
        const { sql, queue } = yield* setup
        const catalog = yield* AutomationCatalog
        const triggers = yield* AutomationTriggers
        yield* catalog.update(
          eventsHandler.spec.automationId,
          changes({
            kind: "triggers",
            triggers: newTriggers(
              sentenceTrigger("email.received", emailRule),
              sentenceTrigger("github.received", githubRule)
            )
          }),
          "owner"
        )
        for (const [id, source] of [
          ["mail-keep", "gmail"],
          ["gh-skip", "github"]
        ] as const)
          yield* sql`INSERT OR IGNORE INTO connection_item_threads (item_id, source, account, thread_key)
            VALUES (${id}, ${source}, 'me@example.com', ${`thread-${id}`})`
        yield* triggers.publishSourceEvents({
          eventType: "email.received",
          source: "mixed-rules",
          cursor: "m1",
          events: [
            mail("mail-keep"),
            {
              eventType: "github.received",
              eventKey: "gh-skip",
              producedBy: null,
              chainDepth: 0,
              context: {
                item: {
                  item_id: "gh-skip",
                  title: "PR check noise",
                  sender: "org/repo",
                  received_at: AT,
                  snippet: "Routine lint"
                }
              }
            }
          ]
        })
        const [lease] = yield* claimAll("mixed-rules", Date.now() + 60 * 60_000)
        if (lease === undefined) return yield* Effect.die("Events was not claimed")
        const asked: Array<string> = []
        const completion = answering(
          (request) => ({ answer: request.user.includes("Mail mail-keep") }),
          asked
        )
        const verdict = (yield* storedScreen(completion, lease))?.screen
        if (verdict === undefined) return yield* Effect.die("the wake was not screened")
        const outcome = yield* queue.recordEventScreen({
          lease,
          screen: verdict,
          now: lease.expiresAt - 1_000
        })
        if (outcome.kind !== "run") return yield* Effect.die("the batch was skipped")
        const screened = withScreenedEvents(lease, outcome)
        expect(yield* storedScreen(completion, lease)).toBeUndefined()
        expect(asked).toHaveLength(2)
        expect(screened.payload.handler === "events" ? screened.payload.rules : []).toEqual([
          emailRule
        ])
        return { lease }
      })
    )

    await runTestDatabase(
      filename,
      Effect.gen(function* () {
        const { queue, runEvents } = yield* setup
        yield* Effect.promise(async () => queue.jobs.recoverExpired(Date.now()))
        const [reclaimed] = yield* Effect.promise(async () =>
          queue.jobs.claim({
            workerId: "reclaimed-after-screen",
            now: first.lease.expiresAt,
            limit: 1,
            leaseDurationMs: 60_000
          })
        )
        if (reclaimed === undefined) return yield* Effect.die("reclaimed job missing")
        const asked: Array<string> = []
        expect(
          yield* storedScreen(
            answering(() => ({ answer: false }), asked),
            reclaimed
          )
        ).toBeUndefined()
        expect(asked).toEqual([])
        expect(reclaimed.payload.handler === "events" ? reclaimed.payload.rules : []).toEqual([
          emailRule
        ])
        const { prompts } = yield* runEvents(reclaimed, [
          yield* posting({ text: "Urgent mail from Alice." })
        ])
        expect(prompts).toHaveLength(1)
        expect(prompts[0]).toContain(emailRule)
        expect(prompts[0]).not.toContain(githubRule)
      })
    )
  })
})

it("post_message rejects unknown and archived space_ref with a retryable error", async () => {
  await withTempDatabase(
    Effect.gen(function* () {
      const { spaces } = yield* setup
      const taxes = yield* spaces.create({ name: "Taxes", instructions: { kind: "unwritten" } })
      const gone = yield* spaces.create({ name: "Archived", instructions: { kind: "unwritten" } })
      yield* spaces.archive(gone.space_id)
      const tools = makeEventsTools({ spaces })
      const unknownResult = yield* Effect.promise(() =>
        Promise.resolve(
          tools.execute({
            name: "post_message",
            args: { space_ref: "no-such-space", text: "Hello." },
            toolCallId: "bad-1"
          })
        ).then(
          () => undefined,
          (cause: unknown) => cause
        )
      )
      expect(unknownResult).toBeInstanceOf(ToolExecutionError)
      if (unknownResult instanceof ToolExecutionError) {
        expect(unknownResult.retryable).toBe(true)
        expect(unknownResult.message).toContain(taxes.space_ref)
      }
      const archivedResult = yield* Effect.promise(() =>
        Promise.resolve(
          tools.execute({
            name: "post_message",
            args: { space_ref: gone.space_ref, text: "Hello." },
            toolCallId: "bad-2"
          })
        ).then(
          () => undefined,
          (cause: unknown) => cause
        )
      )
      expect(archivedResult).toBeInstanceOf(ToolExecutionError)
      if (archivedResult instanceof ToolExecutionError) {
        expect(archivedResult.retryable).toBe(true)
      }
      const okResult = yield* Effect.promise(() =>
        Promise.resolve(
          tools.execute({
            name: "post_message",
            args: { space_ref: taxes.space_ref, text: "Taxes update." },
            toolCallId: "ok-1"
          })
        )
      )
      expect(okResult.is_error).toBe(false)
      expect(JSON.parse(okResult.content)).toMatchObject({
        space_id: taxes.space_id,
        space_ref: taxes.space_ref,
        text: "Taxes update."
      })
    })
  )
})

it("Events delivers multiple post_message calls in one batched run with scoped threads and Tasks", async () => {
  await withTempDatabase(
    Effect.gen(function* () {
      const { sql, spaces, arrive, runEvents, drain } = yield* setup
      const taxes = yield* spaces.create({ name: "Taxes", instructions: { kind: "unwritten" } })
      const travel = yield* spaces.create({ name: "Travel", instructions: { kind: "unwritten" } })
      for (const space of [taxes, travel]) {
        yield* spaces.update(space.space_id, {
          expected: { kind: SPACE_EXPECTED.latest },
          changes: [{ kind: SPACE_CHANGE.proactivity, proactivity: SPACE_PROACTIVITY.act }]
        })
      }
      const lease = yield* arrive("mail-tax", "mail-trip")
      const taxRef = connectionItemRef("Mail mail-tax", "mail-tax")
      const tripRef = connectionItemRef("Mail mail-trip", "mail-trip")
      const batchItems = [
        { itemId: "mail-tax", ref: taxRef },
        { itemId: "mail-trip", ref: tripRef }
      ]
      const taxCall = yield* posting(
        {
          space_ref: taxes.space_ref,
          text: "Tax filing due Friday.",
          item_refs: [taxRef],
          task: { title: "File taxes", brief: "Prepare tax return." }
        },
        { spaces, batchItems }
      )
      const tripCall = yield* posting(
        {
          space_ref: travel.space_ref,
          text: "Flight gate changed.",
          item_refs: [tripRef],
          task: { title: "Check flight", brief: "Confirm new boarding gate." }
        },
        { spaces, batchItems }
      )
      const { result } = yield* runEvents(lease, [taxCall, tripCall])
      expect(result).toMatchObject({
        status: "ended",
        outcome: "finished",
        result: "Tax filing due Friday.\n\nFlight gate changed."
      })
      yield* drain
      const deliveries = yield* sql<{ readonly delivery_id: string; readonly status: string }>`
        SELECT delivery_id, status FROM automation_deliveries
        WHERE task_id = ${eventsHandler.spec.automationId}
        ORDER BY rowid`
      expect(deliveries).toHaveLength(2)
      expect(deliveries.every((entry) => entry.status === "delivered")).toBe(true)
      const threadSpaces = yield* sql<{
        readonly thread_key: string
        readonly space_id: string | null
      }>`
        SELECT thread.thread_key, chat.space_id
        FROM event_threads AS thread
        JOIN sessions AS chat ON chat.session_id = thread.session_id
        ORDER BY thread.thread_key`
      expect(threadSpaces).toEqual([
        { thread_key: "thread-of-mail-tax", space_id: taxes.space_id },
        { thread_key: "thread-of-mail-trip", space_id: travel.space_id }
      ])
      const tasks = yield* sql<{
        readonly space_id: string
        readonly text: string
        readonly item_id: string
      }>`
        SELECT task.space_id, task.text, json_extract(source.source, '$.item_id') AS item_id
        FROM space_tasks AS task
        JOIN space_task_sources AS source ON source.item_id = task.item_id
        WHERE json_extract(source.source, '$.kind') = 'connection_item'
        ORDER BY task.text`
      expect(tasks).toEqual([
        { space_id: travel.space_id, text: "Check flight", item_id: "mail-trip" },
        { space_id: taxes.space_id, text: "File taxes", item_id: "mail-tax" }
      ])
    })
  )
})

it("a completed done Task no longer blocks a follow-up Task on the same thread", async () => {
  await withTempDatabase(
    Effect.gen(function* () {
      const { sql, spaces, arrive, runEvents, settle, drain } = yield* setup
      const home = yield* spaces.create({ name: "Home", instructions: { kind: "unwritten" } })
      yield* spaces.update(home.space_id, {
        expected: { kind: SPACE_EXPECTED.latest },
        changes: [{ kind: SPACE_CHANGE.proactivity, proactivity: SPACE_PROACTIVITY.act }]
      })
      const firstLease = yield* arrive("mail-1")
      const first = yield* runEvents(firstLease, [
        yield* posting(
          {
            space_ref: home.space_ref,
            text: "First request from bank.",
            task: { title: "Send form A", brief: "Send form A to the bank." }
          },
          { spaces }
        )
      ])
      yield* settle(firstLease, first.result)
      yield* drain
      yield* sql`UPDATE space_tasks SET status = 'done' WHERE space_id = ${home.space_id}`
      yield* sql`INSERT INTO connection_item_threads (item_id, source, account, thread_key)
        VALUES ('mail-2', 'gmail', 'me@example.com', 'thread-of-mail-1')`
      const secondLease = yield* arrive("mail-2")
      const second = yield* runEvents(secondLease, [
        yield* posting(
          {
            space_ref: home.space_ref,
            text: "Follow-up request from bank.",
            task: { title: "Send form B", brief: "Send form B to the bank." }
          },
          { spaces }
        )
      ])
      yield* settle(secondLease, second.result)
      yield* drain
      expect(
        yield* sql<{ readonly text: string; readonly status: string }>`
          SELECT text, status FROM space_tasks WHERE space_id = ${home.space_id} ORDER BY created_at, item_id`
      ).toEqual([
        { text: "Send form A", status: "done" },
        { text: "Send form B", status: "open" }
      ])
    })
  )
})

it("post_message rejects unknown or empty item_refs with a retryable error listing valid batch refs", async () => {
  await withTempDatabase(
    Effect.gen(function* () {
      const { spaces } = yield* setup
      const validRef = connectionItemRef("Mail mail-1", "mail-1")
      const tools = makeEventsTools({
        spaces,
        batchItems: [{ itemId: "mail-1", ref: validRef }]
      })
      const unknown = yield* Effect.promise(() =>
        Promise.resolve(
          tools.execute({
            name: "post_message",
            args: { text: "Hello.", item_refs: ["fake-item~0123456789"] },
            toolCallId: "bad-ref"
          })
        ).then(
          () => undefined,
          (cause: unknown) => cause
        )
      )
      expect(unknown).toBeInstanceOf(ToolExecutionError)
      if (unknown instanceof ToolExecutionError) {
        expect(unknown.retryable).toBe(true)
        expect(unknown.message).toContain(validRef)
      }
      const empty = yield* Effect.promise(() =>
        Promise.resolve(
          tools.execute({
            name: "post_message",
            args: { text: "Hello.", item_refs: [] },
            toolCallId: "empty-ref"
          })
        ).then(
          () => undefined,
          (cause: unknown) => cause
        )
      )
      expect(empty).toBeInstanceOf(ToolExecutionError)
      if (empty instanceof ToolExecutionError) {
        expect(empty.retryable).toBe(true)
        expect(empty.message).toContain(validRef)
      }
    })
  )
})

it("multi-post fails instead of posting with empty provenance when item_refs is omitted", async () => {
  await withTempDatabase(
    Effect.gen(function* () {
      const { sql, spaces, arrive, runEvents } = yield* setup
      const taxes = yield* spaces.create({ name: "Taxes", instructions: { kind: "unwritten" } })
      const travel = yield* spaces.create({ name: "Travel", instructions: { kind: "unwritten" } })
      const lease = yield* arrive("mail-tax", "mail-trip")
      const firstCall = yield* posting(
        { space_ref: taxes.space_ref, text: "Taxes update." },
        { spaces }
      )
      const secondCall = yield* posting(
        { space_ref: travel.space_ref, text: "Travel update." },
        { spaces }
      )
      const { result } = yield* runEvents(lease, [firstCall, secondCall])
      expect(result).toMatchObject({
        status: "ended",
        outcome: "failed"
      })
      expect(result.error).toContain("item_refs")
      expect(yield* sql`SELECT delivery_id FROM automation_deliveries`).toEqual([])
    })
  )
})

it("coalesces bursty events with a 2-minute cooldown and guides PR CI check noise handling", () => {
  expect(eventsHandler.spec.cooldownMinutes).toBe(2)
  expect(PROMPTS.events).toContain("pull request")
  expect(PROMPTS.events).toContain("no_change")
})
