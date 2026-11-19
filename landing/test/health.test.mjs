import assert from "node:assert/strict"
import { test } from "node:test"
import { createHealthHandler } from "../api/health.mjs"

async function run(options) {
  const res = { headers: {}, setHeader(name, value) { this.headers[name] = value }, end(body) { this.body = body } }
  await createHealthHandler({ url: "https://db.test", key: "k", ...options })({}, res)
  return res
}

test("200 when the database answers a read", async () => {
  let asked
  const res = await run({ fetch: async (url, init) => ((asked = { url, init }), { ok: true }) })
  assert.equal(res.statusCode, 200)
  assert.equal(res.body, '{"database":"ok"}')
  assert.equal(asked.url, "https://db.test/rest/v1/downloads?select=country&limit=1")
  assert.equal(asked.init.headers.apikey, "k")
  assert.equal(res.headers["Cache-Control"], "no-store")
})

test("503 when the database refuses, cannot be reached, or is not configured", async () => {
  assert.equal((await run({ fetch: async () => ({ ok: false }) })).statusCode, 503)
  assert.equal((await run({ fetch: async () => { throw Error("paused") } })).statusCode, 503)
  const unset = await run({ url: undefined, fetch: async () => assert.fail("no request without a url") })
  assert.equal(unset.statusCode, 503)
  assert.equal(unset.body, '{"database":"down"}')
})
