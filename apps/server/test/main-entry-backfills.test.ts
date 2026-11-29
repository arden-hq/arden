import { type ChildProcess, spawn } from "node:child_process"
import { mkdtemp, rm } from "node:fs/promises"
import { createServer } from "node:net"
import { DatabaseSync } from "node:sqlite"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup().catch(() => undefined)
})

const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const probe = createServer()
    probe.once("error", reject)
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address()
      probe.close(() => resolve(typeof address === "object" && address !== null ? address.port : 0))
    })
  })

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const FILE = `file-${"a".repeat(32)}`
const QUESTION = `question:${"b".repeat(64)}`

describe("the daemon entry point", () => {
  it("rewrites old stored forms after a restart", { timeout: 300_000 }, async () => {
    const folder = await mkdtemp(join(tmpdir(), "arden-main-entry-"))
    const home = await mkdtemp(join(tmpdir(), "arden-main-home-"))
    cleanups.push(() => rm(folder, { recursive: true, force: true }))
    cleanups.push(() => rm(home, { recursive: true, force: true }))
    const port = await freePort()
    const run = (): ChildProcess => {
      const child = spawn("node", ["dist/main.js"], {
        cwd: new URL("..", import.meta.url).pathname,
        env: {
          PATH: process.env["PATH"] ?? "",
          HOME: home,
          ARDEN_DIR: folder,
          ARDEN_PORT: String(port),
          ARDEN_HOST: "127.0.0.1"
        },
        stdio: "ignore"
      })
      cleanups.push(async () => {
        child.kill("SIGKILL")
      })
      return child
    }
    const reachable = async (path: string): Promise<Response> => {
      for (let attempt = 0; attempt < 120; attempt += 1) {
        const response = await fetch(`http://127.0.0.1:${port}${path}`, {
          signal: AbortSignal.timeout(3_000)
        }).catch(() => undefined)
        if (response?.ok === true) return response
        await pause(500)
      }
      throw new Error(`${path} never answered`)
    }
    const settled = async (): Promise<boolean> => {
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const progress: { backfills: ReadonlyArray<{ finished: boolean }> } = await (
          await reachable("/storage/backfills")
        ).json()
        if (progress.backfills.every((entry) => entry.finished)) return true
        await pause(1_000)
      }
      return false
    }
    const first = run()
    expect(await settled()).toBe(true)
    first.kill("SIGKILL")
    await new Promise((resolve) => first.once("exit", resolve))
    const database = new DatabaseSync(join(folder, "arden.db"))
    database.exec("PRAGMA foreign_keys = OFF")
    database.exec("DELETE FROM data_backfills")
    database
      .prepare(
        `INSERT INTO session_messages (session_id, message_id, seq, role, message_json, created_at)
         VALUES ('chat-1', 'm1', 1, 'assistant', ?, '2026-11-28T10:00:00.000Z')`
      )
      .run(JSON.stringify({ role: "assistant", content: `see ${FILE} and ${QUESTION}` }))
    database.close()
    run()
    const finished = await settled()
    expect(finished).toBe(true)
    const read = new DatabaseSync(join(folder, "arden.db"), { readOnly: true })
    const text = String(read.prepare("SELECT message_json AS m FROM session_messages").get()?.m)
    read.close()
    expect(text).not.toContain("file-")
    expect(text).not.toContain("question:")
  })
})
