import { Worker } from "node:worker_threads"
import { afterEach, expect, it, vi } from "vitest"
import { createCodeModeReplPool } from "../src/workflows/runtime/code-mode-repl.js"
import { executeScript } from "../src/workflows/runtime/script-runtime.js"

const posted = vi.spyOn(Worker.prototype, "postMessage")
const signal = new AbortController().signal
const pool = createCodeModeReplPool()
afterEach(() => pool.release("s"))

const cell = async (code: string, whenCalled: () => Promise<void> = async () => undefined) => {
  const repl = await pool.acquire({ sessionId: "s", signal })
  return executeScript({
    code,
    args: {},
    parentToolCallId: "call",
    signal,
    executionProfileHash: "test",
    repl,
    agent: async () => null,
    tool: async () => {
      await whenCalled()
      return null
    }
  })
}
const stopSandbox = async (): Promise<void> => {
  const opened = posted.mock.calls.findLastIndex(([request]) => request.kind === "open")
  await posted.mock.contexts[opened]?.terminate()
}

it("keeps variables when the sandbox stops between scripts", async () => {
  await cell(`const kept = { n: 7 }`)
  await stopSandbox()
  expect(await cell(`return kept.n`)).toMatchObject({ status: "completed", value: 7 })
})

it("fails the script when its sandbox stops, and keeps the variables from before it", async () => {
  await cell(`const before = 1`)
  const stopped = await cell(`const during = 2; await tools.call("read", {})`, stopSandbox)
  expect(stopped).toMatchObject({ status: "failed" })
  expect(await cell(`return [before, typeof during]`)).toMatchObject({
    status: "completed",
    value: [1, "undefined"]
  })
})
