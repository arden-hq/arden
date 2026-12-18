import { PauseRequested } from "@arden-hq/loop"
import { expect, it } from "vitest"

import { Effect, type Schema } from "effect"

import type { ScriptJournal } from "../src/persistence/scripts/journal.js"
import type { ScriptStore } from "../src/persistence/scripts/store.js"
import type { SessionQueries } from "../src/persistence/sessions/queries.js"
import { executeCodeMode as executeCodeModeTool } from "../src/tools/code-mode.js"
import type { ScriptRunner } from "../src/workflows/script-runner.js"
import { validateQuickJsAsyncBody } from "../src/workflows/runtime/code-mode-runtime.js"
import { LOG_MAX_LINES, LOG_TRUNCATED_MARKER } from "../src/workflows/runtime/log-collector.js"
import { executeScript } from "../src/workflows/runtime/script-runtime.js"
import { createSessionScratchStore } from "../src/workflows/runtime/session-scratch.js"
import { partialService, serverRunContext, sessionHeader } from "./kit.js"

const signal = (): AbortSignal => new AbortController().signal

it("strips TypeScript annotations while preserving exact 1-based line numbers and rejecting unsupported TS syntax", async () => {
  const tsCode = [
    "interface Item {",
    "  readonly id: number",
    "  readonly label: string",
    "}",
    "type Summary = { readonly count: number; readonly first: string }",
    "const pickFirst = <T extends Item>(items: ReadonlyArray<T>): T => items[0] as T;",
    "const list: Array<Item> = [{ id: 1, label: 'alpha' }, { id: 2, label: 'beta' }];",
    "const summary: Summary = { count: list.length, first: pickFirst<Item>(list).label };",
    "return summary;"
  ].join("\n")

  expect(await validateQuickJsAsyncBody(tsCode)).toBeUndefined()
  const ok = await executeScript({
    code: tsCode,
    args: {},
    parentToolCallId: "call-ts-ok",
    signal: signal(),
    executionProfileHash: "profile",
    agent: async () => null,
    tool: async () => null
  })
  expect(ok.status).toBe("completed")
  if (ok.status === "completed") {
    expect(ok.value).toEqual({ count: 2, first: "alpha" })
  }

  const tsErrorCode = [
    "interface Box {",
    "  readonly value: number",
    "}",
    "type Label = string",
    "const box: Box = { value: 7 };",
    "const tag: Label = 'boom';",
    "throw new Error(tag + ':' + (box.value as number));"
  ].join("\n")
  const failedAtLine7 = await executeScript({
    code: tsErrorCode,
    args: {},
    parentToolCallId: "call-ts-line",
    signal: signal(),
    executionProfileHash: "profile",
    agent: async () => null,
    tool: async () => null
  })
  expect(failedAtLine7.status).toBe("failed")
  if (failedAtLine7.status === "failed") {
    expect(failedAtLine7.error.message).toBe("boom:7 (script line 7)")
  }

  const enumCode = "enum Color { Red, Blue }\nreturn Color.Red;"
  const enumValidation = await validateQuickJsAsyncBody(enumCode)
  expect(enumValidation).toBeDefined()
  expect(enumValidation).toContain("SyntaxError")

  const enumOutcome = await executeScript({
    code: enumCode,
    args: {},
    parentToolCallId: "call-ts-enum",
    signal: signal(),
    executionProfileHash: "profile",
    agent: async () => null,
    tool: async () => null
  })
  expect(enumOutcome.status).toBe("failed")
  if (enumOutcome.status === "failed") {
    expect(enumOutcome.error.code).toBe("coordinator_failed")
    expect(enumOutcome.error.retryable).toBe(false)
    expect(enumOutcome.error.message).toContain("SyntaxError")
  }
})

it("supports tools.<name>(args) proxy sugar, tools.search, tools.list, safe Proxy inspection, and control-call isolation", async () => {
  const invokedTools: Array<{
    readonly name: string
    readonly args: Readonly<Record<string, Schema.Json>>
  }> = []
  const searchQueries: Array<{ readonly query: string; readonly limit: number | undefined }> = []
  const listGroups: Array<string | undefined> = []
  const scratchStore = createSessionScratchStore()

  const outcome = await executeScript({
    code: `
      const awaitedTools = await tools;
      const tag = tools[Symbol.toStringTag];
      const strTag = Object.prototype.toString.call(tools);
      const hasCall = tools.hasOwnProperty("call");
      const json = JSON.stringify(tools);

      const found = await tools.search("wiki", 5);
      const all = await tools.list();
      const grouped = await tools.list("wiki");

      await scratch.put("k1", { v: 1 });
      const s1 = await scratch.get("k1");
      const sKeys = await scratch.list("k");
      const sDel = await scratch.delete("k1");

      const first = await tools.wiki_read_page({ slug: "home" });
      const second = await tools.ping();

      return {
        same: awaitedTools === tools,
        tag: tag === undefined ? null : tag,
        strTag,
        hasCall,
        json,
        found,
        all,
        grouped,
        s1,
        sKeys,
        sDel,
        first,
        second
      };
    `,
    args: {},
    parentToolCallId: "call-proxy",
    signal: signal(),
    executionProfileHash: "profile",
    maxToolCalls: 2,
    search: async (query, limit) => {
      searchQueries.push({ query, limit })
      return [{ name: "wiki_read_page", query, limit: limit ?? null }]
    },
    list: async (group) => {
      listGroups.push(group)
      return group === undefined
        ? [{ name: "wiki_read_page" }, { name: "ping" }]
        : [{ name: "wiki_read_page", group }]
    },
    scratch: scratchStore.forSession("sess-proxy"),
    agent: async () => null,
    tool: async ({ name, args }) => {
      invokedTools.push({ name, args })
      return { called: name, args }
    }
  })

  expect(outcome.status).toBe("completed")
  if (outcome.status !== "completed") return
  expect(invokedTools).toEqual([
    { name: "wiki_read_page", args: { slug: "home" } },
    { name: "ping", args: {} }
  ])
  expect(searchQueries).toEqual([{ query: "wiki", limit: 5 }])
  expect(listGroups).toEqual([undefined, "wiki"])
  expect(outcome.calls).toEqual(["wiki_read_page", "ping"])
  expect(outcome.value).toEqual({
    same: true,
    tag: null,
    strTag: "[object Object]",
    hasCall: true,
    json: "{}",
    found: [{ name: "wiki_read_page", query: "wiki", limit: 5 }],
    all: [{ name: "wiki_read_page" }, { name: "ping" }],
    grouped: [{ name: "wiki_read_page", group: "wiki" }],
    s1: { v: 1 },
    sKeys: ["k1"],
    sDel: true,
    first: { called: "wiki_read_page", args: { slug: "home" } },
    second: { called: "ping", args: {} }
  })

  const emptyDiscovery = await executeScript({
    code: `return { search: await tools.search("anything"), list: await tools.list() };`,
    args: {},
    parentToolCallId: "call-empty-disc",
    signal: signal(),
    executionProfileHash: "profile",
    agent: async () => null,
    tool: async () => null
  })
  expect(emptyDiscovery.status).toBe("completed")
  if (emptyDiscovery.status === "completed") {
    expect(emptyDiscovery.value).toEqual({ search: [], list: [] })
  }
})

it("routes console.log/info/warn/error/debug into bounded script logs", async () => {
  const formatted = await executeScript({
    code: `
      console.log("hello", 42, { ok: true });
      console.info("info-msg", [1, 2]);
      console.warn("warn-msg", null, undefined);
      console.error("err-msg", false);
      console.debug("dbg-msg");
      return "ok";
    `,
    args: {},
    parentToolCallId: "call-console",
    signal: signal(),
    executionProfileHash: "profile",
    agent: async () => null,
    tool: async () => null
  })
  expect(formatted.status).toBe("completed")
  if (formatted.status !== "completed") return
  expect(formatted.logs).toEqual([
    'hello 42 {"ok":true}',
    "info-msg [1,2]",
    "warn-msg null undefined",
    "err-msg false",
    "dbg-msg"
  ])

  const noisy = await executeScript({
    code: `
      for (let i = 0; i < 250; i += 1) console.log("c-" + i);
      return true;
    `,
    args: {},
    parentToolCallId: "call-console-bound",
    signal: signal(),
    executionProfileHash: "profile",
    agent: async () => null,
    tool: async () => null
  })
  expect(noisy.status).toBe("completed")
  if (noisy.status !== "completed") return
  expect(noisy.logs.length).toBe(LOG_MAX_LINES + 1)
  expect(noisy.logs[0]).toBe("c-0")
  expect(noisy.logs.at(-1)).toBe(LOG_TRUNCATED_MARKER)
})

it("exposes tool-call and host wall-clock budgets inside scripts", async () => {
  const outcome = await executeScript({
    code: `
      const before = {
        maxToolCalls: budget.maxToolCalls,
        spent: budget.toolCallsSpent(),
        remaining: budget.toolCallsRemaining(),
        timeoutMs: budget.timeoutMs
      };
      try { await tools.call("", {}); } catch (_) {}
      const afterRejected = budget.toolCallsRemaining();
      await tools.call("ping", {});
      const after = {
        afterRejected,
        spent: budget.toolCallsSpent(),
        remaining: budget.toolCallsRemaining(),
        time: await budget.time()
      };
      return { before, after };
    `,
    args: {},
    parentToolCallId: "call-budget",
    signal: signal(),
    maxToolCalls: 10,
    timeoutMs: 60_000,
    executionProfileHash: "profile",
    agent: async () => null,
    tool: async () => ({ content: "ok", preview: "ok", data: { ok: true } })
  })
  expect(outcome.status).toBe("completed")
  if (outcome.status !== "completed") return
  expect(outcome.value).toEqual({
    before: {
      maxToolCalls: 10,
      spent: 0,
      remaining: 10,
      timeoutMs: 60_000
    },
    after: {
      afterRejected: 10,
      spent: 1,
      remaining: 9,
      time: {
        elapsedMs: expect.any(Number),
        remainingMs: expect.any(Number),
        timeoutMs: 60_000
      }
    }
  })
})

it("provides deterministic Date pinned to startedAtMs across repeated runs", async () => {
  const fixedStart = Date.UTC(2026, 5, 10, 14, 22, 33, 456)
  const code = `
    const now = Date.now();
    const d0 = new Date();
    const dStr = Date();
    const dIso = new Date("2025-12-31T23:59:59.000Z");
    const dParts = new Date(2026, 0, 1);
    const parsed = Date.parse("2026-01-01T00:00:00.000Z");
    const utc = Date.UTC(2026, 0, 1, 0, 0, 0);
    return {
      now,
      iso: d0.toISOString(),
      asStringMatchesToString: dStr === d0.toString(),
      asStringParsedSec: Date.parse(dStr),
      fromIso: dIso.toISOString(),
      partsYear: dParts.getFullYear(),
      partsMonth: dParts.getMonth(),
      partsDate: dParts.getDate(),
      parsed,
      utc,
      isInstance: d0 instanceof Date,
      fromIsoInstance: dIso instanceof Date,
      partsInstance: dParts instanceof Date,
      sameCtor: d0.constructor === Date
    };
  `
  const runOnce = () =>
    executeScript({
      code,
      args: {},
      parentToolCallId: "call-date",
      signal: signal(),
      executionProfileHash: "profile",
      startedAtMs: fixedStart,
      agent: async () => null,
      tool: async () => null
    })

  const first = await runOnce()
  await new Promise((resolve) => setTimeout(resolve, 15))
  const second = await runOnce()

  expect(first.status).toBe("completed")
  expect(second.status).toBe("completed")
  if (first.status !== "completed" || second.status !== "completed") return
  expect(second.value).toEqual(first.value)
  expect(first.value).toEqual({
    now: fixedStart,
    iso: "2026-06-10T14:22:33.456Z",
    asStringMatchesToString: true,
    asStringParsedSec: Math.floor(fixedStart / 1000) * 1000,
    fromIso: "2025-12-31T23:59:59.000Z",
    partsYear: 2026,
    partsMonth: 0,
    partsDate: 1,
    parsed: Date.UTC(2026, 0, 1),
    utc: Date.UTC(2026, 0, 1),
    isInstance: true,
    fromIsoInstance: true,
    partsInstance: true,
    sameCtor: true
  })

  const services = {
    store: partialService<ScriptStore["Service"]>("ScriptStore", {}),
    runner: partialService<ScriptRunner["Service"]>("ScriptRunner", {}),
    sessions: partialService<SessionQueries["Service"]>("SessionQueries", {
      loadHistoryHeader: () => Effect.succeed(sessionHeader())
    }),
    journal: partialService<ScriptJournal["Service"]>("ScriptJournal", {
      executions: () => Effect.succeed([]),
      definition: () =>
        Effect.succeed({
          code: "return Date.now();",
          args: {},
          maxAgents: 10,
          startedAtMs: fixedStart
        })
    })
  }
  const fromTool = await executeCodeModeTool(
    { code: "return Date.now();" },
    {
      toolCallId: "tc-journal-date",
      signal: signal(),
      messages: [],
      run: serverRunContext()
    },
    services,
    { lifecycle: "caller" }
  )
  expect(fromTool.data).toMatchObject({ value: fixedStart })
})

it("persists inline session scratch across turns, isolates sessions, enforces bounds, and refuses scratch in saved scripts", async () => {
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
    signal: signal(),
    messages: [],
    run: serverRunContext({ sessionId })
  })

  const turn1 = await executeCodeModeTool(
    {
      code: `
        const payload = { items: [1, 2, 3] };
        await scratch.put("batch:1", payload);
        payload.items.push(999);
        return await scratch.list("batch:");
      `
    },
    makeCtx("session-alpha", "tc-scratch-1"),
    services,
    { lifecycle: "caller" }
  )
  expect(turn1.data).toMatchObject({ value: ["batch:1"] })

  const turn2 = await executeCodeModeTool(
    {
      code: `
        const stored = await scratch.get("batch:1");
        stored.items.push(4);
        const reread = await scratch.get("batch:1");
        return { stored, reread };
      `
    },
    makeCtx("session-alpha", "tc-scratch-2"),
    services,
    { lifecycle: "caller" }
  )
  expect(turn2.data).toMatchObject({
    value: {
      stored: { items: [1, 2, 3, 4] },
      reread: { items: [1, 2, 3] }
    }
  })

  const otherSession = await executeCodeModeTool(
    {
      code: `return { val: await scratch.get("batch:1"), keys: await scratch.list() };`
    },
    makeCtx("session-beta", "tc-scratch-3"),
    services,
    { lifecycle: "caller" }
  )
  expect(otherSession.data).toMatchObject({
    value: { val: null, keys: [] }
  })

  const savedRefused = await executeScript({
    code: `await scratch.put("x", 1); return true;`,
    args: {},
    parentToolCallId: "call-saved-no-scratch",
    signal: signal(),
    executionProfileHash: "profile",
    agent: async () => null,
    tool: async () => null
  })
  expect(savedRefused.status).toBe("failed")
  if (savedRefused.status === "failed") {
    expect(savedRefused.error.message).toContain(
      "scratch is only available in inline Code Mode scripts; use state in saved scripts"
    )
  }

  const bounded = createSessionScratchStore({
    maxSessions: 2,
    maxKeysPerSession: 2,
    maxKeyLength: 8,
    maxValueBytes: 16,
    maxSessionBytes: 24
  })
  const sA = bounded.forSession("a")
  const sB = bounded.forSession("b")
  const sC = bounded.forSession("c")

  expect(() => sA.put("", 1)).toThrow("scratch key must be 1-8 characters")
  expect(() => sA.put("123456789", 1)).toThrow("scratch key must be 1-8 characters")
  expect(() => sA.put("big", "x".repeat(20))).toThrow("exceeds 16 bytes")

  expect(sA.put("k1", "1234567890")).toBe(true)
  expect(sA.put("k2", "1234567890")).toBe(true)
  expect(() => sA.put("k3", "1")).toThrow("allows at most 2 keys")
  expect(() => sA.put("k2", "1234567890123")).toThrow("exceeds 24 bytes")

  expect(sB.put("b1", 1)).toBe(true)
  expect(sA.get("k1")).toBe("1234567890")
  expect(sC.put("c1", 1)).toBe(true)
  expect(sB.get("b1")).toBeNull()
  expect(sA.get("k1")).toBe("1234567890")
  expect(sC.get("c1")).toBe(1)
})

it("stages scratch writes atomically across approval pauses and failed runs", async () => {
  const scratchStore = createSessionScratchStore()
  const sessionScratch = scratchStore.forSession("session-pause")
  const seen: Array<{ readonly toolCallId: string; readonly count: unknown }> = []
  let shouldPause = true
  const code = [
    'const count = ((await scratch.get("count")) ?? 0) + 1;',
    'await scratch.put("count", count);',
    'return await tools.call("test_tool", { count });'
  ].join("\n")

  await expect(
    executeScript({
      code,
      args: {},
      parentToolCallId: "call-pause-scratch",
      signal: signal(),
      executionProfileHash: "profile",
      scratch: sessionScratch,
      agent: async () => null,
      tool: async (request) => {
        seen.push({ toolCallId: request.toolCallId, count: request.args["count"] })
        if (shouldPause) {
          shouldPause = false
          throw new PauseRequested("approval")
        }
        return { ok: true, count: request.args["count"] ?? null }
      }
    })
  ).rejects.toBeInstanceOf(PauseRequested)

  expect(sessionScratch.get("count")).toBeNull()

  const resumed = await executeScript({
    code,
    args: {},
    parentToolCallId: "call-pause-scratch",
    signal: signal(),
    executionProfileHash: "profile",
    scratch: sessionScratch,
    agent: async () => null,
    tool: async (request) => {
      seen.push({ toolCallId: request.toolCallId, count: request.args["count"] })
      return { ok: true, count: request.args["count"] ?? null }
    }
  })

  expect(resumed.status).toBe("completed")
  expect(seen).toHaveLength(2)
  expect(seen[0]).toEqual(seen[1])
  expect(seen[0]?.count).toBe(1)
  expect(sessionScratch.get("count")).toBe(1)

  const failedRun = await executeScript({
    code: 'await scratch.put("count", 99); throw new Error("boom");',
    args: {},
    parentToolCallId: "call-fail-scratch",
    signal: signal(),
    executionProfileHash: "profile",
    scratch: sessionScratch,
    agent: async () => null,
    tool: async () => null
  })
  expect(failedRun.status).toBe("failed")
  expect(sessionScratch.get("count")).toBe(1)
})

it("preserves valid JavaScript without TypeScript stripping and pins Date calendar methods to UTC", async () => {
  const jsComparison = "const a = 1, b = 2, c = 0;\nreturn a < b > (c);"
  expect(await validateQuickJsAsyncBody(jsComparison)).toBeUndefined()
  const jsResult = await executeScript({
    code: jsComparison,
    args: {},
    parentToolCallId: "call-valid-js",
    signal: signal(),
    executionProfileHash: "profile",
    agent: async () => null,
    tool: async () => null
  })
  expect(jsResult.status).toBe("completed")
  if (jsResult.status === "completed") {
    expect(jsResult.value).toBe(true)
  }

  const boundaryMs = Date.UTC(2026, 5, 1, 0, 30, 0)
  const utcResult = await executeScript({
    code: `
      const now = new Date();
      const constructed = new Date(2026, 0, 1, 0, 0, 0);
      return {
        offset: now.getTimezoneOffset(),
        date: now.getDate(),
        hours: now.getHours(),
        constructedIso: constructed.toISOString(),
        asString: now.toString(),
        asUtc: now.toUTCString(),
        calledDirectly: Date()
      };
    `,
    args: {},
    parentToolCallId: "call-utc-date",
    signal: signal(),
    startedAtMs: boundaryMs,
    executionProfileHash: "profile",
    agent: async () => null,
    tool: async () => null
  })
  expect(utcResult.status).toBe("completed")
  if (utcResult.status === "completed") {
    expect(utcResult.value).toEqual({
      offset: 0,
      date: 1,
      hours: 0,
      constructedIso: "2026-01-01T00:00:00.000Z",
      asString: "Mon, 01 Jun 2026 00:30:00 GMT",
      asUtc: "Mon, 01 Jun 2026 00:30:00 GMT",
      calledDirectly: "Mon, 01 Jun 2026 00:30:00 GMT"
    })
  }
})
