import { Effect } from "effect"
import { expect, it } from "vitest"
import { BrowserClient } from "../src/browser/service.js"
import { readPage } from "../src/tools/browser-support.js"
import { serverRunContext } from "./kit.js"

it.each([
  { snapshot: { snapshot: "partial", truncated: true } },
  { snapshot: "partial", truncated: true }
])("marks a search over an incomplete page as truncated", async (data) => {
  const browser = BrowserClient.of({
    execute: () => Effect.succeed({ result: "partial", preview: "Snapshot", data })
  })
  const run = serverRunContext()
  let fields: unknown
  const result = await readPage(
    browser,
    {
      run: {
        ...run,
        codeMode: {
          ...run.codeMode,
          scriptFields: (_, read) => {
            fields = read()
          }
        }
      },
      signal: new AbortController().signal,
      toolCallId: "partial"
    },
    { tabRef: "tab-1", mode: "text", maxChars: 100, scope: undefined, depth: undefined },
    { grep: { grep: "missing", grep_context: 0 } }
  )
  expect(result.data).toMatchObject({ truncated: true, matches: 0, has_more: false })
  expect(fields).toMatchObject({ truncated: true, text: "" })
})

it("keeps filtered page data in sync with the displayed hits and preserves the snapshot reference", async () => {
  const browser = BrowserClient.of({
    execute: () =>
      Effect.succeed({
        result: "Snapshot",
        preview: "Snapshot",
        observation: { tabRef: "tab-1", revision: 2, targets: { "@e1": "Open" } },
        data: {
          tab: { tab_ref: "tab-1", profile_ref: "default", url: "https://example.com" },
          snapshot: { snapshot: `unrelated\n${"match\n".repeat(51)}` }
        }
      })
  })
  const base = serverRunContext()
  let fields: unknown
  const run = serverRunContext({
    codeMode: {
      ...base.codeMode,
      scriptFields: (_, read) => {
        fields = read()
      }
    }
  })
  const inspect = (grep: string, offset: number) =>
    readPage(
      browser,
      { run, signal: new AbortController().signal, toolCallId: `snap-${offset}` },
      {
        tabRef: "tab-1",
        mode: "interactive",
        maxChars: 50_000,
        scope: undefined,
        depth: undefined
      },
      { grep: { grep, grep_offset: offset, grep_context: 0 } }
    )
  const first = await inspect("^match", 1)
  expect(first.data).toMatchObject({ matches: 51, has_more: true, next: { grep_offset: 51 } })
  const last = await inspect("^match", 51)
  expect(last.result).toContain("52|match")
  expect(last.result).not.toContain("unrelated")
  expect(last.data).toMatchObject({
    snapshot_ref: expect.any(String),
    matches: 51,
    has_more: false
  })
  expect(last.data).not.toHaveProperty("snapshot")
  expect(fields).toMatchObject({ text: "match", rows: [{ line: 52, match: true }] })
  const absent = await inspect("missing", 1)
  expect(absent.result).toContain("No lines match")
  expect(absent.data).not.toHaveProperty("snapshot")
  expect(fields).toMatchObject({ text: "", rows: [] })
})
