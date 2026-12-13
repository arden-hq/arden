import { randomUUID } from "node:crypto"
import { DatabaseSync } from "node:sqlite"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { permissionDecoders, permissionRoutes } from "@arden-hq/protocol/permissions"
import { Effect, Schema } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { describe, expect, it } from "vitest"
import { deriveAuthority, type AdmissionFacts } from "../src/execution/authority.js"
import type { RunPolicy } from "../src/execution/policy.js"
import {
  automationRuleList,
  matchesTool,
  readRunRules,
  ruleDecision,
  ruleListsOf,
  type RunRules
} from "../src/execution/rules.js"
import { startServer } from "../src/index.js"
import { baselineStatements } from "../src/persistence/migrations/0173_baseline.js"
import { automationPermissionRules } from "../src/persistence/migrations/0204_automation_permission_rules.js"
import { BASELINE_VERSION, migrations } from "../src/persistence/migrations/index.js"
import { pendingMigrationSteps } from "../src/persistence/migrations/runner.js"
import {
  PermissionRules,
  type PermissionRule,
  type RuleDecision,
  type RuleList
} from "../src/persistence/permissions/rules.js"
import { everyTrigger, newAutomation } from "./fixtures/automation-input.js"
import { withTempDatabase } from "./fixtures/temp-database.js"

const policy = (spaceId: string | null): RunPolicy => ({
  budget_id: "budget",
  budget_generation: 0,
  execution: { mode: "inline" },
  capabilities: ["all"],
  auto_approve: false,
  google_accounts: null,
  space:
    spaceId === null ? null : { space_id: spaceId, generation: 1, inference: { enabled: false } }
})

const automationAuthority = (
  automationId: string,
  purpose: "user_automation" | "system",
  spaceId: string | null
) => {
  const facts: AdmissionFacts = {
    sessionId: "chat-1",
    context: {
      origin: { kind: "automation", automation_id: automationId, occurrence_id: "occ-1" },
      task: null
    },
    policy: policy(spaceId),
    originOwner: { kind: "automation", key: automationId, purpose, handler: null },
    chatOwner: null
  }
  return deriveAuthority(facts)
}

const GLOBAL: RuleList = { kind: "global" }
const SPACE: RuleList = { kind: "space", spaceId: "lab" }
const AUTO: Extract<RuleList, { readonly kind: "automation" }> = {
  kind: "automation",
  automationId: "auto-1"
}

const toolRule = (
  list: RuleList,
  decision: RuleDecision,
  tool = "browser_act"
): PermissionRule => ({
  id: `${list.kind}-${decision}-${tool}`,
  subject: { kind: "tool", tool, server: null },
  list,
  decision,
  source: { kind: "settings", runId: null },
  createdAt: "2026-11-26T00:00:00.000Z",
  fromRuleId: null
})

const decideBrowser = (
  rules: ReadonlyArray<PermissionRule>,
  options: { readonly own?: RuleList; readonly automation?: typeof AUTO } = {
    own: SPACE,
    automation: AUTO
  }
) =>
  ruleDecision(
    { ...options, own: options.own, rules } satisfies RunRules,
    matchesTool({ tool: "browser_act", server: null, site: undefined })
  )

describe("automation permission rule precedence", () => {
  it("reads automation list only for user automations, never system automations", () => {
    const userAuto = automationAuthority("auto-1", "user_automation", "lab")
    const systemAuto = automationAuthority("auto-sys", "system", null)

    expect(automationRuleList(userAuto)).toEqual(AUTO)
    expect(ruleListsOf(userAuto)).toEqual([AUTO, SPACE, GLOBAL])
    expect(automationRuleList(systemAuto)).toBeUndefined()
    expect(ruleListsOf(systemAuto)).toEqual([{ kind: "system" }, GLOBAL])
  })

  it.each([
    [
      "global never floor beats automation allow and space allow",
      [toolRule(GLOBAL, "never"), toolRule(SPACE, "allow"), toolRule(AUTO, "allow")],
      "never"
    ],
    [
      "space never beats automation allow (automation never widens space)",
      [toolRule(GLOBAL, "allow"), toolRule(SPACE, "never"), toolRule(AUTO, "allow")],
      "never"
    ],
    [
      "space never beats automation ask (automation never widens space)",
      [toolRule(SPACE, "never"), toolRule(AUTO, "ask")],
      "never"
    ],
    [
      "space ask beats automation allow (automation never widens space)",
      [toolRule(GLOBAL, "allow"), toolRule(SPACE, "ask"), toolRule(AUTO, "allow")],
      "ask"
    ],
    [
      "global ask beats automation allow when space has no rule (automation never widens global)",
      [toolRule(GLOBAL, "ask"), toolRule(AUTO, "allow")],
      "ask"
    ],
    [
      "automation ask overrides space and global allow",
      [toolRule(GLOBAL, "allow"), toolRule(SPACE, "allow"), toolRule(AUTO, "ask")],
      "ask"
    ],
    [
      "automation never overrides space and global allow",
      [toolRule(GLOBAL, "allow"), toolRule(SPACE, "allow"), toolRule(AUTO, "never")],
      "never"
    ],
    [
      "automation ask and global ask both apply above a Space allow",
      [toolRule(GLOBAL, "ask"), toolRule(SPACE, "allow"), toolRule(AUTO, "ask")],
      "ask"
    ],
    [
      "automation allow grants when neither space nor global has a rule",
      [toolRule(AUTO, "allow")],
      "allow"
    ],
    [
      "automation rules for another automation do not apply",
      [
        toolRule({ kind: "automation", automationId: "other-auto" }, "never"),
        toolRule(SPACE, "allow")
      ],
      "allow"
    ]
  ] as const)("%s", (_label, rules, expected) => {
    expect(decideBrowser(rules)).toBe(expected)
  })
})

describe("automation permission rule storage and migration 0204", () => {
  it("persists automation rules, reads them via readRunRules, and cascades on automation delete", async () => {
    await withTempDatabase(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const rules = yield* PermissionRules
        const now = "2026-11-26T00:00:00.000Z"
        yield* sql`INSERT INTO sessions (session_id, public_ref, started_at, last_activity, session_type, name)
          VALUES ('thread-auto', 'ref-thread-auto', ${now}, ${now}, 'chat', 'Auto thread')`
        yield* sql`INSERT INTO scheduled_tasks (task_id, automation_ref, name, prompt, triggers, created_at, thread_id, purpose)
          VALUES ('auto-1', 'ref-auto-1', 'Auto 1', 'Run.', '[]', ${now}, 'thread-auto', 'user_automation'),
                 ('auto-2', 'ref-auto-2', 'Auto 2', 'Run.', '[]', ${now}, 'thread-auto', 'user_automation')`

        const saved1 = yield* rules.save({
          subject: { kind: "tool", tool: "browser_act", server: null },
          list: { kind: "automation", automationId: "auto-1" },
          decision: "never",
          source: { kind: "settings" }
        })
        yield* rules.save({
          subject: { kind: "tool", tool: "browser_act", server: null },
          list: { kind: "automation", automationId: "auto-2" },
          decision: "allow",
          source: { kind: "settings" }
        })
        yield* rules.save({
          subject: { kind: "tool", tool: "browser_act", server: null },
          list: { kind: "global" },
          decision: "allow",
          source: { kind: "settings" }
        })

        expect(saved1.list).toEqual({ kind: "automation", automationId: "auto-1" })

        const run1 = yield* readRunRules(
          rules,
          automationAuthority("auto-1", "user_automation", null)
        )
        const run2 = yield* readRunRules(
          rules,
          automationAuthority("auto-2", "user_automation", null)
        )
        const match = matchesTool({ tool: "browser_act", server: null, site: undefined })
        expect(ruleDecision(run1, match)).toBe("never")
        expect(ruleDecision(run2, match)).toBe("allow")

        const audit = yield* sql<{ readonly principal: string }>`
          SELECT principal FROM permission_changes WHERE permission_id = ${saved1.id}`
        expect(audit).toEqual([{ principal: "automation:auto-1" }])

        yield* sql`DELETE FROM scheduled_tasks WHERE task_id = 'auto-1'`
        const remaining = yield* rules.inLists([{ kind: "automation", automationId: "auto-1" }])
        expect(remaining).toEqual([])
      })
    )
  })

  it("migration 0204 is idempotent when invoked twice", () => {
    const database = new DatabaseSync(":memory:")
    try {
      for (const statement of baselineStatements) database.exec(statement)
      database.exec(`PRAGMA user_version = ${BASELINE_VERSION}`)
      for (const step of pendingMigrationSteps(
        { kind: "pending", from: BASELINE_VERSION },
        migrations
      ))
        step.run(database)

      database.exec(`INSERT INTO sessions (session_id, public_ref, started_at, last_activity, session_type, name)
        VALUES ('thread-idem', 'ref-thread-idem', '2026-11-26T00:00:00.000Z', '2026-11-26T00:00:00.000Z', 'chat', 'Idem thread')`)
      database.exec(`INSERT INTO scheduled_tasks (task_id, automation_ref, name, prompt, triggers, created_at, thread_id, purpose)
        VALUES ('auto-idem', 'ref-idem', 'Idem', 'Check.', '[]', '2026-11-26T00:00:00.000Z', 'thread-idem', 'user_automation')`)
      database.exec(`INSERT INTO permission_rules (rule_id, list_kind, automation_id, subject_kind, tool_name, decision, source_kind)
        VALUES ('r-1', 'automation', 'auto-idem', 'tool', 'browser_act', 'ask', 'settings')`)

      expect(() => automationPermissionRules.up(database)).not.toThrow()
      expect(
        database.prepare("SELECT rule_id, list_kind, automation_id FROM permission_rules").all()
      ).toEqual([{ rule_id: "r-1", list_kind: "automation", automation_id: "auto-idem" }])
    } finally {
      database.close()
    }
  })
})

describe("automation permission rules HTTP API", () => {
  it("serves automation rules on their own RulePage isolated from settings and spaces", async () => {
    const managedRoot = await mkdtemp(join(tmpdir(), "arden-automation-rules-"))
    const server = await startServer({
      port: 0,
      managedOutputRoot: join(managedRoot, "managed-outputs")
    })
    const send = (method: string, path: string, body?: unknown) =>
      server.fetch(path, {
        method,
        headers: { "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) })
      })
    try {
      const createdAuto = await send(
        "POST",
        "/automations",
        newAutomation({
          name: "PR Watch",
          prompt: "Watch PRs.",
          history: "fresh",
          triggers: [everyTrigger("1h")],
          idempotency_key: randomUUID()
        })
      )
      expect(createdAuto.status).toBe(200)
      const automation = Schema.decodeUnknownSync(Schema.Struct({ task_id: Schema.String }))(
        await createdAuto.json()
      )
      const createdSpace = await send("POST", "/spaces", {
        name: "Ops",
        instructions: { kind: "unwritten" }
      })
      expect(createdSpace.status).toBe(200)
      const space = Schema.decodeUnknownSync(Schema.Struct({ space_id: Schema.String }))(
        await createdSpace.json()
      )

      const list = { kind: "automation", automation_id: automation.task_id } as const
      const words = { kind: "words", text: "Send Slack alerts" } as const
      const savedResponse = await send("POST", permissionRoutes.rules, {
        list,
        decision: "ask",
        subject: words
      })
      expect(savedResponse.status).toBe(200)
      const savedRules = permissionDecoders.rules(await savedResponse.json()).rules
      expect(
        savedRules.map(({ list, decision, subject }) => ({ list, decision, subject }))
      ).toEqual([{ list, decision: "ask", subject: words }])

      const settingsRules = permissionDecoders.rules(
        await (await server.fetch(permissionRoutes.rules)).json()
      ).rules
      expect(settingsRules).toEqual([])

      const spaceRules = permissionDecoders.rules(
        await (await server.fetch(permissionRoutes.spaceRules(space.space_id))).json()
      ).rules
      expect(spaceRules).toEqual([])

      const autoPage = permissionDecoders.rules(
        await (await server.fetch(permissionRoutes.automationRules(automation.task_id))).json()
      ).rules
      expect(autoPage.map(({ list, decision, subject }) => ({ list, decision, subject }))).toEqual([
        { list, decision: "ask", subject: words }
      ])

      const current = async () =>
        permissionDecoders.scopedRules(
          await (await server.fetch(permissionRoutes.automationRules(automation.task_id))).json()
        )
      const global = {
        list: { kind: "global" },
        decision: "never",
        subject: { kind: "tool", tool: "email_reply" }
      }
      expect((await send("POST", permissionRoutes.rules, global)).status).toBe(200)
      const { inherited } = await current()
      expect(inherited).toMatchObject([global])
      const grant = { list, subject: { kind: "tool", tool: "email_send" }, decision: "allow" }
      const save = (body: unknown) => send("POST", permissionRoutes.rules, body)
      expect((await save(grant)).status).toBe(200)
      expect((await save(grant)).status).toBe(409)
      const rule = (await current()).rules.find(
        (item) => item.subject.kind === "tool" && item.subject.tool === "email_send"
      )
      expect(rule).toMatchObject(grant)
      if (!rule) throw new Error("Missing email rule")
      const ask = {
        list: { kind: "global" },
        decision: "ask",
        subject: { kind: "tool", tool: "email_send" }
      }
      expect((await send("POST", permissionRoutes.rules, ask)).status).toBe(200)
      const page = await current()
      const inheritedAsk = page.inherited.find((item) => item.decision === "ask")
      expect(inheritedAsk).toMatchObject(ask)
      expect(page.stricter).toContainEqual({ rule_id: rule.id, by: inheritedAsk?.id })
      expect(page.read_only.blocked).toContain(rule.id)
      expect(page.read_only.blocked).toContain(inheritedAsk?.id)
      expect(page.requires_approval).not.toContain(inheritedAsk?.id)
      expect(page.requires_approval).not.toContain(rule.id)
      const spaceList = { kind: "space", space_id: space.space_id }
      const spaceRule = { list: spaceList, decision: "allow", subject: ask.subject }
      expect((await send("POST", permissionRoutes.rules, spaceRule)).status).toBe(200)
      const pageOfSpace = permissionDecoders.scopedRules(
        await (await server.fetch(permissionRoutes.spaceRules(space.space_id))).json()
      )
      expect(pageOfSpace.rules).toMatchObject([spaceRule])
      expect(pageOfSpace.requires_approval).toEqual([])
      expect(pageOfSpace.read_only.blocked).toContain(pageOfSpace.rules[0]?.id)
      expect(pageOfSpace.stricter).toContainEqual({
        rule_id: pageOfSpace.rules[0]?.id,
        by: inheritedAsk?.id
      })
      for (const tool of ["email_search", "email_draft", "automation_update", "exec_command"]) {
        expect(
          (await save({ list, decision: "allow", subject: { kind: "tool", tool } })).status
        ).toBe(200)
      }
      const refreshed = await current()
      const limits = refreshed.rules.flatMap((item) =>
        item.subject.kind === "tool"
          ? [
              {
                tool: item.subject.tool,
                blocked: refreshed.read_only.blocked.includes(item.id),
                asks: refreshed.requires_approval.includes(item.id)
              }
            ]
          : []
      )
      expect(limits.toSorted((a, b) => a.tool.localeCompare(b.tool))).toEqual([
        { tool: "automation_update", blocked: true, asks: true },
        { tool: "email_draft", blocked: true, asks: false },
        { tool: "email_search", blocked: false, asks: false },
        { tool: "email_send", blocked: true, asks: false },
        { tool: "exec_command", blocked: false, asks: false }
      ])
      const partial = refreshed.rules.filter((item) =>
        refreshed.read_only.limited.includes(item.id)
      )
      expect(partial.map((item) => item.subject)).toContainEqual(
        expect.objectContaining({ kind: "tool", tool: "exec_command" })
      )
      expect(partial.map((item) => item.subject)).not.toContainEqual(
        expect.objectContaining({ kind: "tool", tool: "email_search" })
      )
      const missing = await send("POST", permissionRoutes.rules, {
        list: { kind: "automation", automation_id: "no-such-automation" },
        decision: "never",
        subject: words
      })
      expect(missing.status).toBe(404)

      const missingPage = await server.fetch(permissionRoutes.automationRules("no-such-automation"))
      expect(missingPage.status).toBe(404)
    } finally {
      await server.stop()
      await rm(managedRoot, { recursive: true, force: true })
    }
  })
})
