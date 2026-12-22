import type { Schema } from "effect"
import { afterEach, expect, it } from "vitest"
import { createCodeModeReplPool } from "../src/workflows/runtime/code-mode-repl.js"
import { prepareQuickJsAsyncBody } from "../src/workflows/runtime/code-mode-runtime.js"
import { SCRIPT_OUTCOME_STATUS } from "../src/workflows/runtime/script-outcome.js"
import { executeScript } from "../src/workflows/runtime/script-runtime.js"
import { longestBlockMs, MAX_BLOCK_MS } from "./fixtures/longest-block.js"

const signal = new AbortController().signal
const pool = createCodeModeReplPool()
afterEach(() => pool.release("s"))

const rows = Array.from({ length: 100_000 }, (_, id) => ({ id, name: `row ${id}`, ok: true }))
const cell = async (code: string, tool: Schema.Json = null) =>
  executeScript({
    code,
    args: {},
    parentToolCallId: "call",
    signal,
    executionProfileHash: "test",
    repl: await pool.acquire({ sessionId: "s", signal }),
    agent: async () => null,
    tool: async () => tool
  })

it("notices work that does block the main thread", async () => {
  const spin = (): void => {
    const end = performance.now() + MAX_BLOCK_MS * 2
    while (performance.now() < end);
  }
  expect(await longestBlockMs(spin)).toBeGreaterThan(MAX_BLOCK_MS)
})

it("stays responsive while a script loops, keeps many rows and is prepared", async () => {
  await cell(`return 1`)
  const outcomes: Array<string> = []
  const run = (code: string, tool?: Schema.Json) =>
    longestBlockMs(async () => outcomes.push((await cell(code, tool)).status))
  const blocks = {
    loop: await run(`while (true) {}`),
    keepsRows: await run(
      `const rows = Array.from({ length: 100_000 }, (_, id) => ({ id, name: "row " + id }))`
    ),
    nextScript: await run(`return rows.length`),
    readsRows: await run(`const read = await tools.call("read", {}); return read.length`, rows),
    longCode: await longestBlockMs(() =>
      prepareQuickJsAsyncBody(`const total: number = ${"1 + ".repeat(100_000)}1; return total`)
    )
  }
  expect(outcomes).toEqual([
    SCRIPT_OUTCOME_STATUS.failed,
    SCRIPT_OUTCOME_STATUS.completed,
    SCRIPT_OUTCOME_STATUS.completed,
    SCRIPT_OUTCOME_STATUS.completed
  ])
  expect(Object.entries(blocks).filter(([, ms]) => ms > MAX_BLOCK_MS)).toEqual([])
})
