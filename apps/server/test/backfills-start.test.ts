import { storageDecoders, storageRoutes } from "@arden-hq/protocol/storage"
import { mkdtemp, rm } from "node:fs/promises"
import { DatabaseSync } from "node:sqlite"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { startServer, type ServerHandle } from "../src/index.js"
import type { ModelHost } from "../src/models/host.js"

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

const FILE = `file-${"a".repeat(32)}`
const QUESTION = `question:${"b".repeat(64)}`

describe("data backfills at server start", () => {
  it(
    "rewrite old stored forms after a restart without anyone asking",
    { timeout: 120_000 },
    async () => {
      const folder = await mkdtemp(join(tmpdir(), "arden-backfills-start-"))
      cleanups.push(() => rm(folder, { recursive: true, force: true }))
      const databasePath = join(folder, "arden.db")
      const open = (): Promise<ServerHandle> =>
        startServer({
          port: 0,
          databasePath,
          sharedSkillRoots: [],
          memory: false,
          idleCompactionAfterMs: 0,
          modelHost
        })
      const first = await open()
      await first.stop({ reason: "quit", budgetMs: 5_500 })
      const database = new DatabaseSync(databasePath)
      database.exec("PRAGMA foreign_keys = OFF")
      database.exec("DELETE FROM data_backfills")
      database
        .prepare(
          `INSERT INTO session_messages (session_id, message_id, seq, role, message_json, created_at)
         VALUES ('chat-1', 'm1', 1, 'assistant', ?, '2026-11-28T10:00:00.000Z')`
        )
        .run(JSON.stringify({ role: "assistant", content: `see ${FILE} and ${QUESTION}` }))
      database.close()
      const second = await open()
      cleanups.push(() => second.stop({ reason: "quit", budgetMs: 5_500 }))
      await expect
        .poll(
          async () => {
            const progress = storageDecoders.backfills(
              await (await second.fetch(storageRoutes.backfills)).json()
            )
            return progress.backfills.every((entry) => entry.finished)
          },
          { timeout: 60_000, interval: 500 }
        )
        .toBe(true)
      const read = new DatabaseSync(databasePath, { readOnly: true })
      const text = String(read.prepare("SELECT message_json AS m FROM session_messages").get()?.m)
      read.close()
      expect(text).not.toContain("file-")
      expect(text).not.toContain("question:")
    }
  )
})
