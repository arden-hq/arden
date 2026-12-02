import { RUN_LIST_FILTER, RUN_PAGE, runDecoders, runRoutes } from "@arden-hq/protocol/runs"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"

import { startServer } from "../src/index.js"
import type { ModelHost } from "../src/models/host.js"
import {
  acknowledgeTerminalNotice,
  enqueueTerminalNotice,
  terminalsFile
} from "../src/terminals/restart-notices.js"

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
  it("reports idle=false while a background terminal exit notice is pending delivery", async () => {
    const folder = await mkdtemp(join(tmpdir(), "arden-run-idle-"))
    cleanups.push(() => rm(folder, { recursive: true, force: true }))
    const server = await startServer({
      port: 0,
      databasePath: join(folder, "arden.db"),
      sharedSkillRoots: [],
      memory: false,
      idleCompactionAfterMs: 0,
      modelHost
    })
    cleanups.push(() => server.stop({ reason: "quit", budgetMs: 5_500 }))

    const readIdle = async (): Promise<boolean> => {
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

    expect(await readIdle()).toBe(true)

    const file = terminalsFile(folder)
    enqueueTerminalNotice(file, {
      sessionId: "session-1",
      toolCallId: "call-1",
      id: 1,
      command: "npm test",
      approvalMode: "allow",
      clientId: "terminal-exit:call-1",
      content: "The command you left running exited with code 0",
      outcome: "completed"
    })
    expect(await readIdle()).toBe(false)

    acknowledgeTerminalNotice(file, "session-1", "terminal-exit:call-1")
    expect(await readIdle()).toBe(true)
  })
})
