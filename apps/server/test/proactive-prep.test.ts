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
import { makePostPrepRunner, postPrepHandler } from "../src/automations/handlers/post-prep.js"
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
import { MailStore } from "../src/persistence/mail/store.js"
import { PostStore } from "../src/persistence/posts/store.js"
import { SessionStore } from "../src/persistence/sessions/store.js"
import { SpaceStore } from "../src/persistence/spaces/store.js"
import { ownerPolicy, readWorkOwner } from "../src/persistence/sqlite/automation-rows.js"
import { taskJobId } from "../src/persistence/space-job-id.js"
import { WorkStore } from "../src/persistence/work/store.js"
import { defineServerTool, type ServerTool } from "../src/tools/define.js"
import { RUN_QUESTION_ANSWER } from "@arden-hq/protocol/runs"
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
  it("admits reads, report, email_compose, and email_draft while blocking ask_user, tell, task writes, and external writes", () => {
    const emailRead = stubTool(
      "email_search",
      readToolMeta({
        display_name: "Search email",
        approval_preview: "Read email",
        source: "gmail"
      })
    )
    const askUser = stubTool(
      "ask_user",
      writeToolMeta({
        effect: "run_record",
        scopes: ["worker", "read_only", "reports", "browser", "agent_research", "agent_code"],
        display_name: "Ask you",
        source: "_spaces",
        destructive: false
      })
    )
    const tellTool = stubTool(
      "tell",
      writeToolMeta({
        effect: "run_record",
        scopes: ["worker", "read_only", "reports", "browser", "agent_research", "agent_code"],
        display_name: "Tell you",
        source: "_runs",
        destructive: false
      })
    )
    const taskWait = stubTool("task_wait", taskWriteMetadata("Task waits", "Make a Task wait"))
    const taskFinish = stubTool("task_finish", taskWriteMetadata("Finish Task", "Finish Task"))
    const taskSave = stubTool(
      "task_save_result",
      writeToolMeta({
        effect: "arden_db",
        scopes: ["worker", "agent_research", "agent_code"],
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
    const emailCompose = stubTool(
      "email_compose",
      writeToolMeta({
        effect: "run_record",
        scopes: ["prep", "read_only"],
        display_name: "Compose Email",
        source: "_mail",
        destructive: false
      })
    )
    const emailDraft = stubTool(
      "email_draft",
      writeToolMeta({
        effect: "external",
        default_approval: "ask",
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
      askUser,
      tellTool,
      taskWait,
      taskFinish,
      taskSave,
      reportTool,
      emailCompose,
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
        actor: {
          kind: ACTOR.automation,
          automation_id: postPrepHandler.spec.automationId,
          purpose: "system",
          handler: "post_prep"
        }
      })

    expect(inPrep(emailRead)).toBe(true)
    expect(inPrep(reportTool)).toBe(true)
    expect(inPrep(emailCompose)).toBe(true)
    expect(inPrep(emailDraft)).toBe(false)
    expect(inPrep(askUser)).toBe(false)
    expect(inPrep(tellTool)).toBe(false)
    expect(inPrep(taskWait)).toBe(false)
    expect(inPrep(taskFinish)).toBe(false)
    expect(inPrep(taskSave)).toBe(false)
    expect(inPrep(emailSend)).toBe(false)
    expect(inPrep(execTool)).toBe(false)
    expect(inPrep(wikiEdit)).toBe(false)

    expect(
      toolAvailableInScopes({
        tool: askUser,
        scopeNames: scopes,
        scopes: [RUN_CAPABILITY.readOnly],
        primaryScopes: [RUN_CAPABILITY.readOnly],
        actor: {
          kind: ACTOR.automation,
          automation_id: eventsHandler.spec.automationId,
          purpose: "system",
          handler: "events"
        }
      })
    ).toBe(false)

    expect(toolRunsUnattended(emailDraft, [RUN_CAPABILITY.prep])).toBe(false)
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
          name: "email_compose",
          effect: "run_record",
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
        unattended_scope: false,
        floor: undefined,
        target: undefined,
        requirement: false,
        user_only: false,
        impact: { kind: "contained" },
        reads_only: false,
        approved: false
      }
    )
    expect(decision).toEqual({ kind: VERDICT.allow, by: "rule" })
  })
})

describe("Space proactivity: Prepare vs Act split", () => {
  it("routes notify (text only), prepare (post_preps, zero Tasks), and act (full Task) without revoking running Tasks on proactivity edits", async () => {
    await withTempDatabase(
      Effect.gen(function* () {
        const { sql, spaces, post, enqueuePrep, drain } = yield* postSetup
        const catalog = yield* AutomationCatalog
        const work = yield* WorkStore
        yield* catalog.seedSystemAutomations([postPrepHandler.spec])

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

        yield* enqueuePrep(1, {
          spaceId: prepSpace.space_id,
          title: "Prep design review",
          brief: "Gather notes and open PRs.",
          contextNote: "Design review starts in 1 hour."
        })
        yield* post(2, {
          spaceId: actSpace.space_id,
          text: "Staging deploy failed.",
          task: { title: "Fix staging deploy", brief: "Inspect logs and patch." }
        })
        yield* enqueuePrep(3, {
          spaceId: notifySpace.space_id,
          title: "Check reminder",
          brief: "Should not be queued.",
          contextNote: "Quarterly reminder."
        })
        yield* post(4, {
          spaceId: prepSpace.space_id,
          text: "Accidental task on prepare space.",
          task: { title: "Should not become task", brief: "Prepare never creates Tasks." }
        })
        expect((yield* drain) + (yield* drain)).toBe(2)

        const prepPage = yield* work.page({
          scope: { kind: "space", space_id: prepSpace.space_id },
          start: { kind: "first" },
          limit: 10
        })
        expect(prepPage.items).toHaveLength(0)

        const prepRows = yield* sql<{ readonly title: string; readonly status: string }>`
          SELECT title, status FROM post_preps WHERE space_id = ${prepSpace.space_id}`
        expect(prepRows).toEqual([{ title: "Prep design review", status: "pending" }])

        const postPrepOwner = yield* readWorkOwner(sql, postPrepHandler.spec.automationId)
        if (postPrepOwner === undefined) throw new Error("Expected post_prep automation owner")
        expect(ownerPolicy(postPrepOwner).toolScope).toBe(RUN_CAPABILITY.prep)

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
        expect(
          yield* sql`SELECT prep_id FROM post_preps WHERE space_id = ${notifySpace.space_id}`
        ).toEqual([])

        const [genBefore] = yield* sql<{ readonly policy_generation: number }>`
          SELECT policy_generation FROM spaces WHERE space_id = ${actSpace.space_id}`
        const [taskGenBefore] = yield* sql<{ readonly generation: number }>`
          SELECT generation FROM space_tasks WHERE item_id = ${actTask?.item_id ?? ""}`
        yield* spaces.update(actSpace.space_id, {
          expected: { kind: SPACE_EXPECTED.latest },
          changes: [{ kind: SPACE_CHANGE.proactivity, proactivity: SPACE_PROACTIVITY.notify }]
        })
        const [genAfter] = yield* sql<{ readonly policy_generation: number }>`
          SELECT policy_generation FROM spaces WHERE space_id = ${actSpace.space_id}`
        const [taskGenAfter] = yield* sql<{ readonly generation: number }>`
          SELECT generation FROM space_tasks WHERE item_id = ${actTask?.item_id ?? ""}`
        expect(genAfter?.policy_generation).toBe(genBefore?.policy_generation)
        expect(taskGenAfter?.generation).toBe(taskGenBefore?.generation)
      })
    )
  })

  it("post_prep publishes once with editable draft card on findings, and leaves zero messages on no_change", async () => {
    await withTempDatabase(
      Effect.gen(function* () {
        const { sql, spaces, enqueuePrep, drain, posts } = yield* postSetup
        const catalog = yield* AutomationCatalog
        const chatWrite = yield* ChatWriteStore
        const queue = yield* AutomationQueue
        const mail = yield* MailStore
        yield* catalog.seedSystemAutomations([postPrepHandler.spec])

        const lab = yield* spaces.create({
          name: "Lab",
          instructions: { kind: SPACE_INSTRUCTIONS_INPUT.written, text: "Training experiments." }
        })

        yield* enqueuePrep(1, {
          spaceId: lab.space_id,
          title: "Check HF logs",
          brief: "Read logs if available.",
          contextNote: "Hugging Face reports judge-reproduce-smoke failed."
        })
        yield* enqueuePrep(2, {
          spaceId: lab.space_id,
          title: "Draft reply to Alice",
          brief: "Pull prior benchmark notes and draft.",
          contextNote: "Alice emailed asking for the benchmark numbers."
        })
        const [labConv] = yield* sql<{ readonly session_id: string }>`
          SELECT session_id FROM space_conversations WHERE space_id = ${lab.space_id}`
        if (labConv === undefined) throw new Error("Expected Lab Space conversation")
        const labSessionId = labConv.session_id

        expect(
          yield* sql`SELECT message_id FROM session_messages WHERE session_id = ${labSessionId}`
        ).toEqual([])

        const claimPrep = () =>
          Effect.promise(() =>
            queue.jobs.claim({ now: Date.now() + 60_000, limit: 1, leaseDurationMs: 60_000 })
          ).pipe(Effect.map((leases) => leases[0]))

        const silentLease = yield* claimPrep()
        if (silentLease === undefined) throw new Error("Expected first post_prep lease")
        const silentRunner = makePostPrepRunner({
          chat: {
            startAutomation: (input) =>
              Effect.gen(function* () {
                const started = yield* startChat(input.sessionId, input.clientId, {
                  automation: {
                    automationId: input.automation.automationId,
                    attemptId: input.automation.attemptId,
                    lease: input.lease
                  }
                })
                yield* sql`UPDATE chat_runs
                  SET metadata_json = json_set(metadata_json, '$.no_change_reason', 'No Hugging Face integration.')
                  WHERE run_id = ${started.runId}`
                yield* chatWrite.finish({
                  runId: started.runId,
                  messages: [
                    ...started.activeMessages,
                    {
                      message_id: `${input.clientId}-answer`,
                      role: ROLE.assistant,
                      content: "No logs accessible.",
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
          },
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
        const silentOutcome = yield* silentRunner(renderAutomationJob(silentLease))
        expect(silentOutcome).toMatchObject({ status: "ended", outcome: "no_change" })
        yield* Effect.promise(() =>
          queue.jobs.complete({
            ...silentLease,
            completedAt: silentLease.expiresAt - 1_000,
            result: silentOutcome
          })
        )

        const messagesAfterSilent = yield* sql<{ readonly message_id: string }>`
          SELECT message_id FROM session_messages WHERE session_id = ${labSessionId}
          ORDER BY seq`
        expect(messagesAfterSilent).toEqual([])

        const draftLease = yield* claimPrep()
        if (draftLease === undefined) throw new Error("Expected second post_prep lease")
        const draftRunner = makePostPrepRunner({
          chat: {
            startAutomation: (input) =>
              Effect.gen(function* () {
                const started = yield* startChat(input.sessionId, input.clientId, {
                  automation: {
                    automationId: input.automation.automationId,
                    attemptId: input.automation.attemptId,
                    lease: input.lease
                  }
                })
                yield* sql`INSERT INTO tool_calls (
                    run_id, session_id, tool_call_id, tool_name, arguments_json,
                    changes_state, status, result_json, started_at, ended_at
                  ) VALUES (
                    ${started.runId}, ${input.sessionId}, 'tc-draft-1', 'email_compose',
                    '{}', 1, 'completed', '{"content":"Draft ready","preview":"Draft ready"}', ${AT}, ${AT}
                  )`
                yield* mail.create({
                  sessionId: input.sessionId,
                  runId: started.runId,
                  toolCallId: "tc-draft-1",
                  content: {
                    account: "",
                    to: "alice@acme.com",
                    cc: "",
                    subject: "Re: Benchmark numbers",
                    body: "Hi Alice, latest score is 91.2%."
                  },
                  reply: null
                })
                yield* chatWrite.finish({
                  runId: started.runId,
                  messages: [
                    ...started.activeMessages,
                    {
                      message_id: `${input.clientId}-answer`,
                      role: ROLE.assistant,
                      content: "Prepared a reply draft with the latest benchmark score (91.2%).",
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
          },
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
        const draftOutcome = yield* draftRunner(renderAutomationJob(draftLease))
        expect(draftOutcome).toMatchObject({ status: "ended", outcome: "finished" })
        const [queuedRow] = yield* sql<{ readonly status: string }>`
          SELECT status FROM post_preps WHERE title = 'Draft reply to Alice'`
        expect(queuedRow?.status).toBe("queued")
        expect(yield* drain).toBe(1)

        const [deliveredRow] = yield* sql<{ readonly status: string }>`
          SELECT status FROM post_preps WHERE title = 'Draft reply to Alice'`
        expect(deliveredRow?.status).toBe("delivered")

        const sharedDrafts = yield* mail.list(labSessionId)
        expect(sharedDrafts).toHaveLength(1)
        expect(sharedDrafts[0]?.content.to).toBe("alice@acme.com")

        const publishedMessages = yield* sql<{ readonly message_json: string }>`
          SELECT message_json FROM session_messages
          WHERE session_id = ${labSessionId}
          ORDER BY seq`
        expect(publishedMessages).toHaveLength(1)
        const parsedReply = JSON.parse(publishedMessages[0]?.message_json ?? "{}")
        expect(parsedReply.content).toContain("91.2%")
        expect(parsedReply.post?.automation_id).toBe(postPrepHandler.spec.automationId)

        expect(
          yield* sql`SELECT item_id FROM space_tasks WHERE space_id = ${lab.space_id}`
        ).toEqual([])
      })
    )
  })

  it("refuses askQuestion from prep runs and cancels Tasks cleanly via question cancel answer", async () => {
    await withTempDatabase(
      Effect.gen(function* () {
        const { sql, spaces, post, enqueuePrep, drain, posts } = yield* postSetup
        const catalog = yield* AutomationCatalog
        const queue = yield* AutomationQueue
        const work = yield* WorkStore
        yield* catalog.seedSystemAutomations([postPrepHandler.spec])

        const prepSpace = yield* spaces.create({
          name: "Lab",
          instructions: { kind: SPACE_INSTRUCTIONS_INPUT.unwritten }
        })
        const actSpace = yield* spaces.create({
          name: "Ops",
          instructions: { kind: SPACE_INSTRUCTIONS_INPUT.unwritten }
        })
        yield* spaces.update(actSpace.space_id, {
          expected: { kind: SPACE_EXPECTED.latest },
          changes: [{ kind: SPACE_CHANGE.proactivity, proactivity: SPACE_PROACTIVITY.act }]
        })
        yield* post(1, {
          spaceId: actSpace.space_id,
          text: "Deploy failed.",
          task: { title: "Investigate deploy failure", brief: "Check logs." }
        })
        yield* enqueuePrep(2, {
          spaceId: prepSpace.space_id,
          title: "Prep HF failure",
          brief: "Check if logs exist.",
          contextNote: "HF job failed."
        })
        expect(yield* drain).toBe(1)

        const [task] = yield* sql<{ readonly item_id: string }>`
          SELECT item_id FROM space_tasks WHERE space_id = ${actSpace.space_id}`
        if (task === undefined) throw new Error("Expected Task in Act Space")

        const claimed = yield* Effect.promise(() =>
          queue.jobs.claim({ now: Date.now() + 60_000, limit: 10, leaseDurationMs: 60_000 })
        )
        const prepLease = claimed.find(
          (lease) => lease.payload.automationId === postPrepHandler.spec.automationId
        )
        const taskLease = claimed.find((lease) => lease.payload.taskItemId === task.item_id)
        if (prepLease === undefined || taskLease === undefined)
          throw new Error("Expected both prep and task leases")

        const prepSessionId = yield* queue.prepareRunSession(renderAutomationJob(prepLease))
        const prepStarted = yield* startChat(prepSessionId, "prep-run-client", {
          automation: {
            automationId: prepLease.payload.automationId,
            attemptId: prepLease.payload.automationRunId,
            lease: { id: prepLease.id, token: prepLease.token }
          }
        })
        const prepAskError = yield* work
          .askQuestion({
            runId: prepStarted.runId,
            toolCallId: "tc-prep-ask",
            content: { prompt: "Paste logs?", detail: null, choices: [] }
          })
          .pipe(Effect.flip)
        expect(prepAskError).toMatchObject({ reason: "invalid" })

        const taskSessionId = taskLease.payload.sessionId
        if (taskSessionId === null) throw new Error("Expected Task sessionId")
        const taskStarted = yield* startChat(taskSessionId, "task-run-client", {
          automation: {
            automationId: taskLease.payload.automationId,
            attemptId: taskLease.payload.automationRunId,
            lease: { id: taskLease.id, token: taskLease.token }
          }
        })
        const q1 = yield* work.askQuestion({
          runId: taskStarted.runId,
          toolCallId: "tc-ask-1",
          content: { prompt: "Share the traceback?", detail: null, choices: [] }
        })
        const q2 = yield* work.askQuestion({
          runId: taskStarted.runId,
          toolCallId: "tc-ask-2",
          content: { prompt: "Which environment?", detail: null, choices: [] }
        })

        const cancelled = yield* work.resolveQuestion({
          questionId: q1.question_id,
          input: { client_id: "user-cancel-1", answer: { kind: RUN_QUESTION_ANSWER.cancel } }
        })
        expect(cancelled.resolution?.answer).toEqual({ kind: RUN_QUESTION_ANSWER.cancel })

        const [updatedTask] = yield* sql<{ readonly status: string }>`
          SELECT status FROM space_tasks WHERE item_id = ${task.item_id}`
        expect(updatedTask?.status).toBe("cancelled")

        const [secondRow] = yield* sql<{ readonly closed_at: string | null }>`
          SELECT closed_at FROM run_questions WHERE question_id = ${q2.question_id}`
        expect(secondRow?.closed_at).not.toBeNull()

        const triage = yield* posts.triageContext()
        expect(triage).toContain("Deploy failed.")
        expect(triage).toContain("cancelled by user")
        expect(triage).toContain("Investigate deploy failure")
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

        yield* catalog.seedSystemAutomations([eventsHandler.spec, postPrepHandler.spec])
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

        const prepContent = JSON.stringify({
          space_id: workSpace.space_id,
          space_ref: workSpace.space_ref,
          title: "Prep for Q4 Architecture Review",
          brief: "Pull recent architecture notes and open threads from Alice and Bob.",
          context_note: "Q4 Architecture Review starts in 55 minutes with Alice and Bob."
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
              VALUES (${started.runId}, ${input.sessionId}, 'tc-cal-1', 'prepare_privately',
                '{}', 0, 'completed',
                ${JSON.stringify({ content: prepContent, preview: "Private preparation queued", is_error: false })},
                ${AT}, ${AT})`
            yield* chatWrite.finish({
              runId: started.runId,
              messages: [
                ...started.activeMessages,
                {
                  message_id: `${input.clientId}-answer`,
                  role: ROLE.assistant,
                  content: "Queued private prep.",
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
        expect(pending).toHaveLength(0)

        const tasks = yield* sql<{ readonly item_id: string }>`
          SELECT item_id FROM space_tasks WHERE space_id = ${workSpace.space_id}`
        expect(tasks).toEqual([])

        const preps = yield* sql<{ readonly title: string; readonly status: string }>`
          SELECT title, status FROM post_preps WHERE space_id = ${workSpace.space_id}`
        expect(preps).toEqual([
          {
            title: "Prep for Q4 Architecture Review",
            status: "pending"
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

        yield* catalog.seedSystemAutomations([eventsHandler.spec, postPrepHandler.spec])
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
