import { Effect } from "effect"
import { expect, it } from "vitest"
import type { ScriptStore } from "../src/persistence/scripts/store.js"
import type { ScriptDurability } from "../src/persistence/scripts/durable.js"
import type { SessionQueries } from "../src/persistence/sessions/queries.js"
import { CODE_MODE_REACH, executeCodeMode } from "../src/tools/code-mode.js"
import type { ScriptRlmHost } from "../src/workflows/runtime/contract.js"
import { createSessionScratchStore } from "../src/workflows/runtime/session-scratch.js"
import type { ScriptRunner } from "../src/workflows/script-runner.js"
import { partialService, serverRunContext, sessionHeader } from "./kit.js"

const probes = `
  const probe = async (run) => {
    try {
      await run();
      return "ran";
    } catch (error) {
      return error.message;
    }
  };
  return {
    remaining: budget.remaining(),
    ctx: await probe(() => ctx.list()),
    blob: await probe(() => blob.read("blob:chat-wide")),
    deliver: await probe(() => deliver("leak")),
    llm: await probe(() => llm("Summarize", { over: "x" })),
    decide: await probe(() => decide("Is this urgent?", { over: "x" })),
    now: await probe(() => now()),
    wait: await probe(() => waitForEvent({ topic: "email.received" })),
    scratch: await probe(() => scratch.get("k")),
    scripts: await probe(() => scripts.run("other-script")),
    agent: await probe(() => agent({ prompt: "read the inbox", mode: "research" }))
  };
`

const recordingRlm = (calls: Array<string>): ScriptRlmHost => {
  const record = <A>(name: string, value: A) => {
    calls.push(name)
    return Promise.resolve(value)
  }
  return {
    context: {
      list: () => record("ctx.list", []),
      pin: () => record("ctx.pin", null),
      unpin: () => record("ctx.unpin", null),
      drop: () => record("ctx.drop", null),
      collapse: () => record("ctx.collapse", null),
      flush: () => record("ctx.flush", null),
      setMode: () => record("ctx.setMode", null)
    },
    blobMeta: (ref) =>
      record("blob", { ref, source: "chat", bytes: 6, format: "text", trust: "trusted" }),
    blobCountLines: () => record("blobCountLines", 1),
    blobRead: () => record("blobRead", { text: "secret", truncated: false }),
    blobLines: () => record("blobLines", ["secret"]),
    blobGrep: () => record("blobGrep", []),
    deliver: () => record("deliver", { ref: "blob:out", source: "chat", bytes: 4 }),
    llm: () => record("llm", "ok"),
    decide: () => record("decide", { answer: true, confidence: null })
  }
}

const run = async (reach: (typeof CODE_MODE_REACH)[keyof typeof CODE_MODE_REACH]) => {
  const calls: Array<string> = []
  const scratch = createSessionScratchStore()
  const output = await executeCodeMode(
    { code: probes, max_agents: 1 },
    {
      toolCallId: `tc-${reach}`,
      signal: new AbortController().signal,
      messages: [],
      run: serverRunContext({
        scriptHost: { ...serverRunContext().scriptHost, rlm: recordingRlm(calls) }
      })
    },
    {
      store: partialService<ScriptStore["Service"]>("ScriptStore", {}),
      runner: partialService<ScriptRunner["Service"]>("ScriptRunner", {}),
      sessions: partialService<SessionQueries["Service"]>("SessionQueries", {
        loadHistoryHeader: () => Effect.succeed(sessionHeader())
      }),
      durability: partialService<ScriptDurability["Service"]>("ScriptDurability", {}),
      scratch
    },
    { lifecycle: "caller", reach }
  )
  return { value: output.data["value"], calls }
}

it("keeps a saved browser procedure away from chat-wide script calls", async () => {
  const procedure = await run(CODE_MODE_REACH.browserTab)
  expect(procedure).toEqual({
    value: {
      remaining: 0,
      ctx: "ctx is not available in this script",
      blob: "blob is not available in this script",
      deliver: "deliver is not available in this script",
      llm: "llm is not available in this script",
      decide: "decide is not available in this script",
      now: "now() runs only in a top-level Code Mode script of a chat; sub-scripts and research scripts cannot wait or read the durable clock",
      wait: "waitForEvent runs only in a top-level Code Mode script of a chat; sub-scripts and research scripts cannot wait or read the durable clock",
      scratch: "scratch is only available in inline Code Mode scripts; use state in saved scripts",
      scripts: "Saved sub-scripts are not available in this context",
      agent: "This script cannot start agents"
    },
    calls: []
  })
  const chat = await run(CODE_MODE_REACH.chat)
  expect(chat.calls).toEqual(["ctx.list", "blob", "blobRead", "deliver", "llm", "decide"])
})
