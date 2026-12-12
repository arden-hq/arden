import assert from "node:assert/strict"
import { test } from "node:test"
import { promptResult, resultText } from "../prompt-result.mjs"

const complete = (run_id, text) => ({
  run_id,
  status: "completed",
  result: { kind: "on_time", result: { text } }
})

const session = (...runs) => ({
  listRuns: async ({ sessionId }) => {
    assert.equal(sessionId, "primary")
    return { runs }
  },
  getRun: async (id) => runs.find((run) => run.run_id === id)
})

test("silent terminal completions preserve the submitted answer", async () => {
  const client = session(complete("turn", "Shipped"), complete("exit1", ""), complete("exit2", " "))
  const answer = await promptResult(client, "primary", "turn")
  assert.equal(answer.run_id, "turn")
  assert.equal(resultText(answer), "Shipped")
})

test("a substantive completion replaces an interim result", async () => {
  const client = session(
    complete("turn", "Checking"),
    complete("wake", "Done"),
    complete("exit", "")
  )
  assert.equal(resultText(await promptResult(client, "primary", "turn")), "Done")
})

test("a silent turn never borrows an earlier prompt's answer", async () => {
  const client = session(complete("before", "Previous"), complete("turn", ""))
  assert.equal(resultText(await promptResult(client, "primary", "turn")), "")
  await assert.rejects(promptResult(client, "primary", "unknown"), /missing/)
})

test("a failed run in this prompt remains a failure even after a completion", async () => {
  const client = session(
    complete("turn", "Checking"),
    { run_id: "failure", status: "failed", result: { kind: "none" } },
    complete("wake", "Done")
  )
  assert.equal((await promptResult(client, "primary", "turn")).run_id, "failure")
})
