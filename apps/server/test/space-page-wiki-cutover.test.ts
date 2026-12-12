import { createToolset } from "@arden-hq/loop"
import { Effect, Layer } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { expect, it } from "vitest"
import { automationWikiChangeSinkLayer } from "../src/automations/wiki-change-sink.js"
import { ACTOR, MEMORY_AUTHORITY } from "../src/execution/authority.js"
import { RunQueries } from "../src/persistence/runs/queries.js"
import { SessionQueries } from "../src/persistence/sessions/queries.js"
import { SpaceStore } from "../src/persistence/spaces/store.js"
import { WorkStore } from "../src/persistence/work/store.js"
import { spaceTools } from "../src/tools/spaces.js"
import { catalogNameProblems } from "../src/tools/tool-catalog.js"
import { scopedToolNames } from "../src/tools/tool-scopes.js"
import { wikiOperationTools } from "../src/tools/wiki-operations.js"
import { wikiTools } from "../src/tools/wiki.js"
import { GLOBAL_WIKI_LOCATION_AUTHORITY } from "../src/wiki/authority.js"
import { Wiki, wikiLayer } from "../src/wiki/service.js"
import { createSpaceWithPage } from "../src/wiki/space-page.js"
import { withTempDatabase } from "./fixtures/temp-database.js"
import { partialService, runAuthority, serverRunContext } from "./kit.js"

const AT = "2026-11-20T08:00:00.000Z"

const withSpaceWiki = async <A>(
  use: () => Effect.Effect<
    A,
    unknown,
    SqlClient.SqlClient | SpaceStore | SessionQueries | RunQueries | WorkStore | Wiki
  >
): Promise<A> => {
  const dir = await mkdtemp(join(tmpdir(), "arden-space-wiki-cutover-"))
  try {
    return await withTempDatabase(
      Effect.gen(function* () {
        const layer = wikiLayer({
          workingRoot: join(dir, "pages"),
          historyRoot: join(dir, ".wiki-history")
        }).pipe(Layer.provide(automationWikiChangeSinkLayer))
        return yield* use().pipe(Effect.provide(layer))
      })
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

it("removes space_page_* wrappers while keeping wiki_* tools in space, all and worker scopes", async () => {
  await withSpaceWiki(() =>
    Effect.gen(function* () {
      const spaces = yield* spaceTools
      const wiki = yield* wikiTools
      const wikiOps = yield* wikiOperationTools
      const spaceNames = spaces.map((tool) => tool.definition.name)
      expect(spaceNames).toEqual([
        "space_list",
        "space_board_read",
        "space_archive",
        "space_create",
        "space_settings_update"
      ])
      expect(spaceNames).not.toContain("space_page_read")
      expect(spaceNames).not.toContain("space_page_patch")
      expect(spaceNames).not.toContain("space_page_write")

      const scopes = scopedToolNames([...spaces, ...wiki, ...wikiOps])
      for (const scope of ["space", "all", "worker"] as const) {
        expect(scopes[scope].has("wiki_read_page")).toBe(true)
        expect(scopes[scope].has("wiki_patch_page")).toBe(true)
        expect(scopes[scope].has("wiki_edit_page")).toBe(true)
      }

      const problems = catalogNameProblems([...spaces, ...wiki, ...wikiOps]).filter((line) =>
        line.includes("space_page_")
      )
      expect(problems).toEqual([])
    })
  )
})

it("space-scoped wiki_* tools read, patch and edit the Space's page_id and refuse writes outside spaceOwnsPath", async () => {
  await withSpaceWiki(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const spaces = yield* SpaceStore
      const wiki = yield* Wiki

      const alpha = yield* createSpaceWithPage(
        { spaces, wiki },
        { name: "Alpha", instructions: { kind: "unwritten" } },
        { home: "projects" }
      )
      const beta = yield* createSpaceWithPage(
        { spaces, wiki },
        { name: "Beta", instructions: { kind: "unwritten" } },
        { home: "projects" }
      )
      if (
        alpha.page_id === null ||
        alpha.page_path === null ||
        beta.page_id === null ||
        beta.page_path === null
      ) {
        throw new Error("Expected both Spaces to have attached Wiki pages")
      }

      const globalPage = yield* wiki.create({
        path: "projects/shared-note.md",
        title: "Shared note",
        body: "# Shared note\n\nGlobal body line.\n",
        authority: GLOBAL_WIKI_LOCATION_AUTHORITY,
        commit: { actor: "user", origin: { kind: "user", via: "api" }, reason: "seed global page" }
      })

      yield* sql`INSERT INTO sessions (session_id, public_ref, started_at, last_activity, session_type, space_id)
        VALUES ('session-alpha', 'chat~alpha', ${AT}, ${AT}, 'chat', ${alpha.space_id})`
      yield* sql`INSERT INTO chat_runs (run_id, session_id, status, started_at, updated_at, metadata_json, assistant_message_id)
        VALUES ('run-alpha', 'session-alpha', 'running', ${AT}, ${AT},
          ${JSON.stringify({
            turn_id: "turn-1",
            run_context: {
              origin: { kind: "chat", session_id: "session-alpha", turn_id: "turn-1" },
              task: null
            }
          })},
          'assistant-alpha')`

      const tools = [...(yield* wikiTools), ...(yield* wikiOperationTools)]
      const authority = runAuthority({
        actor: { kind: ACTOR.taskWorker, item_id: "task-1", space_id: alpha.space_id },
        owns: {
          session_id: "session-alpha",
          space_id: alpha.space_id,
          automation_id: "task:task-1",
          chain_depth: 0,
          task_item_id: "task-1"
        },
        memory: { _tag: MEMORY_AUTHORITY.space, space_id: alpha.space_id },
        unattended: true
      })
      const toolset = createToolset(tools, {
        toJsonSchema: () => ({ type: "object" })
      })(
        serverRunContext({
          sessionId: "session-alpha",
          runId: "run-alpha",
          authority
        })
      )

      yield* Effect.promise(() =>
        expect(
          toolset.execute({
            name: "wiki_read_page",
            args: { path: alpha.page_path, column: 99999 },
            toolCallId: "invalid-column"
          })
        ).rejects.toThrow(/column/)
      )
      yield* Effect.promise(() =>
        expect(
          toolset.execute({
            name: "wiki_edit_page",
            args: { path: alpha.page_path, body: "## Closed\n" },
            toolCallId: "edit-before-read"
          })
        ).rejects.toThrow(/before changing it/)
      )

      const readAlpha = yield* Effect.promise(() =>
        toolset.execute({
          name: "wiki_read_page",
          args: { path: alpha.page_path },
          toolCallId: "read-alpha"
        })
      )
      expect(readAlpha.content).not.toContain(alpha.page_id)

      const patchedAlpha = yield* Effect.promise(() =>
        toolset.execute({
          name: "wiki_patch_page",
          args: {
            path: alpha.page_path,
            old_text: "## Open loops",
            new_text: "## Open loops\n\n- Tracked by Alpha worker"
          },
          toolCallId: "patch-alpha"
        })
      )
      expect(patchedAlpha.content).toContain(`Patched ${alpha.page_path}.`)
      expect((yield* wiki.read(alpha.page_id)).content).toContain("Tracked by Alpha worker")

      const editedAlpha = yield* Effect.promise(() =>
        toolset.execute({
          name: "wiki_edit_page",
          args: {
            path: alpha.page_path,
            body: "# Alpha\n\n## Open loops\n\n- Replaced by Alpha worker\n\n## Related\n"
          },
          toolCallId: "edit-alpha"
        })
      )
      expect(editedAlpha.content).toContain(`Updated ${alpha.page_path}.`)
      expect((yield* wiki.read(alpha.page_id)).content).toContain("Replaced by Alpha worker")

      yield* Effect.promise(() =>
        toolset.execute({
          name: "wiki_read_page",
          args: { path: beta.page_path },
          toolCallId: "read-beta"
        })
      )
      const betaBefore = (yield* wiki.read(beta.page_id)).content

      yield* Effect.promise(() =>
        expect(
          toolset.execute({
            name: "wiki_patch_page",
            args: {
              path: beta.page_path,
              old_text: "## Open loops",
              new_text: "## Open loops\n\n- Cross-space leak"
            },
            toolCallId: "patch-beta"
          })
        ).rejects.toThrow(`Space runs may write only within ${alpha.page_path}`)
      )

      yield* Effect.promise(() =>
        expect(
          toolset.execute({
            name: "wiki_edit_page",
            args: {
              path: beta.page_path,
              body: "# Beta\n\nHijacked body\n"
            },
            toolCallId: "edit-beta"
          })
        ).rejects.toThrow(`Space runs may write only within ${alpha.page_path}`)
      )

      expect((yield* wiki.read(beta.page_id)).content).toBe(betaBefore)

      const globalBefore = (yield* wiki.read(globalPage.pageId)).content
      yield* Effect.promise(() =>
        expect(
          toolset.execute({
            name: "wiki_patch_page",
            args: {
              path: globalPage.path,
              old_text: "Global body line.",
              new_text: "Modified by Space worker."
            },
            toolCallId: "patch-global"
          })
        ).rejects.toThrow(`Space runs may write only within ${alpha.page_path}`)
      )

      expect((yield* wiki.read(globalPage.pageId)).content).toBe(globalBefore)
    })
  )
})

it("records the Space ref instead of raw space_id UUID in wiki attach commit reasons", async () => {
  await withSpaceWiki(() =>
    Effect.gen(function* () {
      const spaces = yield* SpaceStore
      const wiki = yield* Wiki
      const space = yield* createSpaceWithPage(
        { spaces, wiki },
        { name: "Customer Escalations", instructions: { kind: "unwritten" } }
      )
      if (space.page_id === null) {
        throw new Error("Expected Space to have an attached Wiki page")
      }
      const history = yield* wiki.history(space.page_id, { limit: 5 })
      expect(history.commits.length).toBeGreaterThan(0)
      const reasons = history.commits.map((commit) => commit.reason)
      expect(reasons).toContain(`attach Memory page to Space ${space.space_ref}`)
      for (const reason of reasons) {
        expect(reason).not.toContain(space.space_id)
      }
    })
  )
})
