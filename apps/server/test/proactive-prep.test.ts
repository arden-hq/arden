import {
  AUTOMATION_EVENT_TYPE,
  TRIGGER_TYPE,
  type EventAutomationTrigger
} from "@arden-hq/protocol/automations"
import { APPROVAL_MODE } from "@arden-hq/protocol/permissions"
import {
  SPACE_CHANGE,
  SPACE_EXPECTED,
  SPACE_INSTRUCTIONS_INPUT,
  SPACE_PROACTIVITY
} from "@arden-hq/protocol/spaces"
import { SPACE_TASK_WORK_MODE } from "@arden-hq/protocol/spaces/work"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { createToolset } from "@arden-hq/loop"
import { Effect, Schema } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { describe, expect, it } from "vitest"
import { eventsHandler, makeEventsRunner } from "../src/automations/handlers/system-handlers.js"
import { renderAutomationJob } from "../src/automations/runner.js"
import type { ChatMessage } from "../src/chat/message.js"
import { ACTOR } from "../src/execution/authority.js"
import { decide, VERDICT } from "../src/execution/decide.js"
import { RUN_CAPABILITY } from "../src/execution/policy.js"
import { AutomationCatalog } from "../src/persistence/automations/catalog.js"
import { AutomationQueue } from "../src/persistence/automations/queue.js"
import { systemTakesTrigger } from "../src/persistence/automations/system-settings.js"
import { AutomationTriggers } from "../src/persistence/automations/triggers.js"
import { ChatWriteStore } from "../src/persistence/chat/store.js"
import { connectionItemRef } from "../src/persistence/connections/item-ref.js"
import { PostStore } from "../src/persistence/posts/store.js"
import { SpaceStore } from "../src/persistence/spaces/store.js"
import { ownerPolicy, readWorkOwner } from "../src/persistence/sqlite/automation-rows.js"
import { readTaskWorkerContext } from "../src/persistence/sqlite/space-jobs.js"
import { taskJobId } from "../src/persistence/space-job-id.js"
import { WorkStore } from "../src/persistence/work/store.js"
import { renderSpaceJobPrompt } from "../src/prompts/space-jobs.js"
import { defineServerTool, type ServerTool } from "../src/tools/define.js"
import {
  scopedToolNames,
  toolAvailableInScopes,
  toolRunsUnattended
} from "../src/tools/tool-scopes.js"
import { EMPTY_PARAMS, readToolMeta, writeToolMeta } from "../src/tools/tool-kit.js"
import { taskWriteMetadata } from "../src/tools/task-tools.js"
import { startChat } from "./fixtures/job-runs.js"
import { withTempDatabase } from "./fixtures/temp-database.js"
import { AT, setup as postSetup } from "./post-delivery-kit.js"

const stubTool = (
  name: string,
  metadata: Parameters<typeof defineServerTool>[0]["metadata"]
): ServerTool =>
  defineServerTool({
    name,
    summary: name,
    description: name,
    parameters: EMPTY_PARAMS,
    metadata,
    execute: async () => ({ result: "ok" })
  })

describe("RUN_CAPABILITY.prep tool scope and unattended email_draft", () => {
  it("admits reads, task brief tools, report, and email_draft while blocking external writes", () => {
    const emailRead = stubTool(
      "email_search",
      readToolMeta({
        display_name: "Search email",
        approval_preview: "Read email",
        source: "gmail"
      })
    )
    const taskFinish = stubTool("task_finish", taskWriteMetadata("Finish Task", "Finish Task"))
    const taskSave = stubTool(
      "task_save_result",
      writeToolMeta({
        effect: "arden_db",
        scopes: ["worker", "prep", "agent_research", "agent_code"],
        display_name: "Save Task report",
        source: "_spaces",
        destructive: false
      })
    )
    const reportTool = stubTool(
      "report",
      writeToolMeta({
        effect: "run_record",
        outcome: true,
        display_name: "Report",
        source: "_system",
        destructive: false
      })
    )
    const emailDraft = stubTool(
      "email_draft",
      writeToolMeta({
        effect: "external",
        default_approval: "ask",
        scopes: ["prep"],
        unattended_scope: "prep",
        display_name: "Save Email Draft",
        source: "gmail",
        destructive: false
      })
    )
    const emailSend = stubTool(
      "email_send",
      writeToolMeta({
        effect: "external",
        default_approval: "ask",
        display_name: "Send Email",
        source: "gmail",
        destructive: false
      })
    )
    const execTool = stubTool(
      "exec_command",
      writeToolMeta({
        effect: "local_files",
        default_approval: "ask",
        display_name: "Run Command",
        source: "_shell",
        destructive: false
      })
    )
    const wikiEdit = stubTool(
      "wiki_edit_page",
      writeToolMeta({
        effect: "arden_db",
        scopes: ["memory_capture"],
        unattended_scope: "memory_capture",
        display_name: "Edit Wiki",
        source: "_wiki",
        destructive: false
      })
    )

    const tools = [
      emailRead,
      taskFinish,
      taskSave,
      reportTool,
      emailDraft,
      emailSend,
      execTool,
      wikiEdit
    ]
    const scopes = scopedToolNames(tools)
    const inPrep = (tool: ServerTool) =>
      toolAvailableInScopes({
        tool,
        scopeNames: scopes,
        scopes: [RUN_CAPABILITY.prep],
        primaryScopes: [RUN_CAPABILITY.prep],
        holder: {
          kind: "run",
          actor: {
            kind: ACTOR.taskWorker,
            task_item_id: "work:space-1:prep-1",
            space_id: "space-1",
            automation_id: "task:work:space-1:prep-1"
          }
        }
      })

    expect(inPrep(emailRead)).toBe(true)
    expect(inPrep(taskFinish)).toBe(true)
    expect(inPrep(taskSave)).toBe(true)
    expect(inPrep(reportTool)).toBe(true)
    expect(inPrep(emailDraft)).toBe(true)
    expect(inPrep(emailSend)).toBe(false)
    expect(inPrep(execTool)).toBe(false)
    expect(inPrep(wikiEdit)).toBe(false)

    expect(toolRunsUnattended(emailDraft, [RUN_CAPABILITY.prep])).toBe(true)
    expect(toolRunsUnattended(emailDraft, [RUN_CAPABILITY.all])).toBe(false)
    expect(toolRunsUnattended(emailDraft, [RUN_CAPABILITY.space])).toBe(false)
    expect(toolRunsUnattended(emailSend, [RUN_CAPABILITY.prep])).toBe(false)

    const decision = decide(
      {
        actor: {
          kind: ACTOR.taskWorker,
          task_item_id: "work:space-1:prep-1",
          space_id: "space-1",
          automation_id: "task:work:space-1:prep-1"
        },
        unattended: true,
        owns: {
          space_id: "space-1",
          task_item_id: "work:space-1:prep-1",
          automation_id: "task:work:space-1:prep-1"
        },
        memory: { _tag: "Space", space_id: "space-1" },
        reach: { capabilities: [RUN_CAPABILITY.prep], resource_sessions: [] }
      },
      { state: "active", mode: APPROVAL_MODE.safe, rule: undefined },
      {
        tool: {
          name: "email_draft",
          effect: "external",
          action: "write",
          changes_state: true,
          read_only_mode: undefined,
          default_approval: "ask",
          always_ask: false,
          approval_bypass: false,
          refuse_unattended: false,
          per_call: false,
          standing: undefined
        },
        available: true,
        unattended_scope: true,
        floor: undefined,
        target: undefined,
        requirement: false,
        user_only: false,
        impact: { kind: "external" },
        reads_only: false,
        approved: false
      }
    )
    expect(decision).toEqual({ kind: VERDICT.allow, by: "grant" })
  })
})

describe("Space proactivity and prep-mode Tasks", () => {
  it("routes notify, prepare (default), and act without revoking running Tasks on proactivity edits", async () => {
    await withTempDatabase(
      Effect.gen(function* () {
        const { sql, spaces, post, drain } = yield* postSetup
        const work = yield* WorkStore

        const prepSpace = yield* spaces.create({
          name: "Product",
          instructions: { kind: SPACE_INSTRUCTIONS_INPUT.written, text: "Track launches." }
        })
        expect(prepSpace.proactivity).toBe(SPACE_PROACTIVITY.prepare)

        const actSpace = yield* spaces.create({
          name: "Automation Ops",
          instructions: { kind: SPACE_INSTRUCTIONS_INPUT.unwritten }
        })
        const updatedAct = yield* spaces.update(actSpace.space_id, {
          expected: { kind: SPACE_EXPECTED.at, updated_at: actSpace.updated_at },
          changes: [{ kind: SPACE_CHANGE.proactivity, proactivity: SPACE_PROACTIVITY.act }]
        })
        expect(updatedAct?.proactivity).toBe(SPACE_PROACTIVITY.act)

        const notifySpace = yield* spaces.create({
          name: "Quiet",
          instructions: { kind: SPACE_INSTRUCTIONS_INPUT.unwritten }
        })
        const updatedNotify = yield* spaces.update(notifySpace.space_id, {
          expected: { kind: SPACE_EXPECTED.at, updated_at: notifySpace.updated_at },
          changes: [{ kind: SPACE_CHANGE.proactivity, proactivity: SPACE_PROACTIVITY.notify }]
        })
        expect(updatedNotify?.proactivity).toBe(SPACE_PROACTIVITY.notify)

        yield* post(1, {
          spaceId: prepSpace.space_id,
          text: "Design review starts in 1 hour.",
          task: { title: "Prep design review", brief: "Gather notes and open PRs." }
        })
        yield* post(2, {
          spaceId: actSpace.space_id,
          text: "Staging deploy failed.",
          task: { title: "Fix staging deploy", brief: "Inspect logs and patch." }
        })
        yield* post(3, {
          spaceId: notifySpace.space_id,
          text: "Quarterly reminder.",
          task: { title: "Check reminder", brief: "Should not be created." }
        })
        expect(yield* drain).toBe(3)

        const prepPage = yield* work.page({
          scope: { kind: "space", space_id: prepSpace.space_id },
          start: { kind: "first" },
          limit: 10
        })
        expect(prepPage.items).toHaveLength(1)
        const prepTask = prepPage.items[0]
        expect(prepTask?.work_mode).toBe(SPACE_TASK_WORK_MODE.prep)
        expect(prepTask?.token_budget).toBe(120_000)

        const prepOwner = yield* readWorkOwner(sql, taskJobId(prepTask?.item_id ?? ""))
        expect(prepOwner).toBeDefined()
        if (prepOwner === undefined) throw new Error("Expected prep task owner")
        expect(ownerPolicy(prepOwner).toolScope).toBe(RUN_CAPABILITY.prep)

        const workerContext = yield* readTaskWorkerContext(sql, prepTask?.item_id ?? "")
        expect(workerContext?.workMode).toBe(SPACE_TASK_WORK_MODE.prep)
        const prompt = renderSpaceJobPrompt({ kind: "task_execution", task: workerContext })
        expect(prompt).toContain("## Homework mode (prep)")
        expect(prompt).toContain("email_draft")

        const actPage = yield* work.page({
          scope: { kind: "space", space_id: actSpace.space_id },
          start: { kind: "first" },
          limit: 10
        })
        expect(actPage.items).toHaveLength(1)
        const actTask = actPage.items[0]
        expect(actTask?.work_mode).toBe(SPACE_TASK_WORK_MODE.full)
        const actOwner = yield* readWorkOwner(sql, taskJobId(actTask?.item_id ?? ""))
        if (actOwner === undefined) throw new Error("Expected act task owner")
        expect(ownerPolicy(actOwner).toolScope).toBe(RUN_CAPABILITY.space)

        const notifyPage = yield* work.page({
          scope: { kind: "space", space_id: notifySpace.space_id },
          start: { kind: "first" },
          limit: 10
        })
        expect(notifyPage.items).toHaveLength(0)

        const [genBefore] = yield* sql<{ readonly policy_generation: number }>`
          SELECT policy_generation FROM spaces WHERE space_id = ${prepSpace.space_id}`
        const [taskGenBefore] = yield* sql<{ readonly generation: number }>`
          SELECT generation FROM space_tasks WHERE item_id = ${prepTask?.item_id ?? ""}`
        yield* spaces.update(prepSpace.space_id, {
          expected: { kind: SPACE_EXPECTED.latest },
          changes: [{ kind: SPACE_CHANGE.proactivity, proactivity: SPACE_PROACTIVITY.notify }]
        })
        const [genAfter] = yield* sql<{ readonly policy_generation: number }>`
          SELECT policy_generation FROM spaces WHERE space_id = ${prepSpace.space_id}`
        const [taskGenAfter] = yield* sql<{ readonly generation: number }>`
          SELECT generation FROM space_tasks WHERE item_id = ${prepTask?.item_id ?? ""}`
        expect(genAfter?.policy_generation).toBe(genBefore?.policy_generation)
        expect(taskGenAfter?.generation).toBe(taskGenBefore?.generation)
      })
    )
  })
})

describe("Events generalization for approaching calendar events", () => {
  it("seeds event_approaching in Events and runs non-item approaching signals end-to-end into a prep Task", async () => {
    expect(
      eventsHandler.spec.triggers.some(
        (trigger) =>
          trigger.type === TRIGGER_TYPE.event &&
          trigger.event_type === AUTOMATION_EVENT_TYPE.event_approaching
      )
    ).toBe(true)
    const approachingTrigger: EventAutomationTrigger = {
      id: "t-approaching",
      type: TRIGGER_TYPE.event,
      event_type: AUTOMATION_EVENT_TYPE.event_approaching,
      lead: { kind: "default" },
      run_only_if: { kind: "any_event" },
      condition: { kind: "none" }
    }
    expect(systemTakesTrigger(eventsHandler.spec, approachingTrigger)).toBe(true)

    await withTempDatabase(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const catalog = yield* AutomationCatalog
        const chatWrite = yield* ChatWriteStore
        const spaces = yield* SpaceStore
        const triggers = yield* AutomationTriggers
        const queue = yield* AutomationQueue
        const posts = yield* PostStore

        yield* catalog.seedSystemAutomations([eventsHandler.spec])
        const workSpace = yield* spaces.create({
          name: "Engineering",
          instructions: { kind: SPACE_INSTRUCTIONS_INPUT.written, text: "Architecture reviews." }
        })

        const nowMs = Date.now()
        const eventStart = new Date(nowMs + 55 * 60_000).toISOString()
        yield* triggers.publishSourceEvents({
          eventType: AUTOMATION_EVENT_TYPE.event_approaching,
          source: "calendar",
          cursor: "cal-1",
          events: [
            {
              eventType: AUTOMATION_EVENT_TYPE.event_approaching,
              eventKey: `cal:primary:evt-1:${eventStart}`,
              producedBy: null,
              chainDepth: 0,
              context: {
                event: {
                  summary: "Q4 Architecture Review",
                  start: eventStart,
                  minutes_until: 55,
                  attendees: ["alice@acme.com", "bob@acme.com"]
                }
              }
            }
          ]
        })

        const [lease] = yield* Effect.promise(() =>
          queue.jobs.claim({ now: nowMs, limit: 5, leaseDurationMs: 60_000 })
        )
        expect(lease).toBeDefined()
        if (lease === undefined) throw new Error("Expected Events lease for event_approaching")
        expect(lease.payload.handler).toBe("events")
        if (lease.payload.handler !== "events") throw new Error("Expected events handler")
        expect(lease.payload.itemIds).toEqual([])
        expect(lease.payload.eventCount).toBe(1)

        const postContent = JSON.stringify({
          space_id: workSpace.space_id,
          space_ref: workSpace.space_ref,
          text: "Q4 Architecture Review starts in 55 minutes with Alice and Bob.",
          task: {
            title: "Prep for Q4 Architecture Review",
            brief: "Pull recent architecture notes and open threads from Alice and Bob."
          }
        })
        const startAutomation: ChatMessage["Service"]["startAutomation"] = (input) =>
          Effect.gen(function* () {
            const started = yield* startChat(input.sessionId, input.clientId, {
              automation: {
                automationId: input.automation.automationId,
                attemptId: input.automation.attemptId,
                lease: input.lease
              }
            })
            yield* sql`INSERT INTO tool_calls (run_id, session_id, tool_call_id, tool_name,
                arguments_json, changes_state, status, result_json, started_at, ended_at)
              VALUES (${started.runId}, ${input.sessionId}, 'tc-cal-1', 'post_message',
                '{}', 0, 'completed',
                ${JSON.stringify({ content: postContent, preview: "Message ready", is_error: false })},
                ${AT}, ${AT})`
            yield* chatWrite.finish({
              runId: started.runId,
              messages: [
                ...started.activeMessages,
                {
                  message_id: `${input.clientId}-answer`,
                  role: ROLE.assistant,
                  content: "Posted.",
                  created_at: AT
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
        const runner = makeEventsRunner({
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

        const result = yield* runner(renderAutomationJob(lease))
        expect(result.outcome).toBe("finished")

        const pending = yield* posts.pendingDeliveries()
        expect(pending).toHaveLength(1)
        for (const delivery of pending) yield* posts.deliver(delivery)

        const tasks = yield* sql<{
          readonly text: string
          readonly work_mode: string
          readonly token_budget: number | null
        }>`SELECT text, work_mode, token_budget FROM space_tasks WHERE space_id = ${workSpace.space_id}`
        expect(tasks).toEqual([
          {
            text: "Prep for Q4 Architecture Review",
            work_mode: SPACE_TASK_WORK_MODE.prep,
            token_budget: 120_000
          }
        ])
      })
    )
  })

  it("requires explicit item_refs in mixed batches and supports item_refs: [] for non-item events without misattribution", async () => {
    const emailRef = connectionItemRef("Proposal reply", "email-1")
    const mixedTools = (eventsHandler.tools ?? ((base) => base))(
      createToolset([], {
        toJsonSchema: (schema: Schema.Constraint) => Schema.toJsonSchemaDocument(schema).schema
      })(undefined),
      {
        spaces: { getByRef: () => Effect.succeed(null), list: () => Effect.succeed([]) },
        batchItems: [{ itemId: "email-1", ref: emailRef }],
        hasNonItemEvents: true
      }
    )

    await expect(
      mixedTools.execute({
        name: "post_message",
        args: { text: "Meeting starts in 1 hour." },
        toolCallId: "tc-omitted"
      })
    ).rejects.toMatchObject({
      name: "ToolExecutionError",
      message: expect.stringContaining("item_refs: []")
    })

    const forMeeting = await mixedTools.execute({
      name: "post_message",
      args: { text: "Meeting starts in 1 hour.", item_refs: [] },
      toolCallId: "tc-meeting"
    })
    expect(forMeeting.is_error).toBe(false)

    const forEmail = await mixedTools.execute({
      name: "post_message",
      args: { text: "Alice replied to the proposal.", item_refs: [emailRef] },
      toolCallId: "tc-email"
    })
    expect(forEmail.is_error).toBe(false)

    await withTempDatabase(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const catalog = yield* AutomationCatalog
        const chatWrite = yield* ChatWriteStore
        const triggers = yield* AutomationTriggers
        const queue = yield* AutomationQueue
        const posts = yield* PostStore

        yield* catalog.seedSystemAutomations([eventsHandler.spec])
        const nowMs = Date.now()
        const eventStart = new Date(nowMs + 50 * 60_000).toISOString()
        yield* triggers.publishSourceEvents({
          eventType: AUTOMATION_EVENT_TYPE.email_received,
          source: "gmail",
          cursor: "m-1",
          events: [
            {
              eventType: AUTOMATION_EVENT_TYPE.email_received,
              eventKey: "email-1",
              producedBy: null,
              chainDepth: 0,
              context: {
                item: {
                  item_id: "email-1",
                  title: "Proposal reply",
                  sender: "Alice <alice@acme.com>",
                  received_at: AT,
                  snippet: "Looks good"
                }
              }
            }
          ]
        })
        yield* triggers.publishSourceEvents({
          eventType: AUTOMATION_EVENT_TYPE.event_approaching,
          source: "calendar",
          cursor: "c-1",
          events: [
            {
              eventType: AUTOMATION_EVENT_TYPE.event_approaching,
              eventKey: `cal:primary:evt-mix:${eventStart}`,
              producedBy: null,
              chainDepth: 0,
              context: {
                event: {
                  summary: "Sync with Bob",
                  start: eventStart,
                  minutes_until: 50
                }
              }
            }
          ]
        })

        const [lease] = yield* Effect.promise(() =>
          queue.jobs.claim({ now: nowMs, limit: 5, leaseDurationMs: 60_000 })
        )
        if (lease === undefined || lease.payload.handler !== "events")
          throw new Error("Expected mixed Events lease")
        expect(lease.payload.itemIds).toEqual(["email-1"])
        expect(lease.payload.eventCount).toBe(2)

        const startAutomation: ChatMessage["Service"]["startAutomation"] = (input) =>
          Effect.gen(function* () {
            const started = yield* startChat(input.sessionId, input.clientId, {
              automation: {
                automationId: input.automation.automationId,
                attemptId: input.automation.attemptId,
                lease: input.lease
              }
            })
            yield* sql`INSERT INTO tool_calls (run_id, session_id, tool_call_id, tool_name,
                arguments_json, changes_state, status, result_json, started_at, ended_at)
              VALUES (${started.runId}, ${input.sessionId}, 'tc-mix-meeting', 'post_message',
                '{}', 0, 'completed',
                ${JSON.stringify({ content: forMeeting.content, preview: "Message ready", is_error: false })},
                ${AT}, ${AT}),
              (${started.runId}, ${input.sessionId}, 'tc-mix-email', 'post_message',
                '{}', 0, 'completed',
                ${JSON.stringify({ content: forEmail.content, preview: "Message ready", is_error: false })},
                ${AT}, ${AT})`
            yield* chatWrite.finish({
              runId: started.runId,
              messages: [
                ...started.activeMessages,
                {
                  message_id: `${input.clientId}-answer`,
                  role: ROLE.assistant,
                  content: "Posted both.",
                  created_at: AT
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
        const runner = makeEventsRunner({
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

        const result = yield* runner(renderAutomationJob(lease))
        expect(result.outcome).toBe("finished")

        const storedPosts = yield* sql<{
          readonly text: string
          readonly item_ids_json: string
        }>`SELECT json_extract(payload, '$.text') AS text,
            json_extract(payload, '$.itemIds') AS item_ids_json
          FROM automation_deliveries
          WHERE json_extract(payload, '$.kind') = 'post'
          ORDER BY text`
        expect(storedPosts).toEqual([
          { text: "Alice replied to the proposal.", item_ids_json: JSON.stringify(["email-1"]) },
          { text: "Meeting starts in 1 hour.", item_ids_json: JSON.stringify([]) }
        ])
      })
    )
  })
})
