import { APPROVAL_MODE } from "@arden-hq/protocol/permissions"
import { INTERACTION_KIND, INTERACTION_SOURCE, ROLE } from "@arden-hq/std/message-vocabulary"
import { Effect } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { expect, it } from "vitest"
import { ACTOR } from "../src/execution/authority.js"
import { ChatWriteStore } from "../src/persistence/chat/store.js"
import type { OfferChoice } from "../src/persistence/permissions/offer.js"
import { SessionStore } from "../src/persistence/sessions/store.js"
import { SpaceStore } from "../src/persistence/spaces/store.js"
import { BUDGET_SPENT, readTaskDirection } from "../src/persistence/sqlite/task-next-move.js"
import { DeferredToolCalls } from "../src/persistence/tools/deferred.js"
import { ToolExecutionStore } from "../src/persistence/tools/store.js"
import { WorkStore } from "../src/persistence/work/store.js"
import { taskDirectionReceipt } from "../src/persistence/work/task-direction.js"
import { workTools } from "../src/tools/work.js"
import { withTempDatabase } from "./fixtures/temp-database.js"
import { runAuthority, serverRunContext } from "./kit.js"

const AT = "2026-12-08T10:00:00.000Z"

const EVERYWHERE: OfferChoice = {
  id: "everywhere",
  principal: null,
  label: "Everywhere",
  detail: "Every chat and Automation"
}

const seedTaskRun = Effect.gen(function* () {
  const spaces = yield* SpaceStore
  const sessions = yield* SessionStore
  const work = yield* WorkStore
  const chat = yield* ChatWriteStore
  const sql = yield* SqlClient.SqlClient
  const space = yield* spaces.create({
    name: "Research",
    instructions: { kind: "unwritten" }
  })
  const session = yield* sessions.create({
    name: "Long run",
    spaceId: space.space_id
  })
  const task = yield* work.createInChat(session.sessionId, {
    request: "Ship report\nGather notes and send summary"
  })
  const started = yield* chat.start({
    sessionId: session.sessionId,
    clientId: "turn-1",
    requestHash: "turn-1",
    assistantMessageId: "reply-1",
    continuesTask: { itemId: task.item_id },
    message: {
      message_id: "turn-1",
      client_id: "turn-1",
      role: ROLE.user,
      content: "Work on Ship report",
      created_at: AT
    }
  })
  if (started._tag !== "Started") return yield* Effect.die("Expected a started Run")
  return {
    spaceId: space.space_id,
    sessionId: session.sessionId,
    taskId: task.item_id,
    runId: started.runId,
    activeMessages: started.activeMessages
  }
})

it("permission offers and task contract proposals do not block Task wakes, while ordinary questions do", async () => {
  const result = await withTempDatabase(
    Effect.gen(function* () {
      const work = yield* WorkStore
      const { sessionId, taskId, runId } = yield* seedTaskRun

      yield* work.askQuestion({
        runId,
        toolCallId: "offer-1",
        content: {
          prompt: "Always allow browser?",
          detail: null,
          choices: [{ id: EVERYWHERE.id, label: EVERYWHERE.label, detail: EVERYWHERE.detail }]
        },
        permissionOffer: {
          change: { kind: "tool", tool: "browser_act", decision: "approve" },
          serverName: null,
          source: { kind: "message" },
          choices: [EVERYWHERE]
        }
      })

      yield* work.askQuestion({
        runId,
        toolCallId: "proposal-1",
        content: {
          prompt: "Save this rule?",
          detail: null,
          choices: [{ id: "save", label: "Save" }]
        },
        contractProposal: {
          itemId: taskId,
          change: { kind: "add", line: { kind: "rule", text: "Keep updates concise" } }
        }
      })

      const runnableWithOffers = yield* work.nextInChat({ sessionId })

      const question = yield* work.askQuestion({
        runId,
        toolCallId: "ask-1",
        content: {
          prompt: "Include appendix?",
          detail: null,
          choices: [
            { id: "yes", label: "Yes" },
            { id: "no", label: "No" }
          ]
        }
      })

      const runnableWithQuestion = yield* work.nextInChat({ sessionId })

      yield* work.resolveQuestion({
        questionId: question.question_id,
        input: { client_id: "ans-1", answer: { kind: "choice", choice_id: "yes" } }
      })

      const runnableWhileAnswerPending = yield* work.nextInChat({ sessionId })
      const sql = yield* SqlClient.SqlClient
      yield* sql`UPDATE automation_deliveries SET status = 'delivered'
        WHERE status = 'pending' AND json_extract(payload, '$.questionId') = ${question.question_id}`

      const runnableAfterAnswer = yield* work.nextInChat({ sessionId })

      return {
        runnableWithOffers: runnableWithOffers?.itemId ?? null,
        runnableWithQuestion: runnableWithQuestion?.itemId ?? null,
        runnableWhileAnswerPending: runnableWhileAnswerPending?.itemId ?? null,
        runnableAfterAnswer: runnableAfterAnswer?.itemId ?? null,
        taskId
      }
    })
  )

  expect(result).toEqual({
    runnableWithOffers: result.taskId,
    runnableWithQuestion: null,
    runnableWhileAnswerPending: null,
    runnableAfterAnswer: result.taskId,
    taskId: result.taskId
  })
})

it("parks a Task on waiting_on you when no independent work remains while a deferred approval is open, and unblocks when decided", async () => {
  const result = await withTempDatabase(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const chat = yield* ChatWriteStore
      const tools = yield* ToolExecutionStore
      const deferred = yield* DeferredToolCalls
      const { sessionId, taskId, runId, activeMessages } = yield* seedTaskRun

      yield* chat.finish({
        runId,
        messages: [
          ...activeMessages,
          {
            message_id: "reply-1",
            role: ROLE.assistant,
            content: "Started work.",
            created_at: "2026-12-08T10:01:00.000Z"
          }
        ]
      })

      const followUp = yield* chat.start({
        sessionId,
        clientId: "turn-2",
        requestHash: "turn-2",
        assistantMessageId: "reply-2",
        continuesTask: { itemId: taskId, afterRunId: runId },
        message: {
          message_id: "turn-2",
          client_id: "turn-2",
          role: ROLE.interaction,
          kind: INTERACTION_KIND.instruction,
          from: { source: INTERACTION_SOURCE.harness, id: `task:${taskId}` },
          content: "Keep working on Ship report",
          created_at: "2026-12-08T10:04:00.000Z"
        }
      })
      if (followUp._tag !== "Started") return yield* Effect.die("Expected a follow-up Run")

      const direction = yield* readTaskDirection(sql, taskId)
      if (direction === undefined) return yield* Effect.die("Expected Task direction")
      yield* tools.begin(
        {
          runId: followUp.runId,
          sessionId,
          toolCallId: "send-1",
          toolName: "gmail_send",
          arguments: { to: "sam@example.com" },
          changesState: true,
          effect: "external"
        },
        { plan: { kind: "turn", shown: taskDirectionReceipt(direction) } }
      )
      const deferredOutcome = yield* deferred.defer({
        call: {
          runId: followUp.runId,
          sessionId,
          toolCallId: "send-1",
          toolName: "gmail_send",
          arguments: { to: "sam@example.com" },
          changesState: true
        },
        prompt: {
          reason: "approval",
          preview: "Send email to Sam"
        }
      })
      expect(deferredOutcome).toBe("published")

      yield* sql`DELETE FROM automation_event_queue`
      yield* chat.finish({
        runId: followUp.runId,
        messages: [
          ...followUp.activeMessages,
          {
            message_id: "reply-2",
            role: ROLE.assistant,
            content: "Waiting on approval.",
            created_at: "2026-12-08T10:05:00.000Z"
          }
        ]
      })

      const [parked] = yield* sql<{
        readonly blocked: number
        readonly waiting_on: string | null
        readonly next_attempt_at: string | null
      }>`SELECT blocked, waiting_on, next_attempt_at FROM space_tasks WHERE item_id = ${taskId}`

      yield* deferred.decide({
        runId: followUp.runId,
        toolCallId: "send-1",
        approved: false,
        result: ""
      })

      const [afterDecide] = yield* sql<{
        readonly blocked: number
        readonly waiting_on: string | null
      }>`SELECT blocked, waiting_on FROM space_tasks WHERE item_id = ${taskId}`
      const [queuedWake] = yield* sql<{ readonly count: number }>`
        SELECT COUNT(*) AS count FROM automation_event_queue WHERE task_id = ${`task:${taskId}`}`

      return { parked, afterDecide, queuedWakeCount: queuedWake?.count ?? 0 }
    })
  )

  expect(result).toEqual({
    parked: { blocked: 1, waiting_on: "you", next_attempt_at: null },
    afterDecide: { blocked: 0, waiting_on: null },
    queuedWakeCount: 1
  })
})

it("continue-without-answer question timer keeps the card open, unblocks Task wakes, and accepts a late reply", async () => {
  const result = await withTempDatabase(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const work = yield* WorkStore
      const { sessionId, taskId, runId } = yield* seedTaskRun

      const asked = yield* work.askQuestion({
        runId,
        toolCallId: "ask-free-1",
        content: {
          prompt: "Any extra recipients for the report?",
          detail: null,
          choices: []
        },
        timeout: { seconds: 180, fallbackChoiceId: null }
      })

      const runnableWhilePending = yield* work.nextInChat({ sessionId })

      yield* sql`UPDATE run_question_timers
        SET expires_at = '2020-01-01T00:00:00.000Z'
        WHERE question_id = ${asked.question_id}`

      yield* work.expireQuestions()

      const afterExpiryList = yield* work.questions({
        filter: { kind: "session", session_id: sessionId },
        page: { kind: "first" },
        limit: 10
      })
      const afterExpiry = afterExpiryList.questions.find(
        (item) => item.question_id === asked.question_id
      )
      const runnableWhileTimeoutPending = yield* work.nextInChat({ sessionId })
      const timeoutDeliveries = yield* work.pendingDeliveries()

      const freshBlocking = yield* work.askQuestion({
        runId,
        toolCallId: "ask-blocking-after-elapsed",
        reuseOpenTaskQuestion: true,
        content: {
          prompt: "Confirm recipient list before sending?",
          detail: null,
          choices: [{ id: "confirm", label: "Confirm" }]
        }
      })

      const lateAnswered = yield* work.resolveQuestion({
        questionId: asked.question_id,
        input: {
          client_id: "late-1",
          answer: { kind: "text", text: "Add alex@example.com too." }
        }
      })

      const pendingAfterAnswer = yield* work.pendingDeliveries()
      const afterLateReplyList = yield* work.questions({
        filter: { kind: "session", session_id: sessionId },
        state: "all",
        page: { kind: "first" },
        limit: 10
      })
      yield* sql`UPDATE run_questions SET closed_at = '2026-12-08T10:06:00.000Z'
        WHERE question_id = ${freshBlocking.question_id}`
      yield* sql`UPDATE automation_deliveries SET status = 'delivered'
        WHERE status = 'pending' AND json_extract(payload, '$.questionId') = ${asked.question_id}`
      const runnableAfterDelivery = yield* work.nextInChat({ sessionId })

      return {
        runnableWhilePending: runnableWhilePending?.itemId ?? null,
        afterExpiryStatus: afterExpiry?.status ?? null,
        afterExpiryTimerStatus: afterExpiry?.timer?.status ?? null,
        afterExpiryFallback: afterExpiry?.timer?.fallback_choice_id,
        runnableWhileTimeoutPending: runnableWhileTimeoutPending?.itemId ?? null,
        runnableAfterDelivery: runnableAfterDelivery?.itemId ?? null,
        timeoutDeliveryCount: timeoutDeliveries.length,
        reusedElapsedQuestion: freshBlocking.question_id === asked.question_id,
        lateStatus: lateAnswered.status,
        pendingTimeoutsAfterAnswer: pendingAfterAnswer.filter(
          (item) => item.payload.kind === "answer" && item.payload.timeout === true
        ).length,
        pendingAnswersAfterAnswer: pendingAfterAnswer.filter(
          (item) => item.payload.kind === "answer" && item.payload.timeout !== true
        ).length,
        listedCount: afterLateReplyList.questions.filter(
          (item) => item.question_id === asked.question_id
        ).length,
        taskId
      }
    })
  )

  expect(result).toEqual({
    runnableWhilePending: null,
    afterExpiryStatus: "open",
    afterExpiryTimerStatus: "elapsed",
    afterExpiryFallback: null,
    runnableWhileTimeoutPending: null,
    runnableAfterDelivery: result.taskId,
    timeoutDeliveryCount: 1,
    reusedElapsedQuestion: false,
    lateStatus: "resolved",
    pendingTimeoutsAfterAnswer: 0,
    pendingAnswersAfterAnswer: 1,
    listedCount: 1,
    taskId: result.taskId
  })
})

it("promotes a timed-out Task approval to deferred and lets the paused run resume while keeping the card actionable", async () => {
  const result = await withTempDatabase(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const chat = yield* ChatWriteStore
      const tools = yield* ToolExecutionStore
      const deferred = yield* DeferredToolCalls
      const { sessionId, taskId, runId } = yield* seedTaskRun

      const direction = yield* readTaskDirection(sql, taskId)
      if (direction === undefined) return yield* Effect.die("Expected Task direction")
      const identity = {
        runId,
        sessionId,
        toolCallId: "mail-1",
        toolName: "gmail_send",
        arguments: { to: "sam@example.com" },
        changesState: true,
        effect: "external" as const
      }
      yield* tools.begin(identity, {
        plan: { kind: "turn", shown: taskDirectionReceipt(direction) }
      })
      yield* tools.pause(identity, { reason: "approval", preview: "Send email to Sam" })
      yield* sql`UPDATE pending_approvals
        SET payload_json = json_set(
          payload_json,
          '$.rule_places', json('[{"kind":"everywhere"}]'),
          '$.can_attach_folder_to_space', json('true')
        )
        WHERE run_id = ${runId} AND tool_call_id = 'mail-1'`

      const [beforeExpiry] = yield* sql<{
        readonly delivery_mode: string
        readonly expires_at: string | null
      }>`SELECT delivery_mode, expires_at FROM pending_approvals WHERE run_id = ${runId} AND tool_call_id = 'mail-1'`

      yield* sql`UPDATE pending_approvals
        SET requested_at = '2019-12-31T23:55:00.000Z', expires_at = '2020-01-01T00:00:00.000Z'
        WHERE run_id = ${runId} AND tool_call_id = 'mail-1'`

      const expired = yield* tools.expireApprovals()
      const [afterExpiry] = yield* sql<{
        readonly delivery_mode: string
        readonly status: string
        readonly expires_at: string | null
        readonly has_rule_places: number
        readonly has_attach_folder: number
      }>`SELECT delivery_mode, status, expires_at,
          json_extract(payload_json, '$.rule_places') IS NOT NULL AS has_rule_places,
          json_extract(payload_json, '$.can_attach_folder_to_space') IS NOT NULL AS has_attach_folder
        FROM pending_approvals WHERE run_id = ${runId} AND tool_call_id = 'mail-1'`

      const resumed = yield* chat.claimResume(runId)
      const decided = yield* deferred.decide({
        runId,
        toolCallId: "mail-1",
        approved: false,
        result: ""
      })

      return {
        beforeMode: beforeExpiry?.delivery_mode ?? null,
        hadExpiry: beforeExpiry?.expires_at !== null,
        readyRunIds: expired.readyRunIds,
        afterExpiry,
        resumedRunId: resumed?.runId ?? null,
        decidedKind: decided.kind,
        runId
      }
    })
  )

  expect(result).toEqual({
    beforeMode: "pause",
    hadExpiry: true,
    readyRunIds: [result.runId],
    afterExpiry: {
      delivery_mode: "deferred",
      status: "pending",
      expires_at: null,
      has_rule_places: 0,
      has_attach_folder: 0
    },
    resumedRunId: result.runId,
    decidedKind: "settled",
    runId: result.runId
  })
})

it("times out live-state Task approvals without leaving a deferred card, and never expires ordinary chat approvals", async () => {
  const result = await withTempDatabase(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const chat = yield* ChatWriteStore
      const sessions = yield* SessionStore
      const tools = yield* ToolExecutionStore
      const { sessionId, runId } = yield* seedTaskRun

      const liveIdentity = {
        runId,
        sessionId,
        toolCallId: "click-1",
        toolName: "browser_act",
        arguments: { action: "click" },
        changesState: true,
        effect: "external" as const
      }
      yield* tools.begin(liveIdentity)
      yield* tools.pause(liveIdentity, {
        reason: "approval",
        preview: "Click Submit",
        data: { refuse_unattended: true }
      })
      yield* sql`UPDATE pending_approvals
        SET requested_at = '2019-12-31T23:55:00.000Z', expires_at = '2020-01-01T00:00:00.000Z'
        WHERE run_id = ${runId} AND tool_call_id = 'click-1'`

      const expired = yield* tools.expireApprovals()
      const [liveRow] = yield* sql<{
        readonly delivery_mode: string
        readonly status: string
      }>`SELECT delivery_mode, status FROM pending_approvals WHERE run_id = ${runId} AND tool_call_id = 'click-1'`

      const plainSession = yield* sessions.create({ name: "Plain chat" })
      const plainRun = yield* chat.start({
        sessionId: plainSession.sessionId,
        clientId: "plain-1",
        requestHash: "plain-1",
        assistantMessageId: "plain-reply-1",
        message: {
          message_id: "plain-1",
          client_id: "plain-1",
          role: ROLE.user,
          content: "Send this email",
          created_at: AT
        }
      })
      if (plainRun._tag !== "Started") return yield* Effect.die("Expected plain run")
      const plainIdentity = {
        runId: plainRun.runId,
        sessionId: plainSession.sessionId,
        toolCallId: "plain-mail-1",
        toolName: "gmail_send",
        arguments: { to: "sam@example.com" },
        changesState: true,
        effect: "external" as const
      }
      yield* tools.begin(plainIdentity)
      yield* tools.pause(plainIdentity, { reason: "approval", preview: "Send email" })
      const [plainApproval] = yield* sql<{
        readonly expires_at: string | null
      }>`SELECT expires_at FROM pending_approvals WHERE run_id = ${plainRun.runId} AND tool_call_id = 'plain-mail-1'`

      return {
        readyRunIds: expired.readyRunIds,
        liveRow,
        plainExpiresAt: plainApproval?.expires_at ?? null,
        runId
      }
    })
  )

  expect(result).toEqual({
    readyRunIds: [result.runId],
    liveRow: { delivery_mode: "pause", status: "rejected" },
    plainExpiresAt: null,
    runId: result.runId
  })
})

it("keeps ordinary chat questions untimed, keeps focus choices blocking, and preserves budget-stop blocks", async () => {
  const result = await withTempDatabase(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const chat = yield* ChatWriteStore
      const sessions = yield* SessionStore
      const work = yield* WorkStore
      const tools = yield* workTools
      const askUser = tools.find((tool) => tool.definition.name === "ask_user")
      if (askUser === undefined) return yield* Effect.die("Expected ask_user tool")

      const plainSession = yield* sessions.create({ name: "Plain chat" })
      const plainRun = yield* chat.start({
        sessionId: plainSession.sessionId,
        clientId: "plain-ask-1",
        requestHash: "plain-ask-1",
        assistantMessageId: "plain-ask-reply-1",
        message: {
          message_id: "plain-ask-1",
          client_id: "plain-ask-1",
          role: ROLE.user,
          content: "Help me pick a title",
          created_at: AT
        }
      })
      if (plainRun._tag !== "Started") return yield* Effect.die("Expected plain run")

      const plainAuthority = runAuthority({
        owns: {
          session_id: plainSession.sessionId,
          space_id: null,
          automation_id: null,
          chain_depth: 0,
          task_item_id: null
        }
      })
      yield* Effect.tryPromise(() =>
        askUser.execute(
          {
            prompt: "Which title do you prefer?",
            choices: [{ label: "Short" }, { label: "Long" }]
          },
          {
            run: serverRunContext({
              runId: plainRun.runId,
              sessionId: plainSession.sessionId,
              authority: plainAuthority,
              approvalMode: APPROVAL_MODE.safe
            }),
            toolCallId: "plain-q-1",
            messages: [],
            signal: new AbortController().signal
          }
        )
      )
      const [plainQuestion] = (yield* work.questions({
        filter: { kind: "session", session_id: plainSession.sessionId },
        page: { kind: "first" },
        limit: 10
      })).questions

      const { spaceId, taskId, runId } = yield* seedTaskRun

      const budgetQuestion = yield* work.askQuestion({
        runId,
        toolCallId: "budget-q-1",
        content: {
          prompt: "Need extra notes?",
          detail: null,
          choices: [{ id: "no", label: "No" }]
        }
      })
      yield* sql`UPDATE space_tasks SET blocked = 1, waiting_on = 'you' WHERE item_id = ${taskId}`
      yield* sql`INSERT INTO space_task_events (space_id, item_id, run_ref, operation_index, event_type, summary, created_at)
        VALUES (${spaceId}, ${taskId}, ${runId}, NULL, 'blocked', ${BUDGET_SPENT}, ${AT})`

      yield* work.resolveQuestion({
        questionId: budgetQuestion.question_id,
        input: { client_id: "budget-ans-1", answer: { kind: "choice", choice_id: "no" } }
      })
      const [budgetTask] = yield* sql<{
        readonly blocked: number
        readonly waiting_on: string | null
      }>`SELECT blocked, waiting_on FROM space_tasks WHERE item_id = ${taskId}`

      return {
        plainHasTimer: plainQuestion?.timer !== undefined,
        plainActor: plainAuthority.actor.kind === ACTOR.person,
        budgetTask
      }
    })
  )

  expect(result).toEqual({
    plainHasTimer: false,
    plainActor: true,
    budgetTask: { blocked: 1, waiting_on: "you" }
  })
})

it("ask_user rejects unknown parameters instead of silently dropping them", async () => {
  const outcome = await withTempDatabase(
    Effect.gen(function* () {
      const work = yield* WorkStore
      const sessions = yield* SessionStore
      const chat = yield* ChatWriteStore
      const tools = yield* workTools
      const askUser = tools.find((tool) => tool.definition.name === "ask_user")
      if (askUser === undefined) return yield* Effect.die("Expected ask_user tool")
      const session = yield* sessions.create({ name: "Strict ask" })
      const started = yield* chat.start({
        sessionId: session.sessionId,
        clientId: "strict-1",
        requestHash: "strict-1",
        assistantMessageId: "strict-reply-1",
        message: {
          message_id: "strict-1",
          client_id: "strict-1",
          role: ROLE.user,
          content: "Review my CV",
          created_at: AT
        }
      })
      if (started._tag !== "Started") return yield* Effect.die("Expected a started Run")
      const result = yield* Effect.tryPromise(() =>
        askUser.execute(
          {
            prompt: "Review it in a separate chat or continue here?",
            detail: null,
            focus_target: { kind: "create", name: "CV review" }
          },
          {
            run: serverRunContext({
              runId: started.runId,
              sessionId: session.sessionId,
              authority: runAuthority({
                actor: { kind: ACTOR.person },
                owns: {
                  session_id: session.sessionId,
                  space_id: null,
                  automation_id: null,
                  chain_depth: 0,
                  task_item_id: null
                }
              }),
              approvalMode: APPROVAL_MODE.safe
            }),
            toolCallId: "strict-q-1",
            messages: [],
            signal: new AbortController().signal
          }
        )
      )
      const questions = (yield* work.questions({
        filter: { kind: "session", session_id: session.sessionId },
        page: { kind: "first" },
        limit: 10
      })).questions
      return { isError: result.is_error, content: result.content, questionCount: questions.length }
    })
  )

  expect(outcome.isError).toBe(true)
  expect(outcome.content).toContain("focus_target")
  expect(outcome.questionCount).toBe(0)
})
