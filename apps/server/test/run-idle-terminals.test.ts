import { RUN_LIST_FILTER, RUN_PAGE, runDecoders, runRoutes } from "@arden-hq/protocol/runs"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { Schema } from "effect"
import { afterEach, describe, expect, it } from "vitest"

import { startServer, type ServerHandle } from "../src/index.js"
import type { ModelHost } from "../src/models/host.js"
import { newChat } from "./fixtures/new-chat.js"

const MODEL = "fixture/gpt-test"
const modelHost: ModelHost = {
  models: [
    {
      id: MODEL,
      name: "GPT test",
      provider: { id: "openai", name: "OpenAI" },
      reasoningEfforts: [],
      context: { hardLimit: 128_000, compactionTrigger: 100_000 }
    }
  ],
  defaults: {
    chatModelId: MODEL,
    reasoningEfforts: {},
    roles: {
      background: { modelId: null, reasoningEffort: null },
      helper: { modelId: null, reasoningEffort: null }
    }
  }
}

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup().catch(() => undefined)
})

describe("RunRoutes.list idle with background terminals", () => {
  it("reports idle=false while a stored command exit notice is pending delivery", async () => {
    const folder = await mkdtemp(join(tmpdir(), "arden-run-idle-"))
    cleanups.push(() => rm(folder, { recursive: true, force: true }))
    const databasePath = join(folder, "arden.db")
    const open = async () => {
      const server = await startServer({
        port: 0,
        databasePath,
        sharedSkillRoots: [],
        memory: false,
        modelHost
      })
      cleanups.push(() => server.stop({ reason: "quit", budgetMs: 5_500 }))
      return server
    }
    const readIdle = async (server: ServerHandle): Promise<boolean> => {
      const response = await server.fetch(
        runRoutes.list({
          filter: { kind: RUN_LIST_FILTER.all },
          active: true,
          limit: 25,
          page: { kind: RUN_PAGE.first }
        })
      )
      expect(response.status).toBe(200)
      return runDecoders.list(await response.json()).idle
    }

    const first = await open()
    expect(await readIdle(first)).toBe(true)
    const created = await first.fetch("/sessions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(newChat())
    })
    const { session_id: sessionId } = Schema.decodeUnknownSync(
      Schema.Struct({ session_id: Schema.String })
    )(await created.json())
    await first.stop({ reason: "quit", budgetMs: 5_500 })

    const at = new Date().toISOString()
    {
      using sql = new DatabaseSync(databasePath)
      sql
        .prepare(
          `INSERT INTO terminal_notices (session_id, client_id, tool_call_id, terminal_id, command, approval_mode,
            state, outcome, content, due_at_ms, started_at, updated_at)
          VALUES (?, 'completion-1', 'call-1', 1, 'npm test', 'allow', 'pending', 'completed',
            'The command you left running exited with code 0', ?, ?, ?)`
        )
        .run(sessionId, Date.now() + 3_600_000, at, at)
    }
    expect(await readIdle(await open())).toBe(false)
  })
})
