import { byteLength } from "@arden-hq/std/text"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { Effect } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { mkdir, mkdtemp, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { composeTurnContext } from "../src/context/turn-context.js"
import { ACTOR } from "../src/execution/authority.js"
import { APPLE_APPS_SERVER_NAME } from "../src/mcp/apple-apps.js"
import type { Memory, MemoryTurn } from "../src/memory/service.js"
import { mcpSource } from "../src/mcp/naming.js"
import { AnswerBlockStore } from "../src/persistence/answer-blocks/store.js"
import { ChatWriteStore } from "../src/persistence/chat/store.js"
import { PermissionRules } from "../src/persistence/permissions/rules.js"
import { RunQueries } from "../src/persistence/runs/queries.js"
import { SessionQueries } from "../src/persistence/sessions/queries.js"
import { SpaceStore } from "../src/persistence/spaces/store.js"
import { WorkStore } from "../src/persistence/work/store.js"
import { BUILT_IN_INDEX } from "../src/skills/builtin.js"
import { SKILL_GROUPS, SKILL_GROUP_SUMMARY } from "../src/skills/groups.js"
import { SkillCatalog, skillCatalogLayer } from "../src/skills/service.js"
import { MAX_SKILL_INDEX_BYTES } from "../src/skills/skill-index.js"
import { skillTools } from "../src/tools/skill.js"
import { localRunAuthority } from "./fixtures/local-policy.js"
import { withTempDatabase } from "./fixtures/temp-database.js"
import { partialService, runAuthority, runtimeSections, serverRunContext } from "./kit.js"

const AT = "2026-12-18T10:00:00.000Z"

const writeSkill = async (
  root: string,
  skill: { readonly name: string; readonly description: string; readonly category?: string }
) => {
  await mkdir(join(root, skill.name), { recursive: true })
  await writeFile(
    join(root, skill.name, "SKILL.md"),
    [
      "---",
      `name: ${skill.name}`,
      `description: ${JSON.stringify(skill.description)}`,
      ...(skill.category === undefined ? [] : [`category: ${skill.category}`]),
      "---",
      "",
      `# ${skill.name}`,
      ""
    ].join("\n")
  )
}

const rootWith = async (
  skills: ReadonlyArray<{
    readonly name: string
    readonly description: string
    readonly category?: string
  }>
) => {
  const root = await mkdtemp(join(tmpdir(), "skill-index-"))
  for (const skill of skills) await writeSkill(root, skill)
  return root
}

const catalogIn = (root: string) =>
  Effect.gen(function* () {
    return yield* SkillCatalog
  }).pipe(Effect.provide(skillCatalogLayer(root)))

const catalogAt = (root: string) => Effect.runPromise(catalogIn(root))

const toolsAt = async (root: string) => {
  const tools = await Effect.runPromise(skillTools.pipe(Effect.provide(skillCatalogLayer(root))))
  return (name: string) => {
    const tool = tools.find((entry) => entry.definition.name === name)
    if (tool === undefined) throw new Error(`Missing tool ${name}`)
    return (input: Readonly<Record<string, unknown>>) =>
      tool.definition.execute(input, {
        run: serverRunContext(),
        signal: new AbortController().signal,
        toolCallId: "call-1",
        messages: []
      })
  }
}

const EVERYTHING = {
  hasTool: () => true,
  sources: new Set([
    "gmail",
    "calendar",
    "google_drive",
    "_browser",
    "_computer",
    "_wiki",
    mcpSource(APPLE_APPS_SERVER_NAME)
  ]),
  memoryEnabled: true,
  userFacing: true
}

const groupNames = (text: string | undefined) =>
  (text ?? "")
    .split("\n")
    .filter((line) => line.startsWith("- "))
    .map((line) => line.slice(2, line.indexOf(" (")))

describe("Skill index", () => {
  it("stays within its budget with 200 local Skills and still names every group", async () => {
    const root = await rootWith(
      Array.from({ length: 200 }, (_, index) => ({
        name: `local-skill-${String(index).padStart(3, "0")}`,
        description: `Handles the recurring chore number ${index} with the team's own checklist and naming rules.`,
        ...(index % 4 === 0 ? { category: SKILL_GROUPS[index % SKILL_GROUPS.length] } : {})
      }))
    )
    const catalog = await catalogAt(root)
    const folded = await Effect.runPromise(catalog.promptCatalog(EVERYTHING))
    const builtInsOnly = await Effect.runPromise(
      (await catalogAt(await rootWith([]))).promptCatalog(EVERYTHING)
    )

    expect(byteLength(folded ?? "")).toBeLessThanOrEqual(MAX_SKILL_INDEX_BYTES)
    expect(byteLength(builtInsOnly ?? "")).toBeLessThanOrEqual(MAX_SKILL_INDEX_BYTES)
    expect(groupNames(folded)).toEqual([...SKILL_GROUPS])
    expect(BUILT_IN_INDEX.filter((skill) => !(folded ?? "").includes(skill.name))).toEqual([])
    expect(folded).toMatch(/^- custom \(150 Skills\): .*Local: .*, \+\d+ more$/mu)
    expect(folded).toContain("Search every Skill by name or description with skill_list.")
    expect(builtInsOnly).not.toContain("skill_list")

    const browse = (await toolsAt(root))("skill")
    const first = await browse({ group: "custom" })
    expect(first).toMatchObject({
      data: { next_offset: expect.any(Number) },
      model_content: [{ text: expect.stringContaining("for the next page") }]
    })
    if (typeof first === "string") throw new Error("Expected a Skill group page")
    const second = await browse({ group: "custom", offset: first.data?.["next_offset"] })
    expect(first).not.toMatchObject({
      model_content: [{ type: "text", text: expect.stringContaining("local-skill-199") }]
    })
    expect(second).toMatchObject({
      data: { next_offset: null },
      model_content: [{ type: "text", text: expect.stringContaining("local-skill-199") }]
    })
  })

  it("renders one line per group with names only when everything fits", async () => {
    const root = await rootWith([
      { name: "release-notes", description: "Write release notes.", category: "engineering" },
      { name: "pantry", description: "Track the pantry." }
    ])
    const catalog = await catalogAt(root)
    const text = await Effect.runPromise(
      catalog.promptCatalog({
        hasTool: (name) => name === "exec_command",
        sources: new Set(),
        memoryEnabled: false,
        userFacing: false,
        omit: new Set(["pantry-old"])
      })
    )
    expect(text).toBe(
      [
        "## Skills",
        "",
        "Skills are grouped by domain. Load a Skill with skill(name) or browse with skill(group).",
        "Built-in Skills are part of the system; each carries the rules for one tool group. Load it before the first call to that group, whether you call the tools directly or inside code_mode. Tools without a Skill need none.",
        "Load a Skill only when its instructions are absent from context; reload after compaction. Read linked references with skill(name, resource) only when relevant.",
        "Local Skills are installed by the user. Load one only when its description clearly matches the request and adds something beyond the tool contracts.",
        "If a user message contains an exact /name of a Skill, load that Skill before answering, do what it is for and keep the user's message unchanged.",
        "",
        `- engineering (2 Skills): ${SKILL_GROUP_SUMMARY.engineering}. github. Local: release-notes`,
        `- custom (1 Skill): ${SKILL_GROUP_SUMMARY.custom}. Local: pantry`
      ].join("\n")
    )
  })

  it("preserves an installed Skill that shares a group name", async () => {
    const root = await rootWith([
      { name: "memory", description: "A local Skill named like a group." }
    ])
    const catalog = await catalogAt(root)
    const listed = await Effect.runPromise(catalog.list())
    expect(
      listed.filter((skill) => skill.place.kind === "local").map((skill) => skill.name)
    ).toEqual(["memory"])
    const skill = (await toolsAt(root))("skill")
    await expect(skill({ name: "memory" })).resolves.toMatchObject({ result: "Loaded /memory." })
    await expect(skill({ group: "memory" })).resolves.toMatchObject({
      data: { group: { name: "memory", skills: ["memory-dream"] } }
    })
  })
})

describe("skill tool", () => {
  it("lists a group's branch for a group name and loads the body for a Skill name", async () => {
    const root = await rootWith([
      { name: "pantry", description: "Track the pantry." },
      { name: "release-notes", description: "Write release notes.", category: "engineering" }
    ])
    const skill = (await toolsAt(root))("skill")

    expect(await skill({ name: "custom" })).toEqual({
      result: "Listed 1 Skill in custom.",
      preview: "custom",
      data: { group: { name: "custom", skills: ["pantry"] }, next_offset: null },
      model_content: [
        {
          type: "text",
          text: [
            `Skills in custom (1 Skill): ${SKILL_GROUP_SUMMARY.custom}. Load one with skill(name).`,
            "- pantry: Track the pantry."
          ].join("\n")
        }
      ]
    })
    expect(await skill({ name: "engineering" })).toEqual({
      result: "Listed 2 Skills in engineering.",
      preview: "engineering",
      data: {
        group: { name: "engineering", skills: ["github", "release-notes"] },
        next_offset: null
      },
      model_content: [
        {
          type: "text",
          text: expect.stringMatching(
            /^Skills in engineering \(2 Skills\): Code, repositories and developer tools\. Load one with skill\(name\)\.\n- github \(built-in\): Read and work with GitHub [^\n]{40,140}…\n- release-notes: Write release notes\.$/u
          )
        }
      ]
    })
    expect(await skill({ name: "pantry" })).toEqual({
      result: "Loaded /pantry.",
      preview: "pantry",
      data: {
        skill: {
          name: "pantry",
          description: "Track the pantry.",
          version: null,
          builtin: false
        }
      },
      model_content: [
        {
          type: "context",
          content_type: "trusted_skill_instructions",
          content: expect.stringMatching(
            /^---\nname: pantry\ndescription: "Track the pantry\."\n---\n\n# pantry\n\nBase directory for this Skill: \S+pantry\nResolve relative paths/u
          ),
          metadata: {
            source: "user_installed_local_skill",
            skill_name: "pantry",
            source_sha256: expect.stringMatching(/^[0-9a-f]{64}$/u)
          }
        }
      ]
    })
  })
})

describe("skill_list", () => {
  it("returns the group index, a group, or ranked matches", async () => {
    const root = await rootWith([
      { name: "pantry", description: "Track the pantry and plan groceries." },
      { name: "grocery-run", description: "Plan a grocery run." },
      { name: "release-notes", description: "Write release notes.", category: "engineering" }
    ])
    const list = (await toolsAt(root))("skill_list")
    const counts = new Map<string, number>()
    for (const skill of [
      ...BUILT_IN_INDEX,
      { group: "custom" },
      { group: "custom" },
      { group: "engineering" }
    ])
      counts.set(skill.group, (counts.get(skill.group) ?? 0) + 1)
    const groups = SKILL_GROUPS.flatMap((group) => {
      const count = counts.get(group)
      return count === undefined ? [] : [{ group, count, summary: SKILL_GROUP_SUMMARY[group] }]
    })

    expect(await list({})).toEqual({
      result: JSON.stringify({ groups }),
      preview: `${groups.length} Skill groups`,
      data: { groups }
    })

    const custom = {
      skills: [
        {
          name: "grocery-run",
          description: "Plan a grocery run.",
          group: "custom",
          builtin: false
        },
        {
          name: "pantry",
          description: "Track the pantry and plan groceries.",
          group: "custom",
          builtin: false
        }
      ],
      total: 2,
      next_offset: null
    }
    expect(await list({ group: "custom" })).toEqual({
      result: JSON.stringify(custom),
      preview: "2 Skills",
      data: custom
    })

    const ranked = {
      skills: [
        {
          name: "pantry",
          description: "Track the pantry and plan groceries.",
          group: "custom",
          builtin: false
        }
      ],
      total: 2,
      next_offset: 1
    }
    expect(await list({ query: "pantry grocer", limit: 1 })).toEqual({
      result: JSON.stringify(ranked),
      preview: "1 Skill",
      data: ranked
    })
    const second = {
      skills: [
        {
          name: "grocery-run",
          description: "Plan a grocery run.",
          group: "custom",
          builtin: false
        }
      ],
      total: 2,
      next_offset: null
    }
    expect(await list({ query: "pantry grocer", offset: 1 })).toEqual({
      result: JSON.stringify(second),
      preview: "1 Skill",
      data: second
    })
  })
})

it("loads a Skill named with /name in the user's message before the turn", async () => {
  const root = await rootWith([
    { name: "pantry", description: "Track the pantry." },
    { name: "work", description: "Old work checklist." }
  ])
  await Effect.runPromise((await catalogAt(root)).setEnabled("work", false))
  const context = await withTempDatabase(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      yield* sql`INSERT INTO sessions (session_id, public_ref, started_at, last_activity, session_type)
        VALUES ('session-1', 'chat~1', ${AT}, ${AT}, 'chat')`
      const authority = runAuthority({
        actor: { kind: ACTOR.person, session_id: "session-1", turn_id: "turn-1" },
        owns: {
          session_id: "session-1",
          space_id: null,
          automation_id: null,
          chain_depth: 0,
          task_item_id: null
        },
        unattended: false
      })
      const run = yield* localRunAuthority([{ sessionId: "session-1", runId: "run-1" }]).get(
        "run-1"
      )
      if (run === null) throw new Error("Missing run policy")
      yield* sql`INSERT INTO chat_runs (run_id, session_id, status, started_at, updated_at,
          metadata_json, authority_json, assistant_message_id)
        VALUES ('run-1', 'session-1', 'running', ${AT}, ${AT}, ${JSON.stringify({ ...run.metadata, turn_id: "turn-1" })}, ${JSON.stringify(authority)}, 'assistant-1')`
      const sessions = yield* SessionQueries
      const header = yield* sessions.loadHistoryHeader("session-1")
      if (header === null) throw new Error("Missing session header")
      return yield* composeTurnContext(
        {
          memoryEnabled: false,
          sessions,
          runs: yield* RunQueries,
          skills: yield* catalogIn(root),
          memory: partialService<Memory["Service"]>("Memory", {
            withTurn: (use) => use(partialService<MemoryTurn>("MemoryTurn", {}))
          }),
          spaces: yield* SpaceStore,
          work: yield* WorkStore,
          wiki: partialService("Wiki", {}),
          answerBlocks: yield* AnswerBlockStore,
          chat: yield* ChatWriteStore,
          permissions: partialService("ToolApprovalPolicy", {}),
          rules: yield* PermissionRules,
          dataDir: "/nonexistent"
        },
        { source: "personal", header, starting: undefined, special: undefined },
        {
          sessionId: "session-1",
          runId: "run-1",
          availableTools: [{ name: "skill" }],
          messages: [{ role: ROLE.user, content: "/pantry /work what is low in /var?" }],
          signal: new AbortController().signal
        }
      )
    })
  )
  const requested = runtimeSections(context).find(
    (section) => section.key === "Requested Skill /pantry"
  )
  expect(requested?.text).toMatch(
    /^## Requested Skill \/pantry\n\nLoaded from user_installed_local_skill\. .*\n\n# pantry\n\nBase directory for this Skill: /su
  )
  expect(
    runtimeSections(context).filter((section) => section.key.startsWith("Requested Skill"))
  ).toEqual([
    expect.objectContaining({ key: "Requested Skill /pantry" }),
    expect.objectContaining({
      key: "Requested Skill /work",
      text: expect.stringContaining("Skill is not enabled")
    })
  ])
})
