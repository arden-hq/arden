import { createToolset, ToolExecutionError } from "@arden-hq/loop"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Layer, Schema } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { expect, it } from "vitest"
import { ChatWriteStore } from "../src/persistence/chat/store.js"
import { ChatEventStore } from "../src/persistence/events/store.js"
import { ApprovalPolicyStore } from "../src/persistence/permissions/approval-policy.js"
import { PermissionRules } from "../src/persistence/permissions/rules.js"
import { SessionStore } from "../src/persistence/sessions/store.js"
import { ToolExecutionStore } from "../src/persistence/tools/store.js"
import { PersistenceWriteQueue } from "../src/persistence/write-queue.js"
import { makeApprovalGate } from "../src/tools/approval-gate.js"
import {
  isHostedToolDenied,
  makeToolApprovalPolicy,
  reachOf
} from "../src/tools/approval-policy.js"
import { RunQueries } from "../src/persistence/runs/queries.js"
import { defineServerTool, type ServerTool } from "../src/tools/define.js"
import { readToolMeta } from "../src/tools/tool-kit.js"
import { scopedToolNames } from "../src/tools/tool-scopes.js"
import { ToolHistoryQueries } from "../src/persistence/tools/history-queries.js"
import { liveMode, serverRunContext } from "./kit.js"
import { sqlitePersistenceLayer, withTempDatabase } from "./fixtures/temp-database.js"
import { decided, report } from "./approval-policy-kit.js"

const capturedPolicy = Effect.fn("test.capturedPolicy")(function* (runId: string) {
  return (yield* (yield* RunQueries).get(runId))?.metadata["run_policy"]
})

const hostedWebSearch: ServerTool = defineServerTool({
  name: "web_search",
  description: "Search the web",
  parameters: Schema.toStandardSchemaV1(Schema.Struct({})),
  metadata: readToolMeta({
    hosted: true,
    display_name: "Web Search",
    kind: "web",
    approval_preview: "Search the public web.",
    source: "_web",
    concurrency_group: "web",
    policy_scope: "external",
    permissions: ["web"],
    open_world: true,
    idempotent: true
  }),
  execute: async () => ({ result: "hosted", preview: "hosted" })
})

const privateSpaceTool: ServerTool = defineServerTool({
  name: "space_private_record",
  description: "Record",
  parameters: Schema.toStandardSchemaV1(Schema.Struct({})),
  metadata: {
    display_name: "Record",
    kind: "tool",
    action: "write",
    source: "_runs",
    effect: "run_record",
    changes_state: false,
    default_approval: "approve",
    concurrency_group: null,
    destructive: false,
    internal_catalog: true,
    private_scope: "space"
  },
  execute: async () => ({ result: "recorded", preview: "recorded" })
})

it("a changed approval mode reaches the run and its agent without resolving pending prompts or changing captured access", async () => {
  const directory = await mkdtemp(join(tmpdir(), "arden-approval-policy-"))
  const persistence = () =>
    sqlitePersistenceLayer({ dataDir: null, filename: join(directory, "arden.db") }).pipe(
      Layer.provide(PersistenceWriteQueue.layer)
    )
  try {
    const seedLayer = persistence()
    await Effect.runPromise(
      Effect.gen(function* () {
        const sessions = yield* SessionStore
        const chat = yield* ChatWriteStore
        const policy = yield* ApprovalPolicyStore
        const rules = yield* PermissionRules
        const executions = yield* ToolExecutionStore
        const toolHistory = yield* ToolHistoryQueries
        const session = yield* sessions.create({ name: "Permission test" })
        const run = yield* chat.start({
          sessionId: session.sessionId,
          clientId: "start",
          requestHash: "start",
          assistantMessageId: "assistant",
          message: {
            message_id: "start",
            client_id: "start",
            role: ROLE.user,
            content: "Publish",
            created_at: new Date().toISOString()
          }
        })
        const spawn = {
          runId: run.runId,
          sessionId: session.sessionId,
          toolCallId: "spawn",
          toolName: "spawn_agent",
          changesState: true,
          arguments: { task: "Check permissions", mode: "research" }
        }
        yield* executions.begin(spawn)
        const { child } = yield* chat.spawnAgent({
          parent: spawn,
          task: "Check permissions",
          mode: "research"
        })
        expect(yield* policy.session(child.sessionId)).toEqual({
          kind: "inherited",
          mode: { kind: "set", approval_mode: "safe" }
        })
        const approval = makeToolApprovalPolicy({ policy, rules })
        const decisions = () => decided(approval, run.runId, report)
        expect(yield* decisions()).toBe("ask")
        expect(yield* decided(approval, run.runId, privateSpaceTool)).toBe("deny")
        const before = yield* capturedPolicy(run.runId)
        const identity = {
          runId: run.runId,
          sessionId: session.sessionId,
          toolCallId: "publish",
          toolName: "wiki_publish_report",
          changesState: true,
          arguments: {}
        }
        yield* executions.begin(identity)
        yield* executions.pause(identity, { reason: "approval", preview: "Publish" })
        yield* policy.setSession({ sessionId: session.sessionId, mode: "allow" })
        expect(yield* liveMode(run.runId)).toBe("allow")
        expect(yield* capturedPolicy(run.runId)).toEqual(before)
        expect(yield* liveMode(child.runId)).toBe("allow")
        expect(yield* policy.session(child.sessionId)).toEqual({
          kind: "inherited",
          mode: { kind: "set", approval_mode: "allow" }
        })
        const off = yield* rules.save({
          subject: { kind: "tool", tool: "wiki_publish_report", server: null },
          list: { kind: "global" },
          decision: "never",
          source: { kind: "settings" }
        })
        const hostedOff = yield* rules.save({
          subject: { kind: "tool", tool: "web_search", server: null },
          list: { kind: "global" },
          decision: "never",
          source: { kind: "settings" }
        })
        expect(yield* decisions()).toBe("deny")
        const runAuthority = yield* (yield* RunQueries).authority(run.runId)
        if (runAuthority === undefined) return yield* Effect.die("missing run authority")
        const toolsForTest = [hostedWebSearch, report, privateSpaceTool]
        const scopes = scopedToolNames(toolsForTest)
        const liveRead = yield* approval.live({ runId: run.runId, authority: runAuthority })
        expect(isHostedToolDenied(liveRead, hostedWebSearch)).toBe(true)
        expect(isHostedToolDenied(liveRead, report)).toBe(false)
        const declaredDecisions = yield* approval.decisions({
          runId: run.runId,
          authority: runAuthority,
          tools: toolsForTest,
          scopeNames: scopes
        })
        expect(declaredDecisions).toEqual({
          web_search: "deny",
          wiki_publish_report: "approve",
          space_private_record: "deny"
        })
        const toolset = createToolset(toolsForTest, {
          toJsonSchema: () => ({ type: "object" }),
          approvals: async (_run, names) =>
            Effect.runPromise(
              approval.decisions({
                runId: run.runId,
                authority: runAuthority,
                tools: toolsForTest.filter((tool) => names.includes(tool.definition.name)),
                scopeNames: scopes
              })
            ),
          approvalGate: makeApprovalGate({
            review: async () => ({ verdict: "ask", why: { kind: "judged", reason: "unused" } }),
            policy: {
              live: () =>
                Effect.runPromise(approval.live({ runId: run.runId, authority: runAuthority })),
              defer: async () => "deferred",
              offer: async () => undefined,
              refusals: async () => 0,
              planned: async () => "ok",
              reach: ({ name, live }) => {
                const match = toolsForTest.find((tool) => tool.definition.name === name)
                return match === undefined
                  ? { available: false, unattended_scope: false }
                  : reachOf({ authority: runAuthority, live, tool: match, scopeNames: scopes })
              }
            }
          })
        })(
          serverRunContext({
            runId: run.runId,
            sessionId: session.sessionId,
            authority: runAuthority
          })
        )
        const declaredEntries = yield* Effect.promise(() => toolset.entries())
        expect(declaredEntries.map((entry) => entry.meta.name)).toEqual(["wiki_publish_report"])
        const runtimeFailure = yield* Effect.promise(() =>
          toolset
            .execute({ name: "wiki_publish_report", args: {}, toolCallId: "deny-call-1" })
            .then(
              () => undefined,
              (cause: unknown) => cause
            )
        )
        expect(runtimeFailure).toBeInstanceOf(ToolExecutionError)
        expect(String(runtimeFailure)).toContain("the user turned this tool off")
        expect(yield* toolHistory.pendingApprovals(session.sessionId)).toHaveLength(1)
        yield* rules.change({ ruleId: off.id, decision: "remove", source: { kind: "settings" } })
        yield* rules.change({
          ruleId: hostedOff.id,
          decision: "remove",
          source: { kind: "settings" }
        })
        expect(yield* toolHistory.pendingApprovals(session.sessionId)).toHaveLength(1)
        yield* policy.setSession({ sessionId: session.sessionId, mode: "ask" })
        expect(yield* decisions()).toBe("ask")
        expect(yield* policy.session(child.sessionId)).toEqual({
          kind: "inherited",
          mode: { kind: "set", approval_mode: "ask" }
        })
      }).pipe(Effect.provide(seedLayer))
    )
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

it("escalates nested agent approvals to the parent Chat and resolves them there", async () => {
  const directory = await mkdtemp(join(tmpdir(), "arden-agent-approval-escalation-"))
  try {
    await Effect.runPromise(
      Effect.gen(function* () {
        const chat = yield* ChatWriteStore
        const sessions = yield* SessionStore
        const tools = yield* ToolExecutionStore
        const toolHistory = yield* ToolHistoryQueries
        const events = yield* ChatEventStore
        const parent = yield* sessions.create({ name: "Main agent" })
        const run = yield* chat.start({
          sessionId: parent.sessionId,
          clientId: "start",
          requestHash: "start",
          assistantMessageId: "assistant",
          message: {
            message_id: "start",
            client_id: "start",
            role: ROLE.user,
            content: "Delegate",
            created_at: new Date().toISOString()
          }
        })
        const spawn = {
          runId: run.runId,
          sessionId: parent.sessionId,
          toolCallId: "spawn-child",
          toolName: "spawn_agent",
          changesState: true,
          arguments: { task: "Review", mode: "research" }
        }
        yield* tools.begin(spawn)
        const { child } = yield* chat.spawnAgent({
          parent: spawn,
          task: "Review",
          mode: "research"
        })
        const nestedSpawn = {
          runId: child.runId,
          sessionId: child.sessionId,
          toolCallId: "spawn-grandchild",
          toolName: "spawn_agent",
          changesState: true,
          arguments: { task: "Check", mode: "research" }
        }
        yield* tools.begin(nestedSpawn)
        const { child: grandchild } = yield* chat.spawnAgent({
          parent: nestedSpawn,
          task: "Check",
          mode: "research"
        })
        const held = {
          runId: grandchild.runId,
          sessionId: grandchild.sessionId,
          toolCallId: "held-write",
          toolName: "file_write",
          changesState: true,
          arguments: { path: "notes.md", content: "Findings" }
        }
        yield* tools.begin(held)
        yield* tools.pause(held, { reason: "approval", preview: "Create notes.md" })
        expect(
          (yield* toolHistory.pendingDescendantApprovals(parent.sessionId)).map((approval) => ({
            runId: approval.run_id,
            sessionId: approval.session_id,
            toolId: approval.tool_id
          }))
        ).toEqual([
          { runId: grandchild.runId, sessionId: grandchild.sessionId, toolId: held.toolCallId }
        ])
        const before = yield* events.readPage({
          sessionId: parent.sessionId,
          afterSequence: 0,
          throughSequence: 100,
          limit: 100
        })
        expect(before.records.map((record) => record.event)).toContainEqual(
          expect.objectContaining({
            type: "approval_needed",
            run_id: grandchild.runId,
            session_id: grandchild.sessionId,
            tool_id: held.toolCallId
          })
        )
        yield* tools.resolve({
          runId: grandchild.runId,
          toolCallId: held.toolCallId,
          approved: true
        })
        expect(
          yield* tools.resolve({
            runId: grandchild.runId,
            toolCallId: held.toolCallId,
            approved: true
          })
        ).toEqual({ runId: grandchild.runId, ready: true })
        expect(
          (yield* tools
            .resolve({
              runId: grandchild.runId,
              toolCallId: held.toolCallId,
              approved: false
            })
            .pipe(Effect.result))._tag
        ).toBe("Failure")
        expect(yield* toolHistory.pendingDescendantApprovals(parent.sessionId)).toEqual([])
        const after = yield* events.readPage({
          sessionId: parent.sessionId,
          afterSequence: 0,
          throughSequence: 100,
          limit: 100
        })
        expect(after.records.map((record) => record.event)).toContainEqual(
          expect.objectContaining({
            type: "approval_resolved",
            run_id: grandchild.runId,
            tool_id: held.toolCallId,
            approved: true
          })
        )
      }).pipe(
        Effect.provide(
          sqlitePersistenceLayer({ dataDir: null, filename: join(directory, "arden.db") }).pipe(
            Layer.provide(PersistenceWriteQueue.layer)
          )
        )
      )
    )
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

it("reads descendant approvals from the indexed visibility table without pending_decision_visibility_v2 in data_backfills and fails on unresolved entries", async () => {
  await withTempDatabase(
    Effect.gen(function* () {
      const sessions = yield* SessionStore
      const chat = yield* ChatWriteStore
      const tools = yield* ToolExecutionStore
      const toolHistory = yield* ToolHistoryQueries
      const sql = yield* SqlClient.SqlClient
      const parent = yield* sessions.create({ name: "Parent" })
      const started = yield* chat.start({
        sessionId: parent.sessionId,
        clientId: "indexed-parent",
        requestHash: "indexed-parent-hash",
        assistantMessageId: "indexed-parent-assistant",
        message: {
          message_id: "indexed-parent",
          client_id: "indexed-parent",
          role: ROLE.user,
          content: "Delegate work",
          created_at: new Date().toISOString()
        }
      })
      if (started._tag !== "Started") throw new Error("Expected started run")
      const spawn = {
        runId: started.runId,
        sessionId: parent.sessionId,
        toolCallId: "spawn-indexed-child",
        toolName: "spawn_agent",
        changesState: true,
        arguments: { task: "Work", mode: "research" }
      }
      yield* tools.begin(spawn)
      const { child } = yield* chat.spawnAgent({
        parent: spawn,
        task: "Work",
        mode: "research"
      })
      const held = {
        runId: child.runId,
        sessionId: child.sessionId,
        toolCallId: "held-indexed-write",
        toolName: "file_write",
        changesState: true,
        arguments: { path: "notes.md", content: "Hello" }
      }
      yield* tools.begin(held)
      yield* tools.pause(held, { reason: "approval", preview: "Write notes.md" })

      // Confirm post-retirement state (no pending_decision_visibility_v2 row in data_backfills).
      yield* sql`DELETE FROM data_backfills`

      const visible = yield* toolHistory.pendingDescendantApprovals(parent.sessionId)
      expect(visible.map((a) => ({ runId: a.run_id, toolId: a.tool_id }))).toEqual([
        { runId: child.runId, toolId: held.toolCallId }
      ])

      // Mark the pending approval as unresolved in visibility and verify tools.ts surfaces corrupt.
      yield* sql`INSERT INTO pending_decision_visibility_unresolved (source_kind, run_id, tool_call_id)
        VALUES ('run', ${child.runId}, ${held.toolCallId})`
      const corrupt = yield* toolHistory
        .pendingDescendantApprovals(parent.sessionId)
        .pipe(Effect.flip)
      expect(corrupt.reason).toBe("corrupt")
    })
  )
})
