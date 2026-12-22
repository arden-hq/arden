import { ToolExecutionError } from "@arden-hq/loop"
import { Effect } from "effect"
import { expect, it } from "vitest"
import { ScriptDurability } from "../src/persistence/scripts/durable.js"
import { ScriptJournal, ScriptJournalError } from "../src/persistence/scripts/journal.js"
import { ScriptStore } from "../src/persistence/scripts/store.js"
import { SessionQueries } from "../src/persistence/sessions/queries.js"
import { SessionStore } from "../src/persistence/sessions/store.js"
import { scriptResultText } from "../src/persistence/workflows/script-identity.js"
import { scriptReference } from "../src/workflows/identity.js"
import { executeScript } from "../src/workflows/runtime/script-runtime.js"
import {
  flushStateLedgerOnOutcome,
  type RunStateLedger
} from "../src/workflows/saved-script-exec.js"
import { executeScriptAttempt } from "../src/workflows/script-attempt.js"
import { manualClock, personReach } from "./fixtures/durable-script.js"
import { withTempDatabase } from "./fixtures/temp-database.js"
import { partialService, present, scriptRlmHost, serverRunContext } from "./kit.js"

const scriptAttempt = (attempt: number, code: string) => ({
  origin: { originRunId: "run", originToolCallId: "script" },
  attempt,
  definition: { code, args: {}, maxAgents: 1 },
  profileHash: "fixture",
  signal: new AbortController().signal,
  adopted: undefined,
  onProgress: () => {},
  onOutcome: () => {}
})

it.each(["refused", "unverified", "permanent", "transient"])(
  "keeps the write receipts when a later agent is %s",
  async (reason) => {
    const result = await executeScriptAttempt({
      ...scriptAttempt(1, 'await tools.save(); await tools.send(); await agent("inspect")'),
      host: {
        ...serverRunContext().scriptHost,
        changesState: () => true,
        tool: async ({ name, onSettled }) => {
          onSettled?.({
            change_evidence: { call_outcome: name === "save" ? "applied" : "unconfirmed" }
          })
          return null
        },
        agent: async () => {
          throw new ToolExecutionError("Cannot inspect", { retryable: reason === "transient" })
        }
      },
      journal: partialService<ScriptJournal["Service"]>("journal", {
        executions: () => Effect.succeed([]),
        nestedCall: ({ toolCallId }) => Effect.succeed({ kind: "run", toolCallId }),
        agentDecision: () => {
          if (reason === "unverified")
            return Effect.fail(new ScriptJournalError({ message: "Journal offline" }))
          return reason === "refused"
            ? Effect.succeed({ kind: "refuse", toolCallId: "earlier", effect: "unknown" })
            : Effect.succeed({ kind: "launch", launch: 1 })
        }
      })
    })
    expect(result.status).toBe(
      reason === "refused" || reason === "unverified" ? "needs_attention" : "failed"
    )
    expect(result.error?.retryable).toBe(false)
    const report = scriptResultText(result)
    expect(report).toContain("Confirmed changes from save (#1)")
    expect(report).toContain("Check send (#2)")
    expect(report).toContain("unclear, stop")
  }
)

it.each(["applied", "unknown", "unverified"] as const)(
  "stops replay before the script can ignore an %s tool outcome",
  async (effect) => {
    const launched: string[] = []
    const result = await executeScriptAttempt({
      ...scriptAttempt(2, 'try { await tools.send() } catch {} return await agent("follow up")'),
      host: {
        ...serverRunContext().scriptHost,
        tool: async ({ name }) => launched.push(name),
        agent: async ({ prompt }) => launched.push(prompt)
      },
      journal: partialService<ScriptJournal["Service"]>("journal", {
        agentDecision: () => Effect.succeed({ kind: "launch", launch: 1 }),
        nestedCall: ({ toolCallId }) =>
          effect === "unverified"
            ? Effect.fail(new ScriptJournalError({ message: "Journal offline" }))
            : Effect.succeed({ kind: "refuse", toolCallId, effect })
      })
    })
    expect(launched).toEqual([])
    expect(result).toMatchObject({
      status: "needs_attention",
      value: null,
      error: {
        retryable: false,
        code: "uncertain_effect",
        recovery: { kind: "action", text: expect.stringContaining("unfinished") }
      }
    })
  }
)

it.each([
  [{ kind: "refuse", effect: "applied" }, "needs_attention"],
  [{ kind: "run" }, "succeeded"]
] as const)(
  "settles a late tool decision %j without sending after the answer",
  async (decision, status) => {
    const answered = Promise.withResolvers<void>()
    const sent: string[] = []
    const result = await executeScriptAttempt({
      ...scriptAttempt(2, 'return await Promise.race([tools.send(), agent("answer")])'),
      host: {
        ...serverRunContext().scriptHost,
        agent: async () => "done",
        tool: async ({ name }) => sent.push(name)
      },
      onOutcome: () => answered.resolve(),
      journal: partialService<ScriptJournal["Service"]>("journal", {
        agentDecision: () => Effect.succeed({ kind: "launch", launch: 1 }),
        nestedCall: ({ toolCallId }) =>
          Effect.as(
            Effect.promise(() => answered.promise),
            { ...decision, toolCallId }
          )
      })
    })
    expect(sent).toEqual([])
    expect(result).toMatchObject({ status, value: "done" })
  }
)

it.each(["immediately", "after cleanup"])(
  "reuses only the successful sample when retried %s",
  async (when) => {
    const asked: string[] = []
    const rlm = scriptRlmHost({
      llm: async ({ user }) => {
        asked.push(user)
        if (user === "B" && asked.length === 2) throw new Error("busy")
        return user + asked.length
      }
    })
    const initial = scriptAttempt(
      1,
      `
        const a = await llm("A")
        const b = await llm("B").catch(() => null)
        await sleepUntil(1)
        if (!b) throw Error("missing B")
        return [a, b]
      `
    )
    const result = await withTempDatabase(
      Effect.gen(function* () {
        const store = yield* ScriptStore
        const journal = yield* ScriptJournal
        const durability = yield* ScriptDurability
        const { sessionId } = yield* (yield* SessionStore).create({})
        const header = yield* (yield* SessionQueries).loadHistoryHeader(sessionId)
        const run = (attempt: number) =>
          Effect.promise(() =>
            executeScriptAttempt({
              ...initial,
              attempt,
              sessionId,
              journal,
              host: { ...serverRunContext().scriptHost, rlm },
              durable: { durability, clock: manualClock(1_000).clock, reach: personReach }
            })
          )
        const { origin, profileHash } = initial
        const ref = scriptReference(origin)
        yield* store.create({
          ...origin,
          ref,
          profileHash,
          originSessionRef: present(header, "chat").publicRef
        })
        const settlement = yield* run(1)
        expect(settlement).toMatchObject({
          status: "failed",
          error: { message: expect.stringContaining("missing B") }
        })
        const failed = yield* store.settle({ ref, attempt: 1, settlement })
        if (when === "after cleanup") yield* durability.sweep(2_000)
        const retry = yield* store.retry({
          ref,
          expectedVersion: present(failed, "failed workflow").version
        })
        return yield* run(retry.attempt)
      })
    )
    expect(result).toMatchObject({ status: "succeeded", value: ["A1", "B3"] })
    expect(asked).toEqual(["A", "B", "B"])
  }
)

it("prevents a blind retry when saving state fails after an external change", async () => {
  const outcome = await executeScript({
    code: `await tools.send(); return "done"`,
    args: {},
    parentToolCallId: "script",
    signal: new AbortController().signal,
    executionProfileHash: "fixture",
    agent: async () => null,
    changesState: () => true,
    tool: async ({ onSettled }) => {
      onSettled({ change_evidence: { call_outcome: "applied" } })
      return null
    }
  })
  const result = await flushStateLedgerOnOutcome(
    outcome,
    partialService<RunStateLedger>("ledger", {
      flush: async () => {
        throw new Error("Conflict")
      }
    })
  )
  expect(result).toMatchObject({
    status: "failed",
    error: {
      message: expect.stringContaining("Confirmed changes from send (#1)"),
      retryable: false
    }
  })
})
