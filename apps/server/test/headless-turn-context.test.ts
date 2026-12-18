import {
  PERMISSION_RULE_DECISION,
  PERMISSION_RULE_LIST,
  PERMISSION_RULE_SUBJECT
} from "@arden-hq/protocol/permissions"
import { Effect } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { expect, it } from "vitest"
import { composeTurnContext, type TurnContextServices } from "../src/context/turn-context.js"
import { ACTOR } from "../src/execution/authority.js"
import type { MemoryTurn } from "../src/memory/service.js"
import { AnswerBlockStore } from "../src/persistence/answer-blocks/store.js"
import { ChatWriteStore } from "../src/persistence/chat/store.js"
import { PermissionRules } from "../src/persistence/permissions/rules.js"
import { RunQueries } from "../src/persistence/runs/queries.js"
import { SessionQueries } from "../src/persistence/sessions/queries.js"
import { SpaceStore } from "../src/persistence/spaces/store.js"
import { WorkStore } from "../src/persistence/work/store.js"
import { SkillCatalog, skillCatalogLayer } from "../src/skills/service.js"
import type { LiveRead, ToolApprovalPolicy } from "../src/tools/approval-policy.js"
import { localRunAuthority } from "./fixtures/local-policy.js"
import { withTempDatabase } from "./fixtures/temp-database.js"
import { partialService, runAuthority, runtimeSections } from "./kit.js"

const AT = "2026-12-02T10:00:00.000Z"

const runCase = (options: {
  readonly userFacing: boolean
  readonly blockSkillTool: boolean
  readonly tools?: ReadonlyArray<string>
}) =>
  withTempDatabase(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const spaces = yield* SpaceStore
      yield* sql`INSERT OR REPLACE INTO spaces (space_id, space_ref, name, name_key, instructions, instructions_source, inference_policy, created_at, updated_at)
        VALUES ('space-eng', 'engineering~000001', 'Engineering', 'engineering', 'Engineering instructions', 'manual', '{"enabled":true}', ${AT}, ${AT})`
      yield* sql`INSERT INTO sessions (session_id, public_ref, started_at, last_activity, session_type, space_id)
        VALUES ('session-1', 'chat~1', ${AT}, ${AT}, 'chat', 'space-eng')`
      const authority = runAuthority({
        actor: { kind: ACTOR.person, session_id: "session-1", turn_id: "turn-1" },
        owns: {
          session_id: "session-1",
          space_id: "space-eng",
          automation_id: null,
          chain_depth: 0,
          task_item_id: null
        },
        unattended: false
      })
      const run = yield* localRunAuthority([
        { sessionId: "session-1", runId: "run-1", spaceId: "space-eng" }
      ]).get("run-1")
      if (run === null) throw new Error("Missing run policy")
      const metadata = { ...run.metadata, turn_id: "turn-1" }
      yield* sql`INSERT INTO chat_runs (run_id, session_id, status, started_at, updated_at,
          metadata_json, authority_json, assistant_message_id)
        VALUES ('run-1', 'session-1', 'running', ${AT}, ${AT}, ${JSON.stringify(metadata)}, ${JSON.stringify(authority)}, 'assistant-1')`

      const sessions = yield* SessionQueries
      const live: LiveRead = {
        state: "active",
        mode: "allow",
        currentScope: "all",
        rules: {
          own: undefined,
          rules: options.blockSkillTool
            ? ["skill", "spawn_agent", "task_save_result", "browser_tabs", "permissions_read"].map(
                (tool) => ({
                  rule_id: `rule-block-${tool}`,
                  list: { kind: PERMISSION_RULE_LIST.global },
                  subject: {
                    kind: PERMISSION_RULE_SUBJECT.tool,
                    tool,
                    server: null
                  },
                  decision: PERMISSION_RULE_DECISION.never,
                  source: { kind: "settings" },
                  created_at: AT
                })
              )
            : []
        }
      }
      const services: TurnContextServices = {
        userFacing: options.userFacing,
        memoryEnabled: false,
        sessions,
        runs: yield* RunQueries,
        skills: yield* SkillCatalog.pipe(Effect.provide(skillCatalogLayer(null))),
        memory: partialService("Memory", {
          withTurn: (fn) => fn(partialService<MemoryTurn>("MemoryTurn", {}))
        }),
        spaces,
        work: yield* WorkStore,
        wiki: partialService("Wiki", {}),
        answerBlocks: yield* AnswerBlockStore,
        chat: yield* ChatWriteStore,
        permissions: partialService<ToolApprovalPolicy>("ToolApprovalPolicy", {
          live: () => Effect.succeed(live)
        }),
        rules: yield* PermissionRules,
        dataDir: "/nonexistent"
      }
      const header = yield* sessions.loadHistoryHeader("session-1")
      if (header === null) throw new Error("Missing session header")
      return yield* composeTurnContext(
        services,
        { source: "personal", header, starting: undefined, special: undefined },
        {
          sessionId: "session-1",
          runId: "run-1",
          availableTools: (
            options.tools ?? [
              "skill",
              "spawn_agent",
              "permissions_read",
              "task_save_result",
              "browser_tabs",
              "ask_user"
            ]
          ).map((name) => ({
            name,
            ...(name === "exec_command" ? { host: { source: "_shell" } } : {})
          })),
          messages: [],
          signal: new AbortController().signal
        }
      )
    })
  )

it("omits blocked capability sections regardless of surface and preserves them when allowed", async () => {
  const blocked = await runCase({ userFacing: false, blockSkillTool: true })
  expect(blocked.endNote).toBeUndefined()
  expect(runtimeSections(blocked).find((s) => s.key === "Skills")).toBeUndefined()
  expect(runtimeSections(blocked).find((s) => s.key === "Communication")).toBeUndefined()
  expect(runtimeSections(blocked).find((s) => s.key === "Agent family")).toBeUndefined()
  const blockedAccess =
    runtimeSections(blocked).find((s) => s.key === "Effective prerequisites")?.text ?? ""
  expect(blockedAccess).toContain("Approval mode: Never ask")
  expect(blockedAccess).not.toContain("complete requested sends")
  expect(blockedAccess).not.toContain("task_save_result")
  expect(blockedAccess).not.toContain("browser_tabs")
  expect(blockedAccess).not.toContain("permissions_read")

  const live = await runCase({ userFacing: true, blockSkillTool: false })
  expect(live.endNote).toBeUndefined()
  expect(runtimeSections(live).find((s) => s.key === "Skills")?.text).toContain("inline-components")
  expect(runtimeSections(live).find((s) => s.key === "Communication")?.text).toContain(
    "Communication"
  )
  expect(runtimeSections(live).find((s) => s.key === "Agent family")?.text).toContain(
    "Agent family"
  )
  const liveAccess =
    runtimeSections(live).find((s) => s.key === "Effective prerequisites")?.text ?? ""
  expect(liveAccess).toContain("task_save_result")
  expect(liveAccess).toContain("browser_tabs")
  expect(liveAccess).toContain("permissions_read")
  expect(liveAccess).not.toContain("before you say")
})

it("advertises applicable built-ins when the skill loader is available on its own", async () => {
  const tools = ["exec_command", "skill"]
  const context = await runCase({ userFacing: false, blockSkillTool: false, tools })
  const skills = runtimeSections(context).find((section) => section.key === "Skills")?.text
  expect(skills).toContain("github")
  expect(skills).not.toMatch(
    /computer-use|inline-components|memory-dream|fan-out|gmail|skill-creator/u
  )
  const desktop = await runCase({ userFacing: true, blockSkillTool: false, tools })
  expect(runtimeSections(desktop).find((section) => section.key === "Skills")?.text).toContain(
    "computer-use"
  )
})

it("keeps permissions and real Space instructions with no phantom tools in a shell-only run", async () => {
  const run = await runCase({ userFacing: false, blockSkillTool: false, tools: ["exec_command"] })
  const sections = Object.fromEntries(runtimeSections(run).map(({ key, text }) => [key, text]))
  expect(sections).toMatchObject({
    "Effective prerequisites": expect.stringContaining("Approval mode: Never ask"),
    "Current Space": expect.stringContaining("Engineering instructions")
  })
  expect(
    Object.keys(sections).filter((key) =>
      ["Skills", "Communication", "Agent family", "Saved scripts", "Memory Index"].includes(key)
    )
  ).toEqual([])
  expect(run.shared.map(({ key }) => key)).not.toContain("Current Space")
  expect(run.sections.map(({ key }) => key)).toContain("Current Space")
  expect(run.sections.map(({ key }) => key)).toContain("Effective prerequisites")
  expect(sections["Current Space"]).not.toMatch(/session_read|space_board_read|focus_target/u)
  expect(sections["Effective prerequisites"]).toContain("Commands start in the home folder")
  expect(sections["Effective prerequisites"]).not.toMatch(
    /browser_tabs|task_save_result|permissions_read|Memory write/u
  )
})
