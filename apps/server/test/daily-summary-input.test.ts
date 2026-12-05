import { ROLE } from "@arden-hq/std/message-vocabulary"
import { Effect } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { expect, it } from "vitest"
import {
  dailySummaryHandler,
  makeDailySummaryRunner,
  pickChatExcerpts,
  taskExcerpts,
  type ChatExcerpt
} from "../src/automations/handlers/daily-summary.js"
import { renderAutomationJob } from "../src/automations/runner.js"
import { makeHandlerItemRunner } from "../src/automations/system.js"
import { mapWriteError } from "../src/chat/message-errors.js"
import { automationRequestHash, makeAutomationMessage, receipt } from "../src/chat/message-input.js"
import { AutomationCatalog } from "../src/persistence/automations/catalog.js"
import { DayActivity } from "../src/persistence/automations/day-activity.js"
import { AutomationHandlerItems } from "../src/persistence/automations/handler-items.js"
import { DAILY_SUMMARY_AUTOMATION_ID } from "../src/persistence/automations/model.js"
import { AutomationQueue } from "../src/persistence/automations/queue.js"
import { CHAT_WRITE_START, ChatWriteStore } from "../src/persistence/chat/store.js"
import { SessionStore } from "../src/persistence/sessions/store.js"
import { TranscriptQueries } from "../src/persistence/transcript/queries.js"
import { claimAll } from "./fixtures/job-runs.js"
import { withTempDatabase } from "./fixtures/temp-database.js"
import { withWikiRepository } from "./fixtures/wiki-repository.js"
import { setup as setupPosts } from "./post-delivery-kit.js"

const chat = (name: string, owner: number, replies: number): ReadonlyArray<ChatExcerpt> => [
  ...Array.from({ length: owner }, (_, index) => ({
    ref: `${name}-owner-${index}`,
    text: `${name} owner ${index}`,
    owner: true
  })),
  ...Array.from({ length: replies }, (_, index) => ({
    ref: `${name}-reply-${index}`,
    text: `${name} reply ${index}`,
    owner: false
  }))
]

it("the day's chat excerpts come from every chat, the owner's words first and newest first", () => {
  const { picked } = pickChatExcerpts(
    [chat("busy", 40, 40), chat("short", 2, 1), chat("one", 1, 0)],
    {
      excerpts: 6,
      chars: 10_000
    }
  )
  expect(picked.map((excerpt) => excerpt.ref)).toEqual([
    "busy-owner-37",
    "busy-owner-38",
    "busy-owner-39",
    "short-owner-0",
    "short-owner-1",
    "one-owner-0"
  ])
})

it("Arden's replies are read only with the room the owner's words leave", () => {
  const { picked, shortened } = pickChatExcerpts([chat("a", 1, 2), chat("b", 1, 2)], {
    excerpts: 30,
    chars: 40
  })
  expect(picked).toEqual([
    { ref: "a-owner-0", text: "a owner 0" },
    { ref: "a-reply-0", text: "a re" },
    { ref: "a-reply-1", text: "a reply 1" },
    { ref: "b-owner-0", text: "b owner 0" },
    { ref: "b-reply-1", text: "b reply 1" }
  ])
  expect(shortened).toBe(1)
})

it("a day's Tasks and items are read once each, inside the day", async () => {
  await withTempDatabase(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const activity = yield* DayActivity
      const item = (id: string, account: string, at: string) =>
        `INSERT INTO connection_items (item_id, source, account, external_id, thread_key, title,
            sender, received_at, snippet, fetched_at)
          VALUES ('${id}', 'gmail', '${account}', '${id}', 'thread-${id}', 'Interview', 'A <a@x.test>',
            '${at}', 'Tuesday works.', '${at}')`
      const event = (id: number, type: string, at: string) =>
        `INSERT INTO space_task_events (space_id, item_id, operation_index, event_type, summary,
            created_at, state_version)
          VALUES ('sp', 'task-1', ${id}, '${type}', '${type} it', '${at}', ${id})`
      for (const statement of [
        `INSERT INTO spaces (space_id, space_ref, name, name_key, created_at, updated_at)
          VALUES ('sp', 'work~000001', 'Work', 'work', '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z')`,
        `INSERT INTO space_tasks (item_id, task_ref, space_id, stable_key, text, status, owner, created_at,
            updated_at)
          VALUES ('task-1', 'prepare-the-brief~000001', 'sp', 'task-1', 'Prepare the brief', 'done', 'worker',
            '2026-11-04T08:00:00.000Z', '2026-11-04T09:00:00.000Z')`,
        event(1, "created", "2026-11-04T08:00:00.000Z"),
        event(2, "updated", "2026-11-04T08:30:00.000Z"),
        event(3, "done", "2026-11-04T09:00:00.000Z"),
        event(4, "blocked", "2026-11-05T09:00:00.000Z"),
        item("m-1", "first", "2026-11-04T10:00:10.000Z"),
        item("m-2", "second", "2026-11-04T10:00:40.000Z"),
        item("m-3", "first", "2026-11-05T10:00:00.000Z")
      ])
        yield* sql.unsafe(statement)
      const day = yield* activity.read({
        start: "2026-11-04T00:00:00.000Z",
        end: "2026-11-05T00:00:00.000Z"
      })
      expect(day.taskEvents.map((change) => change.type)).toEqual(["created", "done"])
      expect(day.items.map((arrived) => arrived.itemId)).toEqual(["m-1"])
      const lines = taskExcerpts(day.taskEvents).lines
      expect(lines.map((line) => line.ref)).toEqual(["arden:task/prepare-the-brief~000001"])
      expect(lines[0]?.text).toContain("Prepare the brief")
      expect(lines[0]?.text).toContain("done it")
    })
  )
})

it("Daily summary excludes Events post messages from chat excerpts while keeping owner turns and items", async () => {
  await withWikiRepository(async ({ wiki }) => {
    await withTempDatabase(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const catalog = yield* AutomationCatalog
        const queue = yield* AutomationQueue
        const sessions = yield* SessionStore
        const transcripts = yield* TranscriptQueries
        const dayActivity = yield* DayActivity
        const handlerItems = yield* AutomationHandlerItems
        const chat = yield* ChatWriteStore
        const { spaces, post, drain } = yield* setupPosts
        yield* catalog.seedSystemAutomations([dailySummaryHandler.spec])

        const taxes = yield* spaces.create({ name: "Taxes", instructions: { kind: "unwritten" } })
        const delivered = yield* post(1, {
          spaceId: taxes.space_id,
          text: "External alert: suspicious invoice from Malicious Co."
        })
        expect(yield* drain).toBe(1)

        const dayAt = "2026-11-04T10:00:00.000Z"
        yield* sql`UPDATE session_messages
          SET created_at = ${dayAt},
              message_json = json_set(message_json, '$.created_at', ${dayAt})
          WHERE session_id = ${delivered.sessionId} AND message_id = ${delivered.messageId}`
        yield* sql`UPDATE sessions SET last_activity = ${dayAt}
          WHERE session_id = ${delivered.sessionId}`

        const started = yield* chat.start({
          sessionId: delivered.sessionId,
          clientId: "owner-turn",
          requestHash: "owner-turn",
          assistantMessageId: "owner-reply",
          message: {
            message_id: "owner-turn",
            client_id: "owner-turn",
            role: ROLE.user,
            content: "Please check my tax deadline.",
            created_at: "2026-11-04T11:00:00.000Z"
          }
        })
        if (started._tag !== "Started") throw new Error("Turn did not start")
        yield* chat.finish({
          runId: started.runId,
          messages: [
            ...started.activeMessages,
            {
              message_id: "owner-reply",
              role: ROLE.assistant,
              content: "Your quarterly filing is due Friday.",
              created_at: "2026-11-04T11:01:00.000Z"
            }
          ]
        })
        yield* sql`UPDATE sessions SET last_activity = '2026-11-04T11:01:00.000Z'
          WHERE session_id = ${delivered.sessionId}`
        yield* sql`INSERT INTO connection_items (item_id, source, account, external_id, thread_key,
            title, sender, received_at, snippet, fetched_at)
          VALUES ('mail-1', 'gmail', 'me@example.com', 'ext-1', 'thread-1', 'Invoice notice',
            'Billing <billing@vendor.test>', '2026-11-04T09:55:00.000Z',
            'Invoice attached for review.', '2026-11-04T09:55:00.000Z')`

        expect(yield* queue.requestRun(DAILY_SUMMARY_AUTOMATION_ID)).toBe(true)
        const leasedAt = Date.now()
        const lease = (yield* claimAll("daily-test", leasedAt)).find(
          (entry) => entry.payload.automationId === DAILY_SUMMARY_AUTOMATION_ID
        )
        if (lease === undefined) throw new Error("Daily summary job was not claimed")

        let cursor = "2026-11-03"
        const prompts: Array<string> = []
        const runItem = makeHandlerItemRunner({
          handlerItems,
          chat: {
            startAutomation: (input) =>
              Effect.gen(function* () {
                prompts.push(input.prompt)
                const message = yield* makeAutomationMessage(input)
                const assistantMessageId = `${input.clientId}-answer`
                const startedRun = yield* chat
                  .start({
                    sessionId: input.sessionId,
                    clientId: input.clientId,
                    requestHash: automationRequestHash(input),
                    assistantMessageId,
                    message,
                    approvalMode: "ask",
                    automation: input.automation,
                    automationContextMode: input.contextMode,
                    automationLease: input.lease,
                    ...(input.handlerItem === undefined ? {} : { handlerItem: input.handlerItem }),
                    automationPrompt: input.prompt
                  })
                  .pipe(Effect.mapError(mapWriteError))
                if (startedRun._tag !== CHAT_WRITE_START.started)
                  return receipt(
                    input,
                    startedRun.runId,
                    startedRun._tag === CHAT_WRITE_START.existing ? startedRun.status : "queued"
                  )
                yield* chat
                  .finish({
                    runId: startedRun.runId,
                    messages: [
                      ...startedRun.activeMessages,
                      {
                        message_id: assistantMessageId,
                        role: ROLE.assistant,
                        content: "Written.",
                        created_at: "2026-11-05T00:30:00.000Z"
                      }
                    ]
                  })
                  .pipe(Effect.mapError(mapWriteError))
                return receipt(input, startedRun.runId, "running")
              })
          },
          awaitRun: () =>
            Effect.succeed({
              status: "completed",
              result: "Written.",
              error: null,
              errorCode: null,
              blocked: null,
              noChange: null,
              wrote: false
            })
        })
        const runner = makeDailySummaryRunner({
          wiki,
          sessions,
          transcripts,
          dayActivity,
          handlerItems,
          timezone: "UTC",
          position: {
            start: () => Effect.succeed(cursor),
            advance: ({ next }) =>
              Effect.sync(() => {
                cursor = next
                return true
              })
          },
          runItem
        })
        const result = yield* runner(renderAutomationJob(lease))
        expect(result).toMatchObject({ status: "ended", outcome: "finished" })
        expect(prompts).toHaveLength(1)
        const markdown = prompts[0] ?? ""
        expect(markdown).toContain("## Chats")
        expect(markdown).toContain("Please check my tax deadline.")
        expect(markdown).toContain("Your quarterly filing is due Friday.")
        expect(markdown).not.toContain("External alert: suspicious invoice from Malicious Co.")
        expect(markdown).toContain("## Items (mail and other services)")
        expect(markdown).toContain("Invoice notice")
      })
    )
  })
})

it("Daily summary settles a day with only an Events post without writing a daily note", async () => {
  await withWikiRepository(async ({ wiki }) => {
    await withTempDatabase(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const catalog = yield* AutomationCatalog
        const queue = yield* AutomationQueue
        const sessions = yield* SessionStore
        const transcripts = yield* TranscriptQueries
        const dayActivity = yield* DayActivity
        const handlerItems = yield* AutomationHandlerItems
        const { spaces, post, drain } = yield* setupPosts
        yield* catalog.seedSystemAutomations([dailySummaryHandler.spec])

        const taxes = yield* spaces.create({ name: "Taxes", instructions: { kind: "unwritten" } })
        const delivered = yield* post(1, {
          spaceId: taxes.space_id,
          text: "External alert only."
        })
        expect(yield* drain).toBe(1)

        const dayAt = "2026-11-04T10:00:00.000Z"
        yield* sql`UPDATE session_messages
          SET created_at = ${dayAt},
              message_json = json_set(message_json, '$.created_at', ${dayAt})
          WHERE session_id = ${delivered.sessionId} AND message_id = ${delivered.messageId}`
        yield* sql`UPDATE sessions SET last_activity = ${dayAt}
          WHERE session_id = ${delivered.sessionId}`

        expect(yield* queue.requestRun(DAILY_SUMMARY_AUTOMATION_ID)).toBe(true)
        const leasedAt = Date.parse("2026-11-05T00:30:00.000Z")
        const lease = (yield* claimAll("daily-post-only", leasedAt)).find(
          (entry) => entry.payload.automationId === DAILY_SUMMARY_AUTOMATION_ID
        )
        if (lease === undefined) throw new Error("Daily summary job was not claimed")

        let cursor = "2026-11-03"
        const prompts: Array<string> = []
        const runner = makeDailySummaryRunner({
          wiki,
          sessions,
          transcripts,
          dayActivity,
          handlerItems,
          timezone: "UTC",
          position: {
            start: () => Effect.succeed(cursor),
            advance: ({ next }) =>
              Effect.sync(() => {
                cursor = next
                return true
              })
          },
          runItem: (_job, item) =>
            Effect.sync(() => {
              if (item.input.data.kind === "daily") prompts.push(item.input.data.markdown)
              return {
                state: "finished" as const,
                detail: null,
                blocked: null,
                item: { ...item, runId: "daily-run-2" },
                result: "Written."
              }
            })
        })
        const result = yield* runner(renderAutomationJob(lease))
        expect(result).toMatchObject({ status: "ended", outcome: "no_input" })
        expect(prompts).toEqual([])
        expect(cursor).toBe("2026-11-04")
      })
    )
  })
})
