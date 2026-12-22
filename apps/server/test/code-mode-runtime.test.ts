import { PauseRequested, ToolExecutionError } from "@arden-hq/loop"
import { Effect, type Schema } from "effect"
import { expect, it } from "vitest"

import type { ScriptStore } from "../src/persistence/scripts/store.js"
import type { SessionQueries } from "../src/persistence/sessions/queries.js"
import { executeCodeMode as executeCodeModeTool } from "../src/tools/code-mode.js"
import type { ScriptRunner } from "../src/workflows/script-runner.js"
import { executeCodeMode } from "../src/workflows/runtime/code-mode-runtime.js"
import { LOG_MAX_LINES, LOG_TRUNCATED_MARKER } from "../src/workflows/runtime/log-collector.js"
import type { ScriptProgress } from "../src/workflows/runtime/script-outcome.js"
import { executeScript, type ScriptOptions } from "../src/workflows/runtime/script-runtime.js"
import { partialService, serverRunContext, sessionHeader } from "./kit.js"

const sig = (): AbortSignal => new AbortController().signal

const runScript = (code: string, overrides: Partial<ScriptOptions> = {}) =>
  executeScript({
    code,
    args: {},
    parentToolCallId: "call-1",
    signal: sig(),
    executionProfileHash: "profile",
    agent: async () => null,
    tool: async () => null,
    ...overrides
  })

const inlineServices = () => ({
  store: partialService<ScriptStore["Service"]>("ScriptStore", {}),
  runner: partialService<ScriptRunner["Service"]>("ScriptRunner", {}),
  sessions: partialService<SessionQueries["Service"]>("SessionQueries", {
    loadHistoryHeader: () => Effect.succeed(sessionHeader())
  })
})

it("composes dependent tool calls, bounds concurrency, and supports nested runtimes without deadlock", async () => {
  let active = 0
  let peak = 0
  const composed = await executeCodeMode({
    harness: `
      const first = await tools.call("lookup", { id: 2 });
      const batch = await Promise.all(
        Array.from({ length: 8 }, (_, id) => tools.call("lookup", { id: id + first.value }))
      );
      return batch.map(({ value }) => value);
    `,
    signal: sig(),
    maxConcurrency: 3,
    call: async ({ args }) => {
      active += 1
      peak = Math.max(peak, active)
      await new Promise((resolve) => setTimeout(resolve, 4))
      active -= 1
      return { value: Number(args["id"]) * 2 }
    }
  })
  expect(composed).toMatchObject({
    status: "completed",
    value: [8, 10, 12, 14, 16, 18, 20, 22]
  })
  expect(peak).toBe(3)

  const nested = await Promise.all(
    Array.from({ length: 20 }, (_, idx) =>
      executeCodeMode({
        harness: `return await tools.call("child", { idx: ${idx} });`,
        signal: sig(),
        call: async () => {
          const child = await executeCodeMode({
            harness: `return ${idx} * 2;`,
            signal: sig(),
            call: async () => null
          })
          if (child.status !== "completed") throw new Error(child.error)
          return child.value
        }
      })
    )
  )
  expect(nested.map((r) => (r.status === "completed" ? r.value : r.error))).toEqual(
    Array.from({ length: 20 }, (_, idx) => idx * 2)
  )
})

it("isolates sandboxed code from host globals, internal RPCs, breakout syntax, and non-JSON results", async () => {
  const fixedNow = Date.UTC(2026, 4, 15, 12, 30, 0)
  const isolated = await executeCodeMode({
    harness: `return {
      process: typeof process,
      require: typeof require,
      fetch: typeof fetch,
      now: Date.now(),
      mathRandom: typeof Math.random
    }`,
    nowMs: fixedNow,
    signal: sig(),
    call: async () => null
  })
  expect(isolated).toMatchObject({
    status: "completed",
    value: {
      process: "undefined",
      require: "undefined",
      fetch: "undefined",
      now: fixedNow,
      mathRandom: "undefined"
    }
  })

  expect(
    (await executeCodeMode({ harness: "return () => 1", signal: sig(), call: async () => null }))
      .status
  ).toBe("failed")

  const breakout = `})(); return "pwned"; (async () => {`
  expect((await runScript(breakout)).status).toBe("failed")
  await expect(
    executeCodeModeTool(
      { code: breakout },
      { toolCallId: "tc-breakout", signal: sig(), messages: [], run: serverRunContext() },
      inlineServices(),
      { lifecycle: "caller" }
    )
  ).rejects.toThrow()

  const toolCalls: string[] = []
  const agentCalls: string[] = []
  const rpcIso = await runScript(
    `
      let agentErr = false;
      try { await tools.call("__script_agent", { prompt: "hi", mode: "research", occurrence: 0 }); } catch { agentErr = true; }
      let toolErr = false;
      try { await tools.call("__script_tool", { name: "ok", args: {} }); } catch { toolErr = true; }
      return { rpcType: typeof __rpc, stateType: typeof __state, agentErr, toolErr };
    `,
    {
      agent: async (req) => {
        agentCalls.push(req.prompt)
        return "bad"
      },
      tool: async ({ name }) => {
        toolCalls.push(name)
        throw new Error(`Unknown ${name}`)
      }
    }
  )
  expect(rpcIso).toMatchObject({
    status: "completed",
    value: { rpcType: "undefined", stateType: "undefined", agentErr: true, toolErr: true }
  })
  expect(agentCalls).toEqual([])
  expect(toolCalls).toEqual(["__script_agent", "__script_tool"])

  const shadowed = await runScript(
    "const state = { n: 2 }; const args = 40; return state.n + args;",
    {
      args: { ignored: true }
    }
  )
  expect(shadowed).toMatchObject({ status: "completed", value: 42 })
})

it("enforces call, output, wall-clock, sync CPU, and cumulative CPU limits even when caught", async () => {
  const timeout = await executeCodeMode({
    harness: "while (true) {}",
    signal: sig(),
    timeoutMs: 20,
    call: async () => null
  })
  expect(timeout).toMatchObject({ status: "failed", reason: "timed_out" })

  const syncStart = performance.now()
  const syncSpin = await executeCodeMode({
    harness: "while (true) {}",
    signal: sig(),
    timeoutMs: 30_000,
    maxSyncSliceMs: 80,
    call: async () => null
  })
  expect(syncSpin).toMatchObject({ status: "failed", reason: "cpu_limit" })
  expect(performance.now() - syncStart).toBeLessThan(500)

  const spinAfterAwait = await runScript(
    `log("before"); await tools.call("ping", {}); while (true) {}`,
    { timeoutMs: 30_000, maxSyncSliceMs: 80, tool: async () => ({ ok: true }) }
  )
  expect(spinAfterAwait).toMatchObject({
    status: "failed",
    error: { code: "timed_out", retryable: false },
    logs: ["before"]
  })

  const totalCpu = await executeCodeMode({
    harness: `
      for (let round = 0; round < 30; round += 1) {
        await tools.call("tick", { round });
        let acc = 0;
        for (let i = 0; i < 400_000; i += 1) acc = (acc + i) | 0;
      }
      return "done";
    `,
    signal: sig(),
    timeoutMs: 30_000,
    maxCalls: 40,
    maxSyncSliceMs: 500,
    maxTotalCpuMs: 60,
    call: async () => null
  })
  expect(totalCpu).toMatchObject({ status: "failed", reason: "cpu_limit" })

  const stickyCatch = await runScript(
    `for (let i = 0; i < 6; i += 1) { try { await tools.call("echo", { i }); } catch {} } return "ok";`,
    { maxToolCalls: 2, tool: async () => ({ ok: true }) }
  )
  expect(stickyCatch).toMatchObject({
    status: "failed",
    error: { code: "budget_exhausted", retryable: false }
  })

  const stickyParallel = await runScript(
    `return await parallel([() => tools.call("e", { i: 0 }), () => tools.call("e", { i: 1 }), () => tools.call("e", { i: 2 })]);`,
    { maxToolCalls: 2, tool: async () => ({ ok: true }) }
  )
  expect(stickyParallel).toMatchObject({
    status: "failed",
    error: { code: "budget_exhausted", retryable: false }
  })

  const streamed = await runScript(
    `let n = 0; for (let i = 0; i < 4; i++) n += (await tools.call("chunk", { i })).b.length; return { n };`,
    { maxOutputBytes: 120, tool: async () => ({ b: "x".repeat(500) }) }
  )
  expect(streamed).toMatchObject({ status: "completed", value: { n: 2000 } })

  const oversized = await runScript(`return { b: "x".repeat(500) };`, { maxOutputBytes: 120 })
  expect(oversized).toMatchObject({
    status: "failed",
    error: { code: "budget_exhausted", retryable: false }
  })
})

it("refuses a call whose arguments are too large without running the tool", async () => {
  const names: string[] = []
  const outcome = await runScript(
    `try { await tools.call("save", { text: "x".repeat(21 * 1024 * 1024) }) } catch (error) { await tools.call("small", {}); return error.message }`,
    {
      tool: async ({ name }) => {
        names.push(name)
        return null
      }
    }
  )
  expect(outcome).toMatchObject({
    status: "completed",
    value: expect.stringContaining("Arguments too large")
  })
  expect(names).toEqual(["small"])
})

it("keeps internal control RPCs separate from tool call limits", async () => {
  const kv = new Map<string, Schema.Json>()
  const outcome = await runScript(
    `
      for (let i = 0; i < 6; i += 1) {
        phase("step-" + i);
        log("log-" + i);
        await state.put("k" + i, i);
      }
      const schema = await describe("echo");
      const a = await tools.call("echo", { n: 1 });
      const b = await tools.call("echo", { n: 2 });
      return { schema, a, b, saved: await state.get("k5") };
    `,
    {
      maxToolCalls: 2,
      describe: async (name) => (name === "echo" ? { name } : undefined),
      state: {
        load: async () => Object.fromEntries(kv),
        commit: async (ops) => {
          for (const op of ops) {
            if (op.kind === "put") kv.set(op.key, op.value)
            else kv.delete(op.key)
          }
        }
      },
      tool: async ({ args }) => ({ echoed: args["n"] ?? null })
    }
  )
  expect(outcome).toMatchObject({
    status: "completed",
    calls: ["echo", "echo"],
    value: { schema: { name: "echo" }, a: { echoed: 1 }, b: { echoed: 2 }, saved: 5 }
  })
})

it("maps script line numbers, preserves host previews, truncates logs, and formats inline results", async () => {
  const toolFail = await runScript(`await tools.call("browser_act", {}); return "done";`, {
    tool: async () => {
      throw new ToolExecutionError("Outcome unknown.", {
        preview: "Browser step unconfirmed",
        retryable: false
      })
    }
  })
  expect(toolFail).toMatchObject({
    status: "failed",
    error: { message: "Outcome unknown.", preview: "Browser step unconfirmed" }
  })

  const settledErrors = await runScript(
    `return Promise.allSettled([tools.lookup(), agent("inspect")])`,
    {
      agent: async () => {
        throw new ToolExecutionError("No capacity", { retryable: false })
      },
      tool: async () => {
        throw new Error("No match")
      }
    }
  )
  expect(settledErrors).toMatchObject({
    status: "completed",
    value: [
      { status: "rejected", reason: { message: expect.stringContaining("No match") } },
      {
        status: "rejected",
        reason: { message: expect.stringContaining("No capacity"), retryable: false }
      }
    ]
  })

  const scriptErr = await runScript(
    "const run = () => {\n  const x = 1;\n  throw new TypeError('inner');\n};\nrun();"
  )
  expect(scriptErr.status).toBe("failed")
  if (scriptErr.status === "failed") {
    expect(scriptErr.error.message).toContain("(script line 3)")
    expect(scriptErr.error.preview).toBeUndefined()
  }

  const noisy = await runScript(`for (let i = 0; i < 250; i += 1) log("entry-" + i); return 250;`)
  expect(noisy.status).toBe("completed")
  if (noisy.status === "completed") {
    expect(noisy.logs).toHaveLength(LOG_MAX_LINES + 1)
    expect(noisy.logs.at(-1)).toBe(LOG_TRUNCATED_MARKER)
  }

  const makeCtx = () => ({
    toolCallId: "tc-logs",
    signal: sig(),
    messages: [],
    run: serverRunContext()
  })
  const clean = await executeCodeModeTool(
    { code: "return { ok: true };" },
    makeCtx(),
    inlineServices(),
    { lifecycle: "caller" }
  )
  expect(clean.result).not.toContain("Logs:")

  const logged = await executeCodeModeTool(
    { code: 'log("step A"); return { ok: true };' },
    makeCtx(),
    inlineServices(),
    { lifecycle: "caller" }
  )
  expect(logged.result).toContain("Logs:\nstep A")

  await expect(
    executeCodeModeTool(
      { code: 'log("before crash"); throw new Error("kaboom");' },
      makeCtx(),
      inlineServices(),
      { lifecycle: "caller" }
    )
  ).rejects.toThrow(/kaboom.*Logs:\nbefore crash/su)
})

it("keeps replay identities, branch names, phases, and change evidence accurate across replays and failures", async () => {
  const hashes = new Set<string>()
  const runAgentOpts = (options: Record<string, unknown>) =>
    runScript(`return await agent("inspect", ${JSON.stringify(options)})`, {
      agent: async (req) => {
        hashes.add(req.specificationHash)
        return { folder: req.workingDirectory ?? null, tools: req.requiredTools ?? [] }
      }
    })
  const base = { mode: "code", working_directory: "/project", required_tools: ["file_read"] }
  expect(await runAgentOpts(base)).toMatchObject({
    status: "completed",
    value: { folder: "/project", tools: ["file_read"] }
  })
  await runAgentOpts({ ...base, working_directory: "/other" })
  await runAgentOpts({ ...base, required_tools: ["file_list"] })
  expect(hashes.size).toBe(3)
  for (const invalid of [{ mode: "typo" }, { mode: "code" }, { required_tools: 1 }]) {
    expect((await runAgentOpts(invalid)).status).toBe("failed")
  }

  const journal = new Map<string, Schema.Json>()
  const runBranch = async (fanOut: string) => {
    const ids: string[] = []
    const outcome = await runScript(
      `const results = await parallel(${fanOut}); await tools.call("record", { results }); return results;`,
      {
        agent: async (req) => {
          const v = journal.get(req.logicalKey) ?? `${req.prompt} findings`
          journal.set(req.logicalKey, v)
          return v
        },
        tool: async ({ toolCallId }) => {
          ids.push(toolCallId)
          return null
        }
      }
    )
    return { outcome, ids }
  }
  const first = await runBranch(`{ Alpha: () => agent("a"), Beta: () => agent("b") }`)
  const replay = await runBranch(`{ Alpha: () => agent("a"), Beta: () => agent("b") }`)
  expect(journal.size).toBe(2)
  expect(replay).toEqual(first)
  expect(first.outcome).toMatchObject({
    status: "completed",
    value: {
      Alpha: { kind: "workflow_branch", name: "Alpha", status: "succeeded", value: "a findings" },
      Beta: { kind: "workflow_branch", name: "Beta", status: "succeeded", value: "b findings" }
    }
  })

  const progress: ScriptProgress[] = []
  const phased = await runScript(
    `phase("Review"); await agent("first", { label: "Reviewer" }); phase("Review"); await agent("second", { label: "Reviewer" }); await agent("third", { phase: "Report", label: "Reviewer" }); return "done";`,
    {
      onProgress: (p) => progress.push(p),
      agent: async (req, observer) => {
        await observer.recordChildAttempt({
          status: "succeeded",
          attempt: 1,
          restartAttempt: 0,
          parentRunId: "origin",
          parentToolCallId: `spawn-${req.index}`,
          child: { sessionRef: `child-${req.index}`, runId: `run-${req.index}` }
        })
        return req.prompt
      }
    }
  )
  expect(phased).toMatchObject({ status: "completed", phases: ["Review", "Review", "Report"] })
  expect(new Set(progress.at(-1)?.agents.map((a) => a.key)).size).toBe(3)

  const effectsFail = await runScript(
    `for (const r of ["a", "b", "c", "d", "e"]) await tools.update({ r }); throw new Error("stop");`,
    {
      changesState: () => true,
      tool: async ({ onSettled, args }) => {
        const map = new Map([
          ["a", "applied"],
          ["b", "no_op"],
          ["c", "unconfirmed"],
          ["d", "failed"]
        ])
        const effect = map.get(String(args["r"]))
        if (effect !== undefined) onSettled({ change_evidence: { call_outcome: effect } })
        return null
      }
    }
  )
  expect(effectsFail.status).toBe("failed")
  if (effectsFail.status === "failed") {
    expect(effectsFail.error.retryable).toBe(false)
    expect(effectsFail.error.message).toContain("#1")
    expect(effectsFail.error.message).toContain("#3")
    expect(effectsFail.error.message).toContain("#5")
    expect(effectsFail.error.message).not.toMatch(/#2|#4/u)
  }

  const run = serverRunContext()
  const settledNote = await executeCodeModeTool(
    {
      code: `await tools.save({}); await tools.send({}); try { await tools.edit({}) } catch {} return { ok: true }`
    },
    {
      toolCallId: "tc-settled",
      signal: sig(),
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
            return { content: "ok", preview: "ok", data: null }
          }
        }
      }
    },
    inlineServices(),
    { lifecycle: "caller" }
  )
  expect(settledNote.result).toContain("edit (#3)")
  expect(settledNote.result).toContain("send (#2)")
  expect(settledNote.result).not.toContain("save (#1)")
})

it("aborts queued tool calls immediately on AbortSignal and PauseRequested without leaking after abort", async () => {
  const abortCtrl = new AbortController()
  const gate = Promise.withResolvers<void>()
  const started = Promise.withResolvers<void>()
  let count = 0

  const running = runScript(
    `return await parallel(Array.from({ length: 8 }, (_, i) => () => tools.call("slow", { i })));`,
    {
      signal: abortCtrl.signal,
      concurrencyGroup: () => "shared",
      changesState: () => false,
      tool: async ({ signal: toolSig }) => {
        count += 1
        if (count === 4) started.resolve()
        await Promise.race([
          gate.promise,
          new Promise<void>((r) =>
            toolSig.aborted ? r() : toolSig.addEventListener("abort", () => r(), { once: true })
          )
        ])
        return { ok: true }
      }
    }
  )
  await started.promise
  const t0 = performance.now()
  abortCtrl.abort()
  const aborted = await running
  gate.resolve()
  expect(performance.now() - t0).toBeLessThan(300)
  expect(aborted).toMatchObject({ status: "failed", error: { code: "cancelled" } })
  expect(count).toBe(4)

  const pauseGate = Promise.withResolvers<void>()
  const pauseStarted = Promise.withResolvers<void>()
  let writers = 0
  const paused = runScript(
    `return await parallel([() => tools.call("first", {}), () => tools.call("second", {})]);`,
    {
      concurrencyGroup: () => "exclusive",
      changesState: () => true,
      tool: async ({ name }) => {
        writers += 1
        if (name === "first") {
          pauseStarted.resolve()
          await pauseGate.promise
          throw new PauseRequested("approval", "Approve?")
        }
        return { ok: true }
      }
    }
  )
  await pauseStarted.promise
  await new Promise((r) => setTimeout(r, 15))
  pauseGate.resolve()
  await expect(paused).rejects.toBeInstanceOf(PauseRequested)
  expect(writers).toBe(1)
})
