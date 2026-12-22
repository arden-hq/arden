import { ToolExecutionError } from "@arden-hq/loop"
import { Effect } from "effect"
import { expect, it } from "vitest"
import { type ScriptJournal, ScriptJournalError } from "../src/persistence/scripts/journal.js"
import { scriptResultText } from "../src/persistence/workflows/script-identity.js"
import { executeScript } from "../src/workflows/runtime/script-runtime.js"
import {
  flushStateLedgerOnOutcome,
  type RunStateLedger
} from "../src/workflows/saved-script-exec.js"
import { executeScriptAttempt } from "../src/workflows/script-attempt.js"
import { partialService, serverRunContext } from "./kit.js"

it.each(["refused", "unverified", "permanent", "transient"])(
  "keeps the write receipts when a later agent is %s",
  async (reason) => {
    const result = await executeScriptAttempt({
      origin: { originRunId: "run", originToolCallId: "script" },
      attempt: 1,
      definition: {
        code: `await tools.save(); await tools.send(); await agent("inspect")`,
        args: {},
        maxAgents: 1
      },
      profileHash: "fixture",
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
      }),
      signal: new AbortController().signal,
      adopted: undefined,
      onProgress: () => {},
      onOutcome: () => {}
    })
    expect(result.status).toBe(
      reason === "refused" || reason === "unverified" ? "needs_attention" : "failed"
    )
    expect(result.error?.retryable).toBe(false)
    expect(scriptResultText(result)).toContain("Confirmed changes from save (#1)")
    expect(scriptResultText(result)).toContain("Check send (#2) before retrying")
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
