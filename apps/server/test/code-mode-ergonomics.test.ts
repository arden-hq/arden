import { PauseRequested } from "@arden-hq/loop"
import { Effect, type Schema } from "effect"
import { expect, it } from "vitest"

import type { ScriptStore } from "../src/persistence/scripts/store.js"
import type { SessionQueries } from "../src/persistence/sessions/queries.js"
import { executeCodeMode as executeCodeModeTool } from "../src/tools/code-mode.js"
import type { ScriptRunner } from "../src/workflows/script-runner.js"
import { LOG_MAX_LINES, LOG_TRUNCATED_MARKER } from "../src/workflows/runtime/log-collector.js"
import { executeScript, type ScriptOptions } from "../src/workflows/runtime/script-runtime.js"
import { createSessionScratchStore } from "../src/workflows/runtime/session-scratch.js"
import { partialService, serverRunContext, sessionHeader } from "./kit.js"

const sig = (): AbortSignal => new AbortController().signal

const runScript = (code: string, overrides: Partial<ScriptOptions> = {}) =>
  executeScript({
    code,
    args: {},
    parentToolCallId: "tc-ergo",
    signal: sig(),
    executionProfileHash: "profile",
    agent: async () => null,
    tool: async () => null,
    ...overrides
  })

it("runs TypeScript with accurate line numbers, rejects unsupported TS syntax, and preserves valid JS", async () => {
  const ok = await runScript(
    [
      "interface Item { readonly label: string }",
      "const pick = <T extends Item>(xs: ReadonlyArray<T>): T => xs[0] as T;",
      "const list: Array<Item> = [{ label: 'alpha' }];",
      "return pick<Item>(list).label;"
    ].join("\n")
  )
  expect(ok).toMatchObject({ status: "completed", value: "alpha" })

  const lineErr = await runScript(
    [
      "interface Box { readonly v: number }",
      "const box: Box = { v: 7 };",
      "throw new Error('boom:' + (box.v as number));"
    ].join("\n")
  )
  expect(lineErr.status).toBe("failed")
  if (lineErr.status === "failed") expect(lineErr.error.message).toContain("(script line 3)")

  const badEnum = await runScript("enum Color { Red }\nreturn Color.Red;")
  expect(badEnum).toMatchObject({
    status: "failed",
    error: { code: "coordinator_failed", retryable: false }
  })

  const validJs = await runScript("const a = 1, b = 2, c = 0;\nreturn a < b > (c);")
  expect(validJs).toMatchObject({ status: "completed", value: true })
})

it("supports tools.<name> sugar, tools.search/list, console logs, budgets, and deterministic UTC Date", async () => {
  const invoked: Array<{
    readonly name: string
    readonly args: Readonly<Record<string, Schema.Json>>
  }> = []
  const startedAtMs = Date.UTC(2026, 5, 1, 0, 30, 0)
  const outcome = await runScript(
    `
      const awaitedTools = await tools;
      const found = await tools.search("wiki", 5);
      const grouped = await tools.list("wiki");
      const first = await tools.wiki_read_page({ slug: "home" });
      const second = await tools.ping();
      console.log("hi", { n: 1 });
      console.warn("warn");
      const time = await budget.time();
      const now = new Date();
      return {
        sameTools: awaitedTools === tools,
        found,
        grouped,
        first,
        second,
        spent: budget.toolCallsSpent(),
        remaining: budget.toolCallsRemaining(),
        hasTime: time.remainingMs >= 0 && time.timeoutMs === 30000,
        utcOffset: now.getTimezoneOffset(),
        iso: now.toISOString(),
        dateFn: Date()
      };
    `,
    {
      startedAtMs,
      timeoutMs: 30_000,
      maxToolCalls: 2,
      search: async (query, limit) => [{ name: "wiki_read_page", query, limit: limit ?? null }],
      list: async (group) => [{ namespace: group ?? "all" }],
      tool: async ({ name, args }) => {
        invoked.push({ name, args })
        return { ok: name }
      }
    }
  )
  expect(outcome.status).toBe("completed")
  if (outcome.status !== "completed") return
  expect(invoked).toEqual([
    { name: "wiki_read_page", args: { slug: "home" } },
    { name: "ping", args: {} }
  ])
  expect(outcome.logs).toEqual(['hi {"n":1}', "warn"])
  expect(outcome.value).toEqual({
    sameTools: true,
    found: [{ name: "wiki_read_page", query: "wiki", limit: 5 }],
    grouped: [{ namespace: "wiki" }],
    first: { ok: "wiki_read_page" },
    second: { ok: "ping" },
    spent: 2,
    remaining: 0,
    hasTime: true,
    utcOffset: 0,
    iso: "2026-06-01T00:30:00.000Z",
    dateFn: "Mon, 01 Jun 2026 00:30:00 GMT"
  })

  const flooded = await runScript(
    `for (let i = 0; i < 250; i += 1) console.log("line-" + i); return 1;`
  )
  expect(flooded.status).toBe("completed")
  if (flooded.status === "completed") {
    expect(flooded.logs).toHaveLength(LOG_MAX_LINES + 1)
    expect(flooded.logs.at(-1)).toBe(LOG_TRUNCATED_MARKER)
  }
})

it("persists session scratch across inline turns, isolates sessions, refuses saved scripts, and commits atomically", async () => {
  const scratchStore = createSessionScratchStore()
  const services = {
    store: partialService<ScriptStore["Service"]>("ScriptStore", {}),
    runner: partialService<ScriptRunner["Service"]>("ScriptRunner", {}),
    sessions: partialService<SessionQueries["Service"]>("SessionQueries", {
      loadHistoryHeader: () => Effect.succeed(sessionHeader())
    }),
    scratch: scratchStore
  }
  const makeCtx = (sessionId: string, toolCallId: string) => ({
    toolCallId,
    signal: sig(),
    messages: [],
    run: serverRunContext({ sessionId })
  })

  const first = await executeCodeModeTool(
    { code: `await scratch.put("batch:1", { ids: [1, 2] }); return await scratch.list("batch:");` },
    makeCtx("alpha", "tc-1"),
    services,
    { lifecycle: "caller" }
  )
  expect(first.data["value"]).toEqual(["batch:1"])

  const second = await executeCodeModeTool(
    {
      code: `const v = await scratch.get("batch:1"); const del = await scratch.delete("batch:1"); return { v, del, after: await scratch.get("batch:1") };`
    },
    makeCtx("alpha", "tc-2"),
    services,
    { lifecycle: "caller" }
  )
  expect(second.data["value"]).toEqual({ v: { ids: [1, 2] }, del: true, after: null })

  const other = await executeCodeModeTool(
    { code: `return await scratch.list();` },
    makeCtx("beta", "tc-3"),
    services,
    { lifecycle: "caller" }
  )
  expect(other.data["value"]).toEqual([])

  const noScratch = await runScript(`await scratch.put("x", 1); return true;`)
  expect(noScratch.status).toBe("failed")

  const sessionScratch = scratchStore.forSession("pause-session")
  let pausedOnce = false
  const atomicCode = `const n = ((await scratch.get("count")) ?? 0) + 1; await scratch.put("count", n); return await tools.call("op", { n });`
  await expect(
    runScript(atomicCode, {
      scratch: sessionScratch,
      tool: async () => {
        if (!pausedOnce) {
          pausedOnce = true
          throw new PauseRequested("approval")
        }
        return { ok: true }
      }
    })
  ).rejects.toBeInstanceOf(PauseRequested)
  expect(sessionScratch.get("count")).toBeNull()

  const resumed = await runScript(atomicCode, {
    scratch: sessionScratch,
    tool: async ({ args }) => ({ n: args["n"] ?? null })
  })
  expect(resumed).toMatchObject({ status: "completed", value: { n: 1 } })
  expect(sessionScratch.get("count")).toBe(1)

  const failed = await runScript(`await scratch.put("count", 99); throw new Error("boom");`, {
    scratch: sessionScratch
  })
  expect(failed.status).toBe("failed")
  expect(sessionScratch.get("count")).toBe(1)
})
