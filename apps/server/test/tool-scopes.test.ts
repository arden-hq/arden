import { Schema } from "effect"
import { expect, it } from "vitest"
import {
  ACTOR,
  authorityScopes,
  deriveAuthority,
  type RunAuthority
} from "../src/execution/authority.js"
import { narrow } from "../src/execution/delegation.js"
import { RUN_CAPABILITY, type RunCapability, type ToolScopeKey } from "../src/execution/policy.js"
import { reachOf } from "../src/tools/approval-policy.js"
import { defineServerTool, type ServerTool } from "../src/tools/define.js"
import { readToolMeta, writeToolMeta } from "../src/tools/tool-kit.js"
import { scopedRunToolNames, scopedToolNames } from "../src/tools/tool-scopes.js"

const claimRecord: ServerTool = defineServerTool({
  name: "claim_record",
  description: "Record a research claim.",
  parameters: Schema.toStandardSchemaV1(Schema.Struct({})),
  metadata: writeToolMeta({
    effect: "arden_db",
    destructive: false,
    display_name: "Record Claim",
    kind: "research",
    source: "_research",
    internal_catalog: true,
    private_scope: "agent_research"
  }),
  execute: async () => ({ result: "ok", preview: "ok" })
})

const saveChatSummary: ServerTool = defineServerTool({
  name: "save_chat_summary",
  description: "Save chat summary.",
  parameters: Schema.toStandardSchemaV1(Schema.Struct({})),
  metadata: writeToolMeta({
    effect: "arden_db",
    destructive: false,
    display_name: "Save Chat Summary",
    source: "_summaries",
    internal_catalog: true,
    private_scope: "chat_summary"
  }),
  execute: async () => ({ result: "ok", preview: "ok" })
})

const workerExcludedPrivate: ServerTool = defineServerTool({
  name: "spaces_private_write",
  description: "Excluded from worker.",
  parameters: Schema.toStandardSchemaV1(Schema.Struct({})),
  metadata: writeToolMeta({
    effect: "arden_db",
    destructive: false,
    display_name: "Spaces Private",
    source: "_spaces",
    internal_catalog: true,
    private_scope: "agent_research"
  }),
  execute: async () => ({ result: "ok", preview: "ok" })
})

const wikiRead: ServerTool = defineServerTool({
  name: "wiki_read",
  description: "Read wiki.",
  parameters: Schema.toStandardSchemaV1(Schema.Struct({})),
  metadata: readToolMeta({
    display_name: "Read Wiki",
    source: "_wiki"
  }),
  execute: async () => ({ result: "ok", preview: "ok" })
})

const wikiWrite: ServerTool = defineServerTool({
  name: "wiki_write",
  description: "Write wiki.",
  parameters: Schema.toStandardSchemaV1(Schema.Struct({})),
  metadata: writeToolMeta({
    effect: "arden_db",
    destructive: false,
    display_name: "Write Wiki",
    source: "_wiki"
  }),
  execute: async () => ({ result: "ok", preview: "ok" })
})

const tools = [claimRecord, saveChatSummary, workerExcludedPrivate, wikiRead, wikiWrite]
const scopes = scopedToolNames(tools)
const researchActor = {
  kind: ACTOR.agent,
  mode: "research",
  parent_run_id: "parent-run",
  root: ACTOR.taskWorker
} as const
const holder = { kind: "run", actor: researchActor } as const

const available = (primary: ToolScopeKey, intersections: ReadonlyArray<ToolScopeKey>) => [
  ...scopedRunToolNames(tools, scopes, primary, intersections, holder)
]

it("keeps private_scope internal tools available when intersected with parent scopes", () => {
  const parents: ReadonlyArray<ToolScopeKey> = [
    "space",
    "prep",
    "read_only",
    "reports",
    "browser",
    "agent_code"
  ]
  const results = Object.fromEntries(
    parents.map((parent) => [parent, available("agent_research", [parent, "worker"])])
  )
  expect(results).toEqual({
    space: ["claim_record", "wiki_read"],
    prep: ["claim_record", "wiki_read"],
    read_only: ["claim_record", "wiki_read"],
    reports: ["claim_record", "wiki_read"],
    browser: ["claim_record", "wiki_read"],
    agent_code: ["claim_record"]
  })
  expect(available("chat_summary", ["space", "worker"])).toEqual(["save_chat_summary"])
  expect(available("chat_summary", ["read_only", "worker"])).toEqual(["save_chat_summary"])
})

it("still blocks private_scope tools under none, mismatched primary scopes, or worker exclusions", () => {
  expect({
    withNone: available("agent_research", ["none", "worker"]),
    allPrimary: available("all", []),
    spacePrimary: available("space", ["worker"]),
    readOnlyPrimary: available("read_only", ["worker"]),
    withoutWorker: available("agent_research", ["space"])
  }).toEqual({
    withNone: [],
    allPrimary: ["wiki_read", "wiki_write"],
    spacePrimary: ["wiki_read", "wiki_write"],
    readOnlyPrimary: ["wiki_read"],
    withoutWorker: ["claim_record", "spaces_private_write", "wiki_read"]
  })
})

it("keeps claim_record reachable through reachOf for a Space task's research agent unless live scope is none", () => {
  const parent = deriveAuthority({
    sessionId: "task-chat",
    context: {
      origin: { kind: "task", item_id: "task-1", occurrence_id: "o1" },
      task: { item_id: "task-1", generation: 1 }
    },
    policy: {
      authority_session_id: "task-chat",
      budget_id: "budget",
      budget_generation: 0,
      execution: { mode: "worker" },
      capabilities: [RUN_CAPABILITY.space],
      auto_approve: false,
      google_accounts: null,
      space: { space_id: "space-a", generation: 1, inference: { enabled: false } }
    },
    originOwner: null,
    chatOwner: { kind: "task", key: "tasks-a", spaceId: "space-a" }
  })
  const child: RunAuthority = narrow(parent, {
    mode: "research",
    sessionId: "research-chat",
    parentRunId: "task-run",
    workspaceRoot: null,
    taskItemId: "task-1"
  })
  const [primary, ...intersections] = authorityScopes(child)
  const reachFor = (currentScope: RunCapability | undefined, tool: ServerTool) =>
    reachOf({
      authority: child,
      live: { rules: [], currentScope },
      tool,
      scopeNames: scopes
    }).available

  expect({
    scoped: [
      ...scopedRunToolNames(tools, scopes, primary, intersections, {
        kind: "run",
        actor: child.actor
      })
    ],
    liveSpaceClaim: reachFor(RUN_CAPABILITY.space, claimRecord),
    livePrepClaim: reachFor(RUN_CAPABILITY.prep, claimRecord),
    liveNoneClaim: reachFor(RUN_CAPABILITY.none, claimRecord),
    liveSpaceWrite: reachFor(RUN_CAPABILITY.space, wikiWrite)
  }).toEqual({
    scoped: ["claim_record", "wiki_read"],
    liveSpaceClaim: true,
    livePrepClaim: true,
    liveNoneClaim: false,
    liveSpaceWrite: false
  })
})
