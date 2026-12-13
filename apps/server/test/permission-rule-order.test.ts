import { describe, expect, it } from "vitest"
import { APPROVAL_MODES } from "@arden-hq/protocol/permissions"
import { call, tool } from "./authority-decide-kit.js"
import { narrow } from "../src/execution/delegation.js"
import { deriveAuthority, type AdmissionFacts } from "../src/execution/authority.js"
import type { RunPolicy } from "../src/execution/policy.js"
import {
  jobHoldsShell,
  matchesCommand,
  matchesTool,
  pathDecision,
  ruleDecision,
  ruleListsOf,
  stricterRules,
  type RunRules
} from "../src/execution/rules.js"
import type {
  PermissionRule,
  RuleDecision,
  RuleList
} from "../src/persistence/permissions/rules.js"
import { hostCommandNeed } from "../src/tools/shell-policy.js"
import { decide, type CallFacts, type ToolFacts } from "../src/execution/decide.js"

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

const admitted = (facts: Partial<AdmissionFacts>) =>
  deriveAuthority({
    sessionId: "chat-1",
    context: { origin: { kind: "chat", session_id: "chat-1", turn_id: "t1" }, task: null },
    policy: policy(null),
    originOwner: null,
    chatOwner: null,
    ...facts
  })

const automation = (purpose: "user_automation" | "system", spaceId: string | null) =>
  admitted({
    context: {
      origin: { kind: "automation", automation_id: "auto", occurrence_id: "o1" },
      task: null
    },
    originOwner: { kind: "automation", key: "auto", purpose, handler: null },
    policy: policy(spaceId)
  })

const LAB: RuleList = { kind: "space", spaceId: "lab" }
const GLOBAL: RuleList = { kind: "global" }

const rule = (list: RuleList, decision: RuleDecision, tool = "browser_act"): PermissionRule => ({
  id: `${list.kind}-${decision}-${tool}`,
  subject: { kind: "tool", tool, server: null },
  list,
  decision,
  source: { kind: "settings", runId: null },
  createdAt: "2026-10-31T00:00:00.000Z",
  fromRuleId: null
})

const browser = (own: RuleList | undefined, rules: ReadonlyArray<PermissionRule>) =>
  ruleDecision(
    { own, rules } satisfies RunRules,
    matchesTool({ tool: "browser_act", server: null, site: undefined })
  )

describe("which lists a run reads", () => {
  it.each([
    ["a chat in a Space", admitted({ policy: policy("lab") }), [LAB, GLOBAL]],
    ["a chat in no Space", admitted({}), [GLOBAL]],
    [
      "a user automation whose chat is in a Space",
      automation("user_automation", "lab"),
      [{ kind: "automation", automationId: "auto" }, LAB, GLOBAL]
    ],
    [
      "a user automation whose chat is in no Space",
      automation("user_automation", null),
      [{ kind: "automation", automationId: "auto" }, GLOBAL]
    ],
    ["Arden's own job with no Space", automation("system", null), [{ kind: "system" }, GLOBAL]]
  ] as const)("%s", (_case, authority, lists) => {
    expect(ruleListsOf(authority)).toEqual(lists)
  })
})

it("applies the strictest matching rule across scopes, modes, delegation and one-time approvals", () => {
  const job = automation("user_automation", "lab")
  const delegate = (mode: "work" | "research" | "code", parent = job) =>
    narrow(parent, {
      mode,
      sessionId: mode,
      parentRunId: "parent",
      workspaceRoot: null,
      taskItemId: null
    })
  const local = { kind: "automation", automationId: "auto" } as const
  const target = tool("browser_act", { action: "write", default_approval: "ask" })
  const options = [undefined, "allow", "ask", "never"] as const
  const matches = matchesTool({ tool: "browser_act", server: null, site: undefined })
  for (const parent of [
    job,
    delegate("work"),
    delegate("work", delegate("work")),
    delegate("research"),
    delegate("code")
  ]) {
    expect(ruleListsOf(parent)).toEqual([local, LAB, GLOBAL])
    const available = parent.actor.kind !== "agent" || parent.actor.mode === "work"
    for (const global of options)
      for (const space of options)
        for (const own of options) {
          const rules = [
            ...(global === undefined ? [] : [rule(GLOBAL, global)]),
            ...(space === undefined ? [] : [rule(LAB, space)]),
            ...(own === undefined ? [] : [rule(local, own)])
          ]
          const strongest = (["never", "ask", "allow"] as const).find((key) =>
            [global, space, own].includes(key)
          )
          const read = { own: LAB, automation: local, rules }
          const decision = ruleDecision(read, matches)
          expect(decision).toBe(strongest)
          expect(ruleDecision({ ...read, rules: [...rules].reverse() }, matches)).toBe(strongest)
          for (const mode of APPROVAL_MODES)
            for (const approved of [false, true]) {
              const verdict = decide(
                parent,
                { mode, state: "active", rule: decision },
                call(target, { available, approved })
              )
              const blocked = mode === "read_only" || !available || strongest === "never"
              const allowed =
                approved || strongest === "allow" || (strongest === undefined && mode === "allow")
              const permitted = allowed ? "allow" : "ask"
              expect(verdict.kind).toBe(blocked ? "deny" : permitted)
            }
        }
  }
  expect(ruleListsOf(delegate("work", automation("system", null)))).toEqual([
    { kind: "system" },
    GLOBAL
  ])
})

it("honors an explicit Ask for local records during a run and leaves final bookkeeping alone", () => {
  const record = call(tool("email_compose", { action: "write", effect: "run_record" }))
  const chat = admitted({})
  for (const mode of APPROVAL_MODES) {
    const live = { mode, state: "active", rule: "ask" } as const
    expect(decide(chat, live, record)).toMatchObject({
      kind: "ask",
      reason: "override",
      presentation: { helper: false, delivery: "pause" }
    })
    expect(decide(chat, live, { ...record, approved: true }).kind).toBe("allow")
    expect(decide(chat, { ...live, rule: undefined }, record).kind).toBe("allow")
    expect(decide(chat, { ...live, rule: "never" }, record).kind).toBe("deny")
    expect(decide(chat, { ...live, state: "settling" }, record).kind).toBe("allow")
  }
})

describe("the order the rules decide in", () => {
  it.each([
    [
      "a Space ask beats a global allow inside the Space",
      LAB,
      [rule(GLOBAL, "allow"), rule(LAB, "ask")],
      "ask"
    ],
    [
      "a global ask still asks inside a Space with an allow",
      LAB,
      [rule(GLOBAL, "ask"), rule(LAB, "allow")],
      "ask"
    ],
    [
      "a global never is a floor no Space allow lifts",
      LAB,
      [rule(GLOBAL, "never"), rule(LAB, "allow")],
      "never"
    ],
    [
      "a Space never refuses inside the Space",
      LAB,
      [rule(GLOBAL, "allow"), rule(LAB, "never")],
      "never"
    ],
    [
      "outside the Space, a Space ask is not read",
      undefined,
      [rule(GLOBAL, "allow"), rule(LAB, "ask")],
      "allow"
    ],
    [
      "outside the Space, a Space allow is not read",
      undefined,
      [rule(GLOBAL, "ask"), rule(LAB, "allow")],
      "ask"
    ],
    [
      "a Space with no rule for the tool falls to the global list",
      LAB,
      [rule(GLOBAL, "ask"), rule(LAB, "allow", "email_send")],
      "ask"
    ],
    [
      "no rule for the tool leaves it to the mode",
      LAB,
      [rule(LAB, "allow", "email_send")],
      undefined
    ]
  ] as const)("%s", (_case, own, rules, decision) => {
    expect(browser(own, rules)).toBe(decision)
  })

  it("a connector rule covers every tool of its server, and a tool's own rule beats it only by rank", () => {
    const connector: PermissionRule = {
      ...rule(GLOBAL, "allow"),
      id: "connector",
      subject: { kind: "connector", server: "github" }
    }
    const call = matchesTool({
      tool: "mcp__github__create_issue",
      server: "github",
      site: undefined
    })
    expect(ruleDecision({ own: undefined, rules: [connector] }, call)).toBe("allow")
    expect(
      ruleDecision(
        { own: undefined, rules: [connector, rule(GLOBAL, "ask", "mcp__github__create_issue")] },
        call
      )
    ).toBe("ask")
    expect(
      ruleDecision(
        { own: undefined, rules: [connector] },
        matchesTool({ tool: "x", server: null, site: undefined })
      )
    ).toBe(undefined)
  })
})

describe("a host command", () => {
  it("reports a global ask even for a specifically allowed command", () => {
    const allow: PermissionRule = {
      ...rule(LAB, "allow"),
      subject: { kind: "command", executable: "/usr/bin/git", argumentPrefix: ["status"] }
    }
    const ask: PermissionRule = { ...rule(GLOBAL, "ask"), subject: { kind: "host_commands" } }
    expect(stricterRules({ own: LAB, rules: [allow, ask] }, false)).toEqual([
      { rule_id: allow.id, by: ask.id }
    ])
  })

  it.each([
    [
      "host ask with a command allow",
      { hostAsk: true, rule: "allow", modeSkips: false },
      "owner_card"
    ],
    ["host ask in Never ask", { hostAsk: true, rule: undefined, modeSkips: true }, "owner_card"],
    [
      "a command never beats the host ask",
      { hostAsk: true, rule: "never", modeSkips: true },
      "refuse"
    ],
    ["a command ask in Never ask", { hostAsk: false, rule: "ask", modeSkips: true }, "owner_card"],
    [
      "a command ask when the mode asks",
      { hostAsk: false, rule: "ask", modeSkips: false },
      "owner_card"
    ],
    ["a command allow", { hostAsk: false, rule: "allow", modeSkips: false }, "none"],
    ["no rule, the mode runs it", { hostAsk: false, rule: undefined, modeSkips: true }, "none"],
    ["no rule, the mode asks", { hostAsk: false, rule: undefined, modeSkips: false }, "card"]
  ] as const)("%s", (_case, input, need) => {
    expect(hostCommandNeed({ systemJob: false, ...input })).toBe(need)
  })

  it.each([
    ["no rule", { hostAsk: false, rule: undefined, modeSkips: true }, "unlisted"],
    ["a command ask", { hostAsk: false, rule: "ask", modeSkips: true }, "unlisted"],
    ["a command allow", { hostAsk: false, rule: "allow", modeSkips: true }, "none"],
    ["a command never", { hostAsk: false, rule: "never", modeSkips: true }, "refuse"]
  ] as const)("in a built-in job: %s", (_case, input, need) => {
    expect(hostCommandNeed({ systemJob: true, ...input })).toBe(need)
  })
})

describe("a built-in job's shell", () => {
  const SYSTEM: RuleList = { kind: "system" }
  const command = (
    list: RuleList,
    decision: RuleDecision,
    executable = "/usr/bin/git"
  ): PermissionRule => ({
    ...rule(list, decision),
    id: `${list.kind}-${decision}-${executable}`,
    subject: { kind: "command", executable, argumentPrefix: [] }
  })
  const job = automation("system", null)
  const runRules = (rules: ReadonlyArray<PermissionRule>): RunRules => ({
    own: SYSTEM,
    rules
  })

  it("is held only with a command allow in the jobs' list", () => {
    expect(jobHoldsShell(job, runRules([]))).toBe(false)
    expect(jobHoldsShell(job, runRules([command(GLOBAL, "allow")]))).toBe(false)
    expect(jobHoldsShell(job, runRules([rule(SYSTEM, "allow", "exec_command")]))).toBe(false)
    expect(jobHoldsShell(job, runRules([command(SYSTEM, "ask")]))).toBe(false)
    expect(jobHoldsShell(job, runRules([command(SYSTEM, "allow")]))).toBe(true)
    expect(jobHoldsShell(job, runRules([]))).toBe(false)
  })

  it("is held by no run but a built-in job's", () => {
    const rules = runRules([command(SYSTEM, "allow")])
    expect(jobHoldsShell(automation("user_automation", null), rules)).toBe(false)
    expect(jobHoldsShell(automation("system", "lab"), rules)).toBe(false)
    expect(jobHoldsShell(admitted({}), rules)).toBe(false)
  })
})

it("a command rule with an argument prefix matches only calls that start with it", () => {
  const push: PermissionRule = {
    ...rule(GLOBAL, "allow"),
    subject: { kind: "command", executable: "/usr/bin/git", argumentPrefix: ["push"] }
  }
  const decided = (args: ReadonlyArray<string>) =>
    ruleDecision(
      { own: undefined, rules: [push] },
      matchesCommand({ executable: "/usr/bin/git", arguments: args })
    )
  expect(decided(["push", "origin"])).toBe("allow")
  expect(decided(["status"])).toBeUndefined()
  expect(decided([])).toBeUndefined()
})

it("a site rule decides its tool on its site and nowhere else", () => {
  const site = (origin: string, decision: RuleDecision): PermissionRule => ({
    ...rule(LAB, decision),
    id: `site-${origin}-${decision}`,
    subject: { kind: "site", tool: "browser_act", origin }
  })
  const on = (origin: string | undefined, rules: ReadonlyArray<PermissionRule>) =>
    ruleDecision(
      { own: LAB, rules },
      matchesTool({ tool: "browser_act", server: null, site: origin })
    )
  const lever = site("https://jobs.lever.co", "allow")
  expect({
    "its site": on("https://jobs.lever.co", [lever]),
    "another site": on("https://evil.example", [lever]),
    "no site": on(undefined, [lever]),
    "beside the tool's own ask": on("https://jobs.lever.co", [lever, rule(LAB, "ask")]),
    "under a global never": on("https://jobs.lever.co", [lever, rule(GLOBAL, "never")])
  }).toEqual({
    "its site": "allow",
    "another site": undefined,
    "no site": undefined,
    "beside the tool's own ask": "ask",
    "under a global never": "never"
  })
})

it("an allow rule for uploads does not skip the outside-folder card", () => {
  const upload: ToolFacts = {
    name: "browser_upload",
    effect: "external",
    action: "execute",
    changes_state: true,
    read_only_mode: undefined,
    default_approval: "ask",
    always_ask: false,
    approval_bypass: false,
    refuse_unattended: true,
    per_call: true,
    standing: undefined
  }
  const call = (requirement: boolean): CallFacts => ({
    tool: upload,
    available: true,
    unattended_scope: false,
    floor: undefined,
    target: undefined,
    requirement,
    user_only: true,
    reads_only: false,
    impact: { kind: "outward", category: "external_send" },
    approved: false
  })
  const live = { state: "active", mode: "allow", rule: "allow" } as const
  expect(decide(admitted({}), live, call(true))).toMatchObject({
    kind: "ask",
    reason: "requirement"
  })
  expect(decide(admitted({}), live, call(false)).kind).toBe("allow")
})

describe("a path rule", () => {
  const pathRule = (
    list: RuleList,
    decision: "allow" | "never",
    path: string,
    access: "read" | "change"
  ): PermissionRule => ({
    id: `${list.kind}-${decision}-${access}-${path}`,
    subject: { kind: "path", path, access },
    list,
    decision,
    source: { kind: "settings", runId: null },
    createdAt: "2026-11-01T00:00:00.000Z",
    fromRuleId: null
  })
  const decides = (
    rules: ReadonlyArray<PermissionRule>,
    target: string | { lexical: string; real: string },
    access: "read" | "change",
    foldCase = false
  ) =>
    pathDecision(
      { own: LAB, rules },
      typeof target === "string" ? { lexical: target, real: target } : target,
      access,
      foldCase
    )

  it("shows the same folder override as the disk enforces", () => {
    const block = pathRule(GLOBAL, "never", "/Users/me/Documents", "read")
    const folder = "/Users/me/documents/work"
    const allow = pathRule(LAB, "allow", folder, "change")
    const rules = [allow, block]
    for (const foldCase of [false, true]) {
      expect(decides(rules, folder, "change", foldCase)).toBe(foldCase ? "never" : "allow")
      expect(stricterRules({ own: LAB, rules }, foldCase)).toEqual(
        foldCase ? [{ rule_id: allow.id, by: block.id }] : []
      )
    }
  })

  it("never in any list wins over an allow, a deeper one too", () => {
    const rules = [
      pathRule(GLOBAL, "never", "/Users/me/Documents", "read"),
      pathRule(LAB, "allow", "/Users/me/Documents/demo", "change")
    ]
    expect(decides(rules, "/Users/me/Documents/demo/a.md", "change")).toBe("never")
    expect(decides(rules, "/Users/me/Documents/demo/a.md", "read")).toBe("never")
  })

  it("a never on changing leaves reading alone; a never on reading stops both", () => {
    const noChange = [pathRule(LAB, "never", "/Users/me/taxes", "change")]
    expect(decides(noChange, "/Users/me/taxes/2026.pdf", "read")).toBeUndefined()
    expect(decides(noChange, "/Users/me/taxes/2026.pdf", "change")).toBe("never")
  })

  it("an allow to change also allows using; an allow to use does not allow changing", () => {
    expect(
      decides(
        [pathRule(LAB, "allow", "/Users/me/src/demo", "change")],
        "/Users/me/src/demo/x",
        "read"
      )
    ).toBe("allow")
    expect(
      decides([pathRule(LAB, "allow", "/Users/me/cv", "read")], "/Users/me/cv/cv.pdf", "change")
    ).toBeUndefined()
  })

  it("holds only inside its folder, not beside it", () => {
    const rules = [pathRule(LAB, "never", "/Users/me/src/demo", "read")]
    expect(decides(rules, "/Users/me/src/demo-two/a", "read")).toBeUndefined()
    expect(decides(rules, "/Users/me/src/demo", "read")).toBe("never")
  })

  it("a never matches the path as asked for and its real path, any case where the disk ignores case", () => {
    const rules = [pathRule(LAB, "never", "/Users/me/Documents", "read")]
    expect(
      decides(rules, { lexical: "/Users/me/link/a", real: "/Users/me/Documents/a" }, "read")
    ).toBe("never")
    expect(decides(rules, { lexical: "/Users/me/Documents/a", real: "/Volumes/x/a" }, "read")).toBe(
      "never"
    )
    expect(decides(rules, "/Users/me/DOCUMENTS/a", "read", true)).toBe("never")
    expect(decides(rules, "/Users/me/DOCUMENTS/a", "read", false)).toBeUndefined()
  })

  it("an allow holds only on the real path: a link into it from outside is not allowed", () => {
    const rules = [pathRule(LAB, "allow", "/Users/me/src/demo", "change")]
    expect(
      decides(rules, { lexical: "/Users/me/src/demo/link", real: "/etc/hosts" }, "change")
    ).toBeUndefined()
  })
})
