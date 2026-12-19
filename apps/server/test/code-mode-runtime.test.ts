import { expect, it } from "vitest"

import { PauseRequested, ToolExecutionError } from "@arden-hq/loop"
import { Effect, type Schema } from "effect"

import type { ScriptStore } from "../src/persistence/scripts/store.js"
import type { SessionQueries } from "../src/persistence/sessions/queries.js"
import { executeCodeMode as executeCodeModeTool } from "../src/tools/code-mode.js"
import type { ScriptRunner } from "../src/workflows/script-runner.js"
import {
  executeCodeMode,
  validateQuickJsAsyncBody
} from "../src/workflows/runtime/code-mode-runtime.js"
import {
  LOG_MAX_LINES,
  LOG_TRUNCATED_MARKER,
  createLogCollector
} from "../src/workflows/runtime/log-collector.js"
import { executeScript } from "../src/workflows/runtime/script-runtime.js"
import { partialService, serverRunContext, sessionHeader } from "./kit.js"

const signal = (): AbortSignal => new AbortController().signal

it("composes dependent tool calls and returns one compact JSON value", async () => {
  const outcome = await executeCodeMode({
    code: `
      const first = await tools.call("lookup", { id: 2 });
      const second = await tools.call("lookup", { id: first.value });
      return { answer: second.value };
    `,
    signal: signal(),
    call: async ({ args }) => ({ value: Number(args["id"]) * 2 })
  })

  expect(outcome).toEqual({
    status: "completed",
    value: { answer: 8 },
    calls: ["lookup", "lookup"]
  })
})

it("bounds concurrent calls while supporting Promise.all", async () => {
  let active = 0
  let maximum = 0
  const outcome = await executeCodeMode({
    code: `
      const values = await Promise.all(
        Array.from({ length: 8 }, (_, id) => tools.call("lookup", { id }))
      );
      return values.map(({ id }) => id);
    `,
    signal: signal(),
    maxConcurrency: 3,
    call: async ({ args }) => {
      active += 1
      maximum = Math.max(maximum, active)
      await new Promise((resolve) => setTimeout(resolve, 5))
      active -= 1
      return { id: args["id"] ?? null }
    }
  })

  expect(outcome.status).toBe("completed")
  expect(maximum).toBe(3)
})

it("rejects unavailable host powers and non-JSON results", async () => {
  const fixedNow = Date.UTC(2026, 4, 15, 12, 30, 0)
  const isolated = await executeCodeMode({
    code: `return {
      process: typeof process,
      require: typeof require,
      fetch: typeof fetch,
      date: typeof Date,
      now: Date.now(),
      mathRandom: typeof Math.random,
      console: typeof console
    }`,
    nowMs: fixedNow,
    signal: signal(),
    call: async () => null
  })
  const invalid = await executeCodeMode({
    code: "return () => 1",
    signal: signal(),
    call: async () => null
  })

  expect(isolated).toMatchObject({
    status: "completed",
    value: {
      process: "undefined",
      require: "undefined",
      fetch: "undefined",
      date: "function",
      now: fixedNow,
      mathRandom: "undefined",
      console: "undefined"
    }
  })
  expect(invalid).toMatchObject({
    status: "failed",
    error: "Code Mode result must be JSON-serializable"
  })
})

it("enforces call and wall-clock budgets", async () => {
  const calls = await executeCodeMode({
    code: `
      for (let index = 0; index < 13; index += 1) {
        await tools.call("lookup", { index });
      }
      return "unreachable";
    `,
    signal: signal(),
    call: async () => null
  })
  const timeout = await executeCodeMode({
    code: "while (true) {}",
    signal: signal(),
    timeoutMs: 20,
    call: async () => null
  })

  expect(calls).toMatchObject({
    status: "failed",
    error: "Code Mode allows at most 12 tool calls"
  })
  expect(timeout).toEqual({
    status: "failed",
    error: "Code Mode timed out after 20ms",
    reason: "timed_out",
    calls: []
  })
})

it("keeps a failed tool's plain line on the script failure it caused", async () => {
  const outcome = await executeScript({
    code: `await tools.call("browser_act", { action: "fill" }); return "done";`,
    args: {},
    parentToolCallId: "call-1",
    signal: signal(),
    executionProfileHash: "profile",
    agent: async () => null,
    tool: async () => {
      throw new ToolExecutionError(
        "The browser action was dispatched but its outcome is unknown.",
        {
          preview: "A step in the browser didn't confirm it finished",
          retryable: false
        }
      )
    }
  })

  expect(outcome.status).toBe("failed")
  if (outcome.status !== "failed") return
  expect(outcome.error.message).toContain(
    "The browser action was dispatched but its outcome is unknown."
  )
  expect(outcome.error.preview).toBe("A step in the browser didn't confirm it finished")
})

it("keeps host errors readable when a script returns settled results", async () => {
  const outcome = await executeScript({
    code: `return Promise.allSettled([tools.lookup(), agent("inspect")])`,
    args: {},
    parentToolCallId: "parent",
    signal: signal(),
    executionProfileHash: "profile",
    agent: async () => {
      throw new ToolExecutionError("No capacity", { retryable: false })
    },
    tool: async () => {
      throw new Error("No match")
    }
  })
  expect(outcome).toMatchObject({
    status: "completed",
    value: [
      { status: "rejected", reason: { message: expect.stringContaining("No match") } },
      {
        status: "rejected",
        reason: { message: expect.stringContaining("No capacity"), retryable: false }
      }
    ]
  })
})

it("gives a failure the script raised itself no tool line", async () => {
  const outcome = await executeScript({
    code: `throw new Error("stop");`,
    args: {},
    parentToolCallId: "call-1",
    signal: signal(),
    executionProfileHash: "profile",
    agent: async () => null,
    tool: async () => null
  })

  expect(outcome.status).toBe("failed")
  if (outcome.status !== "failed") return
  expect(outcome.error.preview).toBeUndefined()
})

it("binds an agent's workspace and required tools to its replay identity", async () => {
  const hashes = new Set<string>()
  const run = (options: Record<string, unknown>) =>
    executeScript({
      code: `return await agent("inspect", ${JSON.stringify(options)})`,
      args: {},
      parentToolCallId: "parent",
      signal: signal(),
      executionProfileHash: "profile",
      agent: async (request) => {
        hashes.add(request.specificationHash)
        return { folder: request.workingDirectory ?? null, tools: request.requiredTools ?? [] }
      },
      tool: async () => null
    })
  const options = { mode: "code", working_directory: "/project", required_tools: ["file_read"] }
  expect(await run(options)).toMatchObject({
    status: "completed",
    value: { folder: "/project", tools: ["file_read"] }
  })
  await run({ ...options, working_directory: "/another" })
  await run({ ...options, required_tools: ["file_list"] })
  expect(hashes.size).toBe(3)
  for (const invalid of [
    { mode: "typo" },
    { mode: "code" },
    { required_tools: 1 },
    { working_directory: "/project" }
  ])
    expect((await run(invalid)).status).toBe("failed")
  expect(hashes.size).toBe(3)
})

it("keeps unkeyed agent calls distinct when equivalent tool requirements are reordered", async () => {
  const run = async (tools: string[]) => {
    const keys: string[] = []
    const outcome = await executeScript({
      code: `
        const inspect = (required_tools, key) => agent("inspect", { required_tools, key });
        await inspect(["find", "read"]);
        await inspect(["find", "read"], "review");
        await inspect(args.tools);
        await inspect(args.tools, "review");
      `,
      args: { tools },
      parentToolCallId: "parent",
      signal: signal(),
      executionProfileHash: "profile",
      agent: async ({ logicalKey }) => {
        keys.push(logicalKey)
        return null
      },
      tool: async () => null
    })
    expect(outcome.status).toBe("completed")
    return keys
  }
  const keys = await run(["read", "find"])
  expect(keys).toEqual([expect.any(String), "review", expect.any(String), "review"])
  expect(keys[0]).not.toBe(keys[2])
  expect(await run(["find", "read", "read"])).toEqual(keys)
})

it("keeps branch names through a replay without changing any call id", async () => {
  const body = (fanOut: string) => `
    const results = await parallel(${fanOut});
    await tools.call("record", { results });
    return results;
  `
  const journal = new Map<string, Schema.Json>()
  const keys: string[][] = []
  const run = async (code: string) => {
    const seen: string[] = []
    const ids: string[] = []
    const outcome = await executeScript({
      code,
      args: {},
      parentToolCallId: "call-1",
      signal: signal(),
      executionProfileHash: "profile",
      agent: async (request) => {
        seen.push(request.logicalKey)
        const stored = journal.get(request.logicalKey) ?? `${request.prompt} findings`
        journal.set(request.logicalKey, stored)
        return stored
      },
      tool: async ({ toolCallId }) => {
        ids.push(toolCallId)
        return null
      }
    })
    keys.push(seen)
    return { outcome, ids }
  }

  const unnamed = await run(body(`[() => agent("a"), () => agent("b")]`))
  const first = await run(body(`{ Alpha: () => agent("a"), Beta: () => agent("b") }`))
  const replay = await run(body(`{ Alpha: () => agent("a"), Beta: () => agent("b") }`))

  expect(new Set(keys.map((list) => JSON.stringify([...list].sort()))).size).toBe(1)
  expect(journal.size).toBe(2)
  expect(replay.outcome).toEqual(first.outcome)
  expect(replay.ids).toEqual(first.ids)
  expect(first.outcome.status === "completed" && first.outcome.value).toEqual({
    Alpha: { kind: "workflow_branch", name: "Alpha", status: "succeeded", value: "a findings" },
    Beta: { kind: "workflow_branch", name: "Beta", status: "succeeded", value: "b findings" }
  })
  expect(unnamed.outcome.status).toBe("completed")
})

it("retains phase occurrences and exact child attempts despite duplicate agent labels", async () => {
  const progress: import("../src/workflows/runtime/script-outcome.js").ScriptProgress[] = []
  const outcome = await executeScript({
    code: `phase("Review"); await agent("first", { label: "Reviewer" });
      phase("Review"); await agent("second", { label: "Reviewer" });
      await agent("third", { phase: "Report", label: "Reviewer" }); return "done";`,
    args: {},
    parentToolCallId: "call-1",
    signal: signal(),
    executionProfileHash: "profile",
    tool: async () => null,
    agent: async (request, observer) => {
      await observer.recordChildAttempt({
        status: "succeeded",
        attempt: 1,
        restartAttempt: 0,
        parentRunId: "origin",
        parentToolCallId: `spawn-${request.index}`,
        child: { sessionRef: `child-${request.index}`, runId: `run-${request.index}` }
      })
      return request.prompt
    },
    onProgress: (value) => progress.push(value)
  })
  expect(outcome.status).toBe("completed")
  expect(outcome.phases).toEqual(["Review", "Review", "Report"])
  const last = progress.at(-1)
  expect(last?.agents.map((agent) => agent.phase_id)).toEqual([
    "phase:0",
    "phase:1",
    "override:Report"
  ])
  expect(new Set(last?.agents.map((agent) => agent.key)).size).toBe(3)
  expect(last?.agents.map((agent) => agent.child_attempts)).toEqual(
    [0, 1, 2].map((index) => [
      {
        status: "succeeded",
        attempt: 1,
        restartAttempt: 0,
        parentRunId: "origin",
        parentToolCallId: `spawn-${index}`,
        child: { sessionRef: `child-${index}`, runId: `run-${index}` }
      }
    ])
  )
})

it("puts what a nested call read and changed on its trace entry", async () => {
  const sourceRefs = [
    { provider: "file", kind: "file", ref: "/repo/README.md", title: "README.md" }
  ]
  const changeEvidence = { operation_id: "tool-call:run:call-1:code", entries: [] }
  const reports: Array<ReadonlyArray<object>> = []
  const outcome = await executeScript({
    code: `await tools.call("file_read", { path: "README.md" }); await tools.call("other", {}); return "done";`,
    onProgress: (progress) => reports.push(progress.tools),
    args: {},
    parentToolCallId: "call-1",
    signal: signal(),
    executionProfileHash: "profile",
    agent: async () => null,
    tool: async ({ name, onSettled }) => {
      if (name === "file_read")
        onSettled({ source_refs: sourceRefs, change_evidence: changeEvidence })
      return { content: "text", preview: "Read", data: { text: "body" } }
    }
  })

  expect(outcome.status).toBe("completed")
  if (outcome.status !== "completed") return
  expect(reports.filter((tools) => tools.some((tool) => "source_refs" in tool))).toHaveLength(1)
  expect(outcome.tools).toMatchObject([
    {
      name: "file_read",
      status: "completed",
      source_refs: sourceRefs,
      change_evidence: changeEvidence
    },
    { name: "other", status: "completed" }
  ])
})

it("uses actual effects for recovery, including repeated tools and missing receipts", async () => {
  const outcome = await executeScript({
    code: `for (const record of ["a", "b", "c", "d", "e"]) await tools.update({record});
      throw new Error("stop")`,
    args: {},
    parentToolCallId: "call-1",
    signal: signal(),
    executionProfileHash: "profile",
    agent: async () => null,
    changesState: () => true,
    tool: async ({ onSettled, args }) => {
      const effects = new Map([
        ["a", "applied"],
        ["b", "no_op"],
        ["c", "unconfirmed"],
        ["d", "failed"]
      ])
      const effect = effects.get(String(args["record"]))
      if (effect !== undefined) onSettled({ change_evidence: { call_outcome: effect } })
      return null
    }
  })
  expect(outcome.status).toBe("failed")
  if (outcome.status !== "failed") return
  expect(outcome.error.message).toContain("Confirmed changes from update (#1)")
  expect(outcome.error.message).toContain("Check update (#3), update (#5) before retrying")
  expect(outcome.error.message).not.toMatch(/#2|#4/u)
  expect(outcome.error.retryable).toBe(false)
})

it("reports missing confirmation and caught failures even when the script returns success", async () => {
  const run = serverRunContext()
  const result = await executeCodeModeTool(
    {
      code: `await tools.save({}); await tools.send({}); try { await tools.edit({}) } catch {} return { success: true }`
    },
    {
      toolCallId: "tc-settled",
      signal: signal(),
      messages: [],
      run: {
        ...run,
        codeMode: {
          ...run.codeMode,
          changesState: () => true,
          call: async ({ name, onSettled }) => {
            if (name === "edit") {
              onSettled({ change_evidence: { call_outcome: "failed" } })
              throw new ToolExecutionError("Unavailable")
            }
            onSettled({
              change_evidence: { call_outcome: name === "save" ? "applied" : "unconfirmed" }
            })
            return { content: "received", preview: "sent", data: null }
          }
        }
      }
    },
    {
      store: partialService<ScriptStore["Service"]>("ScriptStore", {}),
      runner: partialService<ScriptRunner["Service"]>("ScriptRunner", {}),
      sessions: partialService<SessionQueries["Service"]>("SessionQueries", {
        loadHistoryHeader: () => Effect.succeed(sessionHeader())
      })
    },
    { lifecycle: "caller" }
  )
  expect(result.data).toMatchObject({ value: { success: true } })
  expect(result.result).toContain("Failed calls include edit (#3)")
  expect(result.result).toContain("No independent confirmation for send (#2)")
  expect(result.result).toContain("Do not repeat a write")
  expect(result.result).not.toContain("save (#1)")
})

it("disposes cleanly when a host tool call settles after abort", async () => {
  const controller = new AbortController()
  let finishCall: ((value: unknown) => void) | undefined
  let markStarted: (() => void) | undefined
  const started = new Promise<void>((resolve) => {
    markStarted = resolve
  })
  const outcomePromise = executeCodeMode({
    code: `return await tools.call("slow", {});`,
    signal: controller.signal,
    call: () => {
      markStarted?.()
      return new Promise((resolve) => {
        finishCall = resolve
      })
    }
  })
  await started
  controller.abort()
  const outcome = await outcomePromise
  expect(outcome).toMatchObject({ status: "failed", reason: "cancelled" })
  finishCall?.({ ok: true })
  await new Promise((resolve) => setTimeout(resolve, 10))
})

it("kills tight synchronous loops within maxSyncSliceMs without waiting for timeoutMs", async () => {
  const startedAt = performance.now()
  const immediate = await executeCodeMode({
    code: "while (true) {}",
    signal: signal(),
    timeoutMs: 30_000,
    maxSyncSliceMs: 80,
    call: async () => null
  })
  const immediateElapsed = performance.now() - startedAt

  expect(immediate).toEqual({
    status: "failed",
    error: "Code Mode exceeded CPU limit (tight synchronous loop)",
    reason: "cpu_limit",
    calls: []
  })
  expect(immediateElapsed).toBeLessThan(500)

  const afterAwaitStart = performance.now()
  const afterAwait = await executeScript({
    code: `
      log("before spin");
      await tools.call("ping", {});
      while (true) {}
    `,
    args: {},
    parentToolCallId: "call-cpu",
    signal: signal(),
    executionProfileHash: "profile",
    timeoutMs: 30_000,
    maxSyncSliceMs: 80,
    agent: async () => null,
    tool: async () => ({ ok: true })
  })
  const afterAwaitElapsed = performance.now() - afterAwaitStart

  expect(afterAwaitElapsed).toBeLessThan(500)
  expect(afterAwait.status).toBe("failed")
  if (afterAwait.status !== "failed") return
  expect(afterAwait.error).toEqual({
    code: "timed_out",
    message: "Code Mode exceeded CPU limit (tight synchronous loop)",
    retryable: false
  })
  expect(afterAwait.logs).toEqual(["before spin"])
})

it("enforces cumulative maxTotalCpuMs across awaited tool calls", async () => {
  const outcome = await executeCodeMode({
    code: `
      for (let round = 0; round < 30; round += 1) {
        await tools.call("tick", { round });
        let acc = 0;
        for (let i = 0; i < 400_000; i += 1) acc = (acc + i) | 0;
      }
      return "done";
    `,
    signal: signal(),
    timeoutMs: 30_000,
    maxCalls: 40,
    maxSyncSliceMs: 500,
    maxTotalCpuMs: 60,
    call: async () => null
  })

  expect(outcome).toMatchObject({
    status: "failed",
    error: "Code Mode exceeded CPU limit (tight synchronous loop)",
    reason: "cpu_limit"
  })
})

it("rejects IIFE breakout attempts and syntax errors consistently via validateQuickJsAsyncBody", async () => {
  const breakout = `})(); return "pwned"; (async () => {`
  const validationError = await validateQuickJsAsyncBody(breakout)
  expect(validationError).toBeDefined()
  expect(validationError).toContain("SyntaxError")

  expect(await validateQuickJsAsyncBody("const x = ;")).toContain("SyntaxError")
  expect(await validateQuickJsAsyncBody("const x = await tools.call('a', {}); return x;")).toBe(
    undefined
  )
  expect(await validateQuickJsAsyncBody("while (true) {}")).toBe(undefined)

  const directOutcome = await executeCodeMode({
    code: breakout,
    signal: signal(),
    call: async () => null
  })
  expect(directOutcome.status).toBe("failed")
  if (directOutcome.status === "failed") {
    expect(directOutcome.error).toContain("SyntaxError")
  }

  const scriptOutcome = await executeScript({
    code: breakout,
    args: {},
    parentToolCallId: "call-breakout",
    signal: signal(),
    executionProfileHash: "profile",
    agent: async () => null,
    tool: async () => null
  })
  expect(scriptOutcome.status).toBe("failed")
  if (scriptOutcome.status === "failed") {
    expect(scriptOutcome.error.message).toContain("SyntaxError")
  }

  const services = {
    store: partialService<ScriptStore["Service"]>("ScriptStore", {}),
    runner: partialService<ScriptRunner["Service"]>("ScriptRunner", {}),
    sessions: partialService<SessionQueries["Service"]>("SessionQueries", {
      loadHistoryHeader: () => Effect.succeed(sessionHeader())
    })
  }
  const ctx = {
    toolCallId: "tc-inline-breakout",
    signal: signal(),
    messages: [],
    run: serverRunContext()
  }
  await expect(
    executeCodeModeTool({ code: breakout }, ctx, services, { lifecycle: "caller" })
  ).rejects.toThrow("JavaScript syntax error:")
})

it("isolates user code from globalThis.tools and internal host RPCs", async () => {
  const toolCalls: string[] = []
  const agentCalls: string[] = []
  const outcome = await executeScript({
    code: `
      const hasGlobalTools = "tools" in globalThis;
      const globalToolsType = typeof globalThis.tools;
      const rpcType = typeof __rpc;
      const stateType = typeof __state;
      let directAgentError = null;
      try {
        await tools.call("__script_agent", { prompt: "hi", mode: "research", occurrence: 0 });
      } catch (e) {
        directAgentError = e.message;
      }
      let directToolError = null;
      try {
        await tools.call("__script_tool", { name: "ok", args: {} });
      } catch (e) {
        directToolError = e.message;
      }
      return { hasGlobalTools, globalToolsType, rpcType, stateType, directAgentError, directToolError };
    `,
    args: {},
    parentToolCallId: "call-iso",
    signal: signal(),
    executionProfileHash: "profile",
    agent: async (request) => {
      agentCalls.push(request.prompt)
      return "should-not-run"
    },
    tool: async ({ name }) => {
      toolCalls.push(name)
      throw new Error(`Unknown tool ${name}`)
    }
  })

  expect(outcome.status).toBe("completed")
  if (outcome.status !== "completed") return
  expect(outcome.value).toEqual({
    hasGlobalTools: true,
    globalToolsType: "object",
    rpcType: "undefined",
    stateType: "undefined",
    directAgentError: "Unknown tool __script_agent",
    directToolError: "Unknown tool __script_tool"
  })
  expect(agentCalls).toEqual([])
  expect(toolCalls).toEqual(["__script_agent", "__script_tool"])
})

it("allows lexical shadowing of built-in script globals while blocking IIFE breakout", async () => {
  const code = "const state = { n: 2 }; const args = 40; return state.n + args;"
  expect(await validateQuickJsAsyncBody(code)).toBeUndefined()
  const outcome = await executeScript({
    code,
    args: { ignored: true },
    parentToolCallId: "call-shadow",
    signal: signal(),
    executionProfileHash: "profile",
    agent: async () => null,
    tool: async () => null
  })
  expect(outcome.status).toBe("completed")
  if (outcome.status !== "completed") return
  expect(outcome.value).toBe(42)
})

it("maps AsyncFunction stack frames accurately to (script line N) and omits lines for host tool failures", async () => {
  const direct = await executeScript({
    code: "const a = 1;\nconst b = 2;\nthrow new Error('boom here');",
    args: {},
    parentToolCallId: "call-line-1",
    signal: signal(),
    executionProfileHash: "profile",
    agent: async () => null,
    tool: async () => null
  })
  expect(direct.status).toBe("failed")
  if (direct.status === "failed") {
    expect(direct.error.message).toBe("boom here (script line 3)")
  }

  const nested = await executeScript({
    code: "const run = () => {\n  const x = 1;\n  const y = 2;\n  throw new TypeError('inner fail');\n};\nrun();",
    args: {},
    parentToolCallId: "call-line-2",
    signal: signal(),
    executionProfileHash: "profile",
    agent: async () => null,
    tool: async () => null
  })
  expect(nested.status).toBe("failed")
  if (nested.status === "failed") {
    expect(nested.error.message).toBe("TypeError: inner fail (script line 4)")
  }

  const syncArgErr = await executeScript({
    code: "const x = 1;\nawait tools.call(123, {});",
    args: {},
    parentToolCallId: "call-line-3",
    signal: signal(),
    executionProfileHash: "profile",
    agent: async () => null,
    tool: async () => null
  })
  expect(syncArgErr.status).toBe("failed")
  if (syncArgErr.status === "failed") {
    expect(syncArgErr.error.message).toContain("(script line 2)")
  }

  const hostToolErr = await executeScript({
    code: "const x = 1;\nawait tools.call('broken', {});",
    args: {},
    parentToolCallId: "call-line-4",
    signal: signal(),
    executionProfileHash: "profile",
    agent: async () => null,
    tool: async () => {
      throw new Error("remote failure")
    }
  })
  expect(hostToolErr.status).toBe("failed")
  if (hostToolErr.status === "failed") {
    expect(hostToolErr.error.message).toBe("remote failure")
  }
})

it("truncates logs cleanly without throwing and formats inlineResult logs on success and failure", async () => {
  const emptyCollector = createLogCollector({ maxLines: 100, maxBytes: 3 })
  expect(emptyCollector.add("")).toBe(true)
  expect(emptyCollector.add("")).toBe(true)
  expect(emptyCollector.add("")).toBe(true)
  expect(emptyCollector.add("")).toBe(false)
  expect(emptyCollector.snapshot()).toEqual(["", "", "", LOG_TRUNCATED_MARKER])

  const noisyOutcome = await executeScript({
    code: `
      for (let i = 0; i < 250; i += 1) log("entry-" + i);
      return { count: 250 };
    `,
    args: {},
    parentToolCallId: "call-logs",
    signal: signal(),
    executionProfileHash: "profile",
    agent: async () => null,
    tool: async () => null
  })
  expect(noisyOutcome.status).toBe("completed")
  if (noisyOutcome.status !== "completed") return
  expect(noisyOutcome.value).toEqual({ count: 250 })
  expect(noisyOutcome.logs.length).toBe(LOG_MAX_LINES + 1)
  expect(noisyOutcome.logs[0]).toBe("entry-0")
  expect(noisyOutcome.logs[LOG_MAX_LINES - 1]).toBe(`entry-${LOG_MAX_LINES - 1}`)
  expect(noisyOutcome.logs.at(-1)).toBe(LOG_TRUNCATED_MARKER)

  const services = {
    store: partialService<ScriptStore["Service"]>("ScriptStore", {}),
    runner: partialService<ScriptRunner["Service"]>("ScriptRunner", {}),
    sessions: partialService<SessionQueries["Service"]>("SessionQueries", {
      loadHistoryHeader: () => Effect.succeed(sessionHeader())
    })
  }
  const makeCtx = () => ({
    toolCallId: "tc-inline-logs",
    signal: signal(),
    messages: [],
    run: serverRunContext()
  })

  const cleanSuccess = await executeCodeModeTool(
    { code: "return { ok: true, n: 1 };" },
    makeCtx(),
    services,
    { lifecycle: "caller" }
  )
  expect(cleanSuccess.result).toBe(JSON.stringify({ ok: true, n: 1 }, null, 2))
  expect(cleanSuccess.result).not.toContain("Logs:")

  const loggedSuccess = await executeCodeModeTool(
    { code: 'log("step A"); log("step B"); return { ok: true };' },
    makeCtx(),
    services,
    { lifecycle: "caller" }
  )
  expect(loggedSuccess.result).toBe(
    `${JSON.stringify({ ok: true }, null, 2)}\n\nLogs:\nstep A\nstep B`
  )

  await expect(
    executeCodeModeTool(
      { code: 'log("before crash"); throw new Error("kaboom");' },
      makeCtx(),
      services,
      { lifecycle: "caller" }
    )
  ).rejects.toThrow("kaboom (script line 1)\n\nLogs:\nbefore crash")
})

it("keeps internal control RPCs separate from tool call limits and supports async describe", async () => {
  const kv = new Map<string, Schema.Json>()
  const outcome = await executeScript({
    code: `
      for (let i = 0; i < 6; i += 1) {
        phase("step-" + i);
        log("log-" + i);
        await state.put("k" + i, i);
      }
      const schema = await describe("echo");
      const a = await tools.call("echo", { n: 1 });
      const b = await tools.call("echo", { n: 2 });
      const saved = await state.get("k5");
      return { schema, a, b, saved };
    `,
    args: {},
    parentToolCallId: "call-ctrl",
    signal: signal(),
    executionProfileHash: "profile",
    maxToolCalls: 2,
    describe: async (name) => {
      await Promise.resolve()
      return name === "echo" ? { name: "echo", input: { n: "number" } } : undefined
    },
    state: {
      load: async () => Object.fromEntries(kv),
      commit: async (ops) => {
        for (const op of ops) {
          if (op.kind === "put") kv.set(op.key, op.value)
          else kv.delete(op.key)
        }
      }
    },
    agent: async () => null,
    tool: async ({ args }) => ({ echoed: args["n"] ?? null })
  })

  expect(outcome.status).toBe("completed")
  if (outcome.status !== "completed") return
  expect(outcome.calls).toEqual(["echo", "echo"])
  expect(outcome.value).toEqual({
    schema: { name: "echo", input: { n: "number" } },
    a: { echoed: 1 },
    b: { echoed: 2 },
    saved: 5
  })
})

it("makes MAX_TOOL_CALLS and maxOutputBytes sticky even when caught by try/catch or parallel", async () => {
  const tryCatchCalls = await executeScript({
    code: `
      for (let i = 0; i < 6; i += 1) {
        try { await tools.call("echo", { i }); } catch {}
      }
      return "swallowed";
    `,
    args: {},
    parentToolCallId: "call-sticky-1",
    signal: signal(),
    executionProfileHash: "profile",
    maxToolCalls: 2,
    agent: async () => null,
    tool: async () => ({ ok: true })
  })
  expect(tryCatchCalls.status).toBe("failed")
  if (tryCatchCalls.status === "failed") {
    expect(tryCatchCalls.error).toEqual({
      code: "budget_exhausted",
      message: "Code Mode allows at most 2 tool calls",
      retryable: false
    })
  }

  const parallelCalls = await executeScript({
    code: `
      const out = await parallel([
        () => tools.call("echo", { i: 0 }),
        () => tools.call("echo", { i: 1 }),
        () => tools.call("echo", { i: 2 }),
        () => tools.call("echo", { i: 3 })
      ]);
      return out;
    `,
    args: {},
    parentToolCallId: "call-sticky-2",
    signal: signal(),
    executionProfileHash: "profile",
    maxToolCalls: 2,
    agent: async () => null,
    tool: async () => ({ ok: true })
  })
  expect(parallelCalls.status).toBe("failed")
  if (parallelCalls.status === "failed") {
    expect(parallelCalls.error).toEqual({
      code: "budget_exhausted",
      message: "Code Mode allows at most 2 tool calls",
      retryable: false
    })
  }

  const streamingChunks = await executeScript({
    code: 'let chars = 0; for (let i = 0; i < 4; i++) chars += (await tools.call("chunk", { i })).blob.length; return { chars };',
    args: {},
    parentToolCallId: "call-stream-chunks",
    signal: signal(),
    executionProfileHash: "profile",
    maxOutputBytes: 120,
    agent: async () => null,
    tool: async () => ({ blob: "x".repeat(500) })
  })
  expect(streamingChunks).toMatchObject({ status: "completed", value: { chars: 2000 } })

  const finalOversized = await executeScript({
    code: 'return { blob: "x".repeat(500) };',
    args: {},
    parentToolCallId: "call-sticky-3",
    signal: signal(),
    executionProfileHash: "profile",
    maxOutputBytes: 120,
    agent: async () => null,
    tool: async () => null
  })
  expect(finalOversized).toMatchObject({
    status: "failed",
    error: { code: "budget_exhausted", message: "Code Mode result exceeded 120 bytes", retryable: false }
  })
})

it("aborts queued limitTools and inGroup waiters immediately on AbortSignal and PauseRequested", async () => {
  const controller = new AbortController()
  const releaseBlockers = Promise.withResolvers<void>()
  let startedCount = 0
  const fourStarted = Promise.withResolvers<void>()

  const running = executeScript({
    code: `
      return await parallel(
        Array.from({ length: 8 }, (_, i) => () => tools.call("slow", { i }))
      );
    `,
    args: {},
    parentToolCallId: "call-abort-queue",
    signal: controller.signal,
    executionProfileHash: "profile",
    concurrencyGroup: () => "shared",
    changesState: () => false,
    agent: async () => null,
    tool: async ({ signal: toolSignal }) => {
      startedCount += 1
      if (startedCount === 4) fourStarted.resolve()
      await Promise.race([
        releaseBlockers.promise,
        new Promise<void>((resolve) => {
          if (toolSignal.aborted) resolve()
          else toolSignal.addEventListener("abort", () => resolve(), { once: true })
        })
      ])
      return { ok: true }
    }
  })

  await fourStarted.promise
  const abortStart = performance.now()
  controller.abort()
  const outcome = await running
  const abortElapsed = performance.now() - abortStart
  releaseBlockers.resolve()

  expect(abortElapsed).toBeLessThan(300)
  expect(outcome.status).toBe("failed")
  if (outcome.status === "failed") {
    expect(outcome.error.code).toBe("cancelled")
  }
  expect(startedCount).toBe(4)

  const pauseBlocker = Promise.withResolvers<void>()
  const pauseStarted = Promise.withResolvers<void>()
  let writerStarted = 0

  const pauseRun = executeScript({
    code: `
      return await parallel([
        () => tools.call("pause_first", {}),
        () => tools.call("queued_write", {})
      ]);
    `,
    args: {},
    parentToolCallId: "call-pause-queue",
    signal: signal(),
    executionProfileHash: "profile",
    concurrencyGroup: () => "exclusive",
    changesState: () => true,
    agent: async () => null,
    tool: async ({ name }) => {
      writerStarted += 1
      if (name === "pause_first") {
        pauseStarted.resolve()
        await pauseBlocker.promise
        throw new PauseRequested("approval", "Approve write?")
      }
      return { ok: true }
    }
  })

  await pauseStarted.promise
  await new Promise((resolve) => setTimeout(resolve, 15))
  const pauseWakeStart = performance.now()
  pauseBlocker.resolve()
  await expect(pauseRun).rejects.toBeInstanceOf(PauseRequested)
  expect(performance.now() - pauseWakeStart).toBeLessThan(300)
  expect(writerStarted).toBe(1)
})

it("runs nested scripts and syntax validation concurrently without deadlocking when >16 runtimes are active", async () => {
  const parents = Array.from({ length: 20 }, (_, idx) =>
    executeCodeMode({
      code: `return await tools.call("spawn_child", { idx: ${idx} });`,
      signal: signal(),
      call: async () => {
        const child = await executeCodeMode({
          code: `return ${idx} * 2;`,
          signal: signal(),
          call: async () => null
        })
        if (child.status !== "completed") throw new Error(child.error)
        return child.value
      }
    })
  )
  const validation = validateQuickJsAsyncBody("return 1 + 1;")
  const [results, syntaxErr] = await Promise.all([Promise.all(parents), validation])
  expect(syntaxErr).toBeUndefined()
  expect(results.map((r) => (r.status === "completed" ? r.value : r.error))).toEqual(
    Array.from({ length: 20 }, (_, idx) => idx * 2)
  )
})
