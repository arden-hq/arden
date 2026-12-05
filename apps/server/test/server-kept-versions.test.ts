import type { ToolContext } from "@arden-hq/loop"
import type {
  Commit,
  ManagedFileRepositoryShape,
  ResourceChange,
  ResourceVersion
} from "@arden-hq/revisions/effect"
import { Effect } from "effect"
import { describe, expect, it } from "vitest"

import type { ServerTool } from "../src/tools/define.js"
import type { ServerRunContext } from "../src/tools/run-context.js"
import { hashInputPaths } from "../src/tools/tool-contract.js"
import { toolParametersJsonSchema } from "../src/tools/tool-json-schema.js"
import { wikiChangeTools } from "../src/tools/wiki-change.js"
import { makeWikiChangeMethods } from "../src/wiki/change.js"
import { Wiki } from "../src/wiki/service.js"
import { snapshotOf, type PageRecord } from "../src/wiki/snapshot.js"
import { partialService, serverRunContext } from "./kit.js"

const hash = (character: string): string => character.repeat(64)
const HEX_64 = /[0-9a-f]{64}/

const context = (run: ServerRunContext = serverRunContext()): ToolContext<ServerRunContext> => ({
  run,
  signal: new AbortController().signal,
  toolCallId: "call-fixture",
  messages: []
})

const named = (tools: ReadonlyArray<ServerTool>, name: string): ServerTool => {
  const tool = tools.find((candidate) => candidate.definition.name === name)
  if (tool === undefined) throw new Error(`Missing tool ${name}`)
  return tool
}

const hashInputsOf = (tools: ReadonlyArray<ServerTool>): ReadonlyArray<string> =>
  tools.flatMap((tool) =>
    hashInputPaths(tool.definition.name, tool.entry(toolParametersJsonSchema).parameters)
  )

describe("wiki_read_change by page link", () => {
  const version = (resourceId: string, path: string, content: string): ResourceVersion => ({
    resourceId,
    path,
    blobId: hash(content),
    state: "active",
    versionId: hash(content)
  })
  const commit = (
    id: string,
    timestamp: string,
    changes: ReadonlyArray<ResourceChange>
  ): Commit => ({
    commitId: hash(id),
    parentId: null,
    treeId: hash(id),
    actor: "arden",
    origin: "filesystem",
    reason: `change ${id}`,
    timestamp,
    changes
  })
  const edit = (before: ResourceVersion | null, after: ResourceVersion | null): ResourceChange => ({
    action: before === null ? "create" : "update",
    before,
    after
  })

  const arden1 = version("arden", "projects/arden.md", "1")
  const arden2 = version("arden", "projects/arden.md", "2")
  const notes1 = version("notes", "projects/notes.md", "3")
  const gone1 = version("gone", "projects/gone.md", "4")
  const [plan1, plan2, plan3, plan4] = ["5", "6", "7", "8"].map((content) =>
    version("plan", "projects/plan.md", content)
  ) as [ResourceVersion, ResourceVersion, ResourceVersion, ResourceVersion]
  const commits = [
    commit("h", "2026-11-04T16:00:00.000000Z", [edit(plan3, plan4)]),
    commit("f", "2026-11-04T15:00:00.000000Z", [edit(plan2, plan3)]),
    commit("e", "2026-11-04T14:00:00.000000Z", [edit(plan1, plan2)]),
    commit("d", "2026-11-04T13:00:00.000000Z", [edit(null, plan1)]),
    commit("c", "2026-11-04T12:00:00.000000Z", [edit(null, notes1)]),
    commit("b", "2026-11-04T11:00:00.000000Z", [edit(arden1, arden2)]),
    commit("9", "2026-11-04T10:30:00.000000Z", [edit(null, gone1)]),
    commit("a", "2026-11-04T10:00:00.000000Z", [edit(null, arden1)])
  ]
  const page = (resource: ResourceVersion, title: string): PageRecord => ({
    resource,
    page: {
      pageId: resource.resourceId,
      title,
      aliases: [],
      lifecycle: "active",
      redirectTo: null,
      metadata: {},
      body: "",
      content: ""
    }
  })

  const position = (commitId: string | null | undefined, fallback: number): number =>
    commitId == null ? fallback : commits.findIndex((each) => each.commitId === commitId)
  const versionAt = (commitId: string | null, resourceId: string): ResourceVersion | null =>
    commitId === null
      ? null
      : (commits
          .slice(position(commitId, 0))
          .flatMap((each) => each.changes)
          .find((change) => change.after?.resourceId === resourceId)?.after ?? null)
  const diffText = (before: ResourceVersion | null, after: ResourceVersion | null): string =>
    `-${before?.versionId.slice(0, 1) ?? "nothing"}\n+${after?.versionId.slice(0, 1) ?? "nothing"}\n`

  const repository = partialService<ManagedFileRepositoryShape>("Repository", {
    history: (options) =>
      Effect.succeed(
        commits
          .slice(position(options?.start, 0), position(options?.stopBefore, commits.length))
          .filter(
            (each) =>
              options?.resourceId == null ||
              each.changes.some(
                (change) => (change.after ?? change.before)?.resourceId === options.resourceId
              )
          )
      ),
    diffPage: (base, head, resourceId) => {
      const before = versionAt(base, resourceId)
      const after = versionAt(head, resourceId)
      return Effect.succeed({
        resourceId,
        before,
        after,
        offset: 0,
        endOffset: 20,
        hasMore: false,
        unifiedDiff: diffText(before, after)
      })
    },
    diffVersionsPage: (before, after) =>
      Effect.succeed({
        offset: 0,
        endOffset: 20,
        hasMore: false,
        unifiedDiff: diffText(before, after)
      })
  })
  const tools = Effect.runSync(
    wikiChangeTools.pipe(
      Effect.provideService(
        Wiki,
        partialService<Wiki["Service"]>("Wiki", {
          snapshot: () =>
            Effect.succeed(
              snapshotOf(hash("c"), [
                page(arden2, "Arden"),
                page(notes1, "Notes"),
                page(plan4, "Plan")
              ])
            ),
          ...makeWikiChangeMethods(repository)
        })
      )
    )
  )
  const read = (args: Record<string, string>, runId = "chat-run") =>
    named(tools, "wiki_read_change").execute(args, context(serverRunContext({ runId })))

  it("takes no hash from the model", () => {
    expect(hashInputsOf(tools)).toEqual([])
  })

  it("opens the page's latest change and shows no hash", async () => {
    const result = await read({ page: "arden:memory/projects/arden.md" })
    expect(result.is_error).toBe(false)
    expect(result.content).toContain("Saved 2026-11-04T11:00:00.000000Z")
    expect(result.content).toContain("-1\n+2")
    expect(result.content).not.toMatch(HEX_64)
  })

  it("opens the change in effect at a listed time", async () => {
    const result = await read({
      page: "arden:memory/projects/arden.md",
      at: "2026-11-04T10:00:00.000Z"
    })
    expect(result.content).toContain("Saved 2026-11-04T10:00:00.000000Z")
    expect(result.content).toContain("-nothing\n+1")
    const between = await read({
      page: "arden:memory/projects/arden.md",
      at: "2026-11-04T10:30:00.000Z"
    })
    expect(between.content).toContain("Saved 2026-11-04T10:00:00.000000Z")
  })

  it("finds a page that is no longer in Memory by the path it had", async () => {
    const result = await read({ page: "projects/gone.md" })
    expect(result.content).toContain("Saved 2026-11-04T10:30:00.000000Z")
  })

  it("opens only the latest change, or at a named time", async () => {
    const latest = await read({ page: "arden:memory/projects/plan.md" })
    expect(latest.content).toContain("-7\n+8")
    const named = await read({
      page: "arden:memory/projects/plan.md",
      at: "2026-11-04T15:00:00.000000Z"
    })
    expect(named.content).toContain("-6\n+7")
  })
})
