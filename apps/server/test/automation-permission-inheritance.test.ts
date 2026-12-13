import { test, expect } from "vitest"
import { Effect } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { journalRecordsSql } from "@arden-hq/journal/effect"
import { SessionStore } from "../src/persistence/sessions/store.js"
import { SpaceStore } from "../src/persistence/spaces/store.js"
import { SESSION_LIFECYCLE_STREAM_ID } from "../src/persistence/sessions/events.js"
import { withTempDatabase } from "./fixtures/temp-database.js"
import { changes, newAutomation, everyTrigger } from "./fixtures/automation-input.js"
import { AutomationCatalog } from "../src/persistence/automations/catalog.js"
import { AutomationQueue } from "../src/persistence/automations/queue.js"
import { AutomationId } from "../src/persistence/automations/model.js"
import { ChatWriteStore } from "../src/persistence/chat/store.js"
import { RunQueries } from "../src/persistence/runs/queries.js"
import { ToolExecutionStore } from "../src/persistence/tools/store.js"
import { ApprovalPolicyStore } from "../src/persistence/permissions/approval-policy.js"
import { PermissionRules } from "../src/persistence/permissions/rules.js"
import { makeToolApprovalPolicy, toolRule, reachOf } from "../src/tools/approval-policy.js"
import { decide } from "../src/execution/decide.js"
import { call, tool } from "./authority-decide-kit.js"
import { scopedToolNames } from "../src/tools/tool-scopes.js"
import type { RuleDecision, RuleList } from "../src/persistence/permissions/rules.js"

test("changing a Chat’s mode or Space publishes one permission refresh for dependent views", async () => {
  await withTempDatabase(
    Effect.gen(function* () {
      const sessions = yield* SessionStore
      const policy = yield* ApprovalPolicyStore
      const sql = yield* SqlClient.SqlClient
      const { sessionId } = yield* sessions.create({ name: "Shared" })
      const events = sql<{ readonly count: number }>`SELECT count(*) AS count
        FROM ${journalRecordsSql(sql)} AS record
        WHERE record.stream_id = ${SESSION_LIFECYCLE_STREAM_ID}
          AND record.event_type = 'entity_changed'
          AND json_extract(record.data_json, '$.kind') = 'permission'`
      const before = (yield* events)[0]?.count ?? 0
      yield* policy.setSession({ sessionId, mode: "read_only" })
      expect((yield* events)[0]?.count).toBe(before + 1)
      yield* policy.setSession({ sessionId, mode: "read_only" })
      expect((yield* events)[0]?.count).toBe(before + 1)
      yield* policy.setSession({ sessionId, mode: "safe" })
      expect((yield* events)[0]?.count).toBe(before + 2)
      const spaces = yield* SpaceStore
      const work = yield* spaces.create({ name: "Work", instructions: { kind: "unwritten" } })
      yield* sessions.moveToSpace(sessionId, work.space_id)
      expect((yield* events)[0]?.count).toBe(before + 3)
    })
  )
})

test("a live automation and its work descendants inherit the same rules without widening research access", async () => {
  await withTempDatabase(
    Effect.gen(function* () {
      const chat = yield* ChatWriteStore
      const catalog = yield* AutomationCatalog
      const queue = yield* AutomationQueue
      const tools = yield* ToolExecutionStore
      const runs = yield* RunQueries
      const policy = yield* ApprovalPolicyStore
      const rules = yield* PermissionRules
      const item = yield* catalog.create(
        newAutomation({
          history: "chat",
          name: "Test fixture",
          prompt: "Review",
          triggers: [everyTrigger("1h")],
          approval_mode: "ask",
          idempotency_key: "1ae997e2-6cd6-493d-888c-149230eaaf57"
        }),
        "owner"
      )
      const automationId = AutomationId.make(item.task_id)
      yield* queue.requestRun(automationId)
      const [lease] = yield* Effect.promise(async () =>
        queue.jobs.claim({
          workerId: "fixture",
          now: Date.now(),
          limit: 1,
          leaseDurationMs: 30000
        })
      )
      if (!lease) throw new Error("Missing Automation lease")
      const sessionId = lease.payload.sessionId
      if (!sessionId) throw new Error("Missing Automation session")
      const parent = yield* chat.start({
        sessionId,
        clientId: "request",
        requestHash: "request",
        assistantMessageId: "answer",
        automationLease: { id: lease.id, token: lease.token },
        automation: { automationId, name: item.name, attemptId: lease.payload.automationRunId },
        automationContextMode: "continue",
        automationPrompt: "Review",
        message: {
          message_id: "request",
          client_id: "request",
          content: "Review",
          created_at: new Date().toISOString(),
          role: "interaction",
          kind: "assignment",
          from: { source: "automation", id: automationId, name: item.name },
          automation: {
            context_mode: "continue",
            task_id: automationId,
            name: item.name,
            prompt: "Review"
          }
        }
      })
      const worker = Effect.fn("Test.worker")(function* (
        parentRun: { runId: string; sessionId: string },
        mode: "work" | "research"
      ) {
        const spawn = {
          runId: parentRun.runId,
          sessionId: parentRun.sessionId,
          toolCallId: `spawn-${mode}`,
          toolName: "spawn_agent",
          changesState: true,
          arguments: { task: "Review", mode }
        }
        yield* tools.begin(spawn)
        const { child } = yield* chat.spawnAgent({ parent: spawn, task: "Review", mode })
        return child
      })
      const root = { runId: parent.runId, sessionId }
      const work = yield* worker(root, "work")
      const research = yield* worker(root, "research")
      const nested = yield* worker(work, "work")
      const approval = makeToolApprovalPolicy({ policy, rules })
      const calendar = tool("calendar_create_event", { action: "write", default_approval: "ask" })
      const send = tool("email_send", { action: "write", default_approval: "ask" })
      const scopeNames = scopedToolNames([calendar, send])
      for (const operation of [calendar, send]) {
        const check = Effect.fn("Test.check")(function* (run: { runId: string }) {
          const authority = yield* runs.authority(run.runId)
          if (!authority) throw new Error("Missing run authority")
          const live = yield* approval.live({ runId: run.runId, authority })
          const rule = toolRule(live, operation.definition)
          const reach = reachOf({ authority, live, tool: operation, scopeNames })
          const result = decide(authority, { ...live, rule }, call(operation, reach))
          expect(authority.owns.automation_id).toBe(automationId)
          expect(live.mode).toBe("ask")
          return result.kind
        })
        const setRule = (list: RuleList, decision: RuleDecision) =>
          rules.save({
            subject: { kind: "tool", tool: operation.definition.name, server: null },
            list,
            decision,
            source: { kind: "settings" }
          })
        const own: RuleList = { kind: "automation", automationId }
        const global: RuleList = { kind: "global" }
        const observed = []
        for (const [base, local] of [
          [undefined, "allow"],
          ["allow", "never"],
          ["allow", "ask"],
          ["ask", "allow"],
          ["never", "allow"]
        ] as const) {
          if (base !== undefined) yield* setRule(global, base)
          yield* setRule(own, local)
          const checks = yield* Effect.forEach([root, work, nested, research], check)
          observed.push(checks)
        }
        expect(observed).toEqual([
          ["allow", "allow", "allow", "deny"],
          ["deny", "deny", "deny", "deny"],
          ["ask", "ask", "ask", "deny"],
          ["ask", "ask", "ask", "deny"],
          ["deny", "deny", "deny", "deny"]
        ])
      }
      yield* catalog.update(automationId, changes({ kind: "prompt", prompt: "Revised" }), "owner")
      for (const target of [root, work, nested]) {
        const authority = yield* runs.authority(target.runId)
        if (!authority) throw new Error("Missing run authority")
        expect((yield* approval.live({ runId: target.runId, authority })).state).toBe("revoked")
      }
    })
  )
})
