import { expect, it } from "vitest"

import { CODE_MODE_INLINE_MAX_BYTES } from "../src/tools/code-mode-result.js"
import { presentToolText, readTextPage, readToolText } from "../src/tools/text-page.js"
import type { SourcePassage } from "../src/content/content.js"
import { selectText } from "../src/tools/text-select.js"
import { serverRunContext } from "./kit.js"

const signal = new AbortController().signal

const first = { offset: 1, limit: 1, grep_context: 0 }

it("quotes adjacent source lines without joining separated hits or stripping real prefixes", async () => {
  const text = "3|hit 🎯\r\nhit again\r\nignored\r\n17|hit\r\n"
  const selected = await selectText(text, { grep: "hit", grep_context: 0 }, signal)
  expect(selected.text).toBe("1|3|hit 🎯\n2|hit again\n--\n4|17|hit")
  expect(selected.passages).toEqual([
    { firstLine: 1, lastLine: 2, text: "3|hit 🎯\nhit again" },
    { firstLine: 4, lastLine: 4, text: "17|hit" }
  ])
  expect((await selectText(text, { grep_context: 0 }, signal)).passages).toEqual([
    { firstLine: 1, lastLine: 4, text }
  ])
})

it("ends a passage only at the clipped side of a line and keeps Unicode intact", async () => {
  const padding = "🎯".repeat(400)
  const source = `before\nHIT${padding}\nmiddle\n${padding}HIT\nafter`
  const selected = await selectText(source, { grep: "HIT", grep_context: 1 }, signal)
  const visible = "🎯".repeat(299)
  expect(selected.passages).toEqual([
    { firstLine: 1, lastLine: 2, text: `before\nHIT${visible}` },
    { firstLine: 3, lastLine: 3, text: "middle" },
    { firstLine: 4, lastLine: 5, text: `${visible}HIT\nafter` }
  ])
})

it("offers no source text for empty input, a missing match or an exhausted search", async () => {
  expect((await selectText("", { grep_context: 0 }, signal)).passages).toEqual([])
  expect((await selectText("one", { grep: "missing", grep_context: 0 }, signal)).passages).toEqual(
    []
  )
  expect(
    (await selectText("one", { grep: "one", grep_offset: 2, grep_context: 0 }, signal)).passages
  ).toEqual([])
})

it("exposes only the selected rows and distinguishes neighboring context from hits", async () => {
  const text = '{"other":true}\r\nbefore\r\nhit#1\r\nhit#2\r\nafter\r\n'
  const found = await readToolText(text, { ...first, grep: "hit#\\d$", grep_context: 1 }, signal)
  expect(found.result).toBe("2|before\n3|hit#1\n4|hit#2\n5|after")
  expect(found.data).toMatchObject({ matches: 2, total_lines: 5, has_more: false })
  expect(found.fields()).toEqual({
    text: "before\nhit#1\nhit#2\nafter",
    rows: ["before", "hit#1", "hit#2", "after"].map((line, i) => ({
      text: line,
      line: i + 2,
      match: i === 1 || i === 2,
      column: 1,
      truncated: false
    })),
    truncated: false
  })
  for (const grep of ["missing", "^$"]) {
    const absent = await readToolText(text, { ...first, grep }, signal)
    expect(absent.data).toMatchObject({ matches: 0, total_lines: 5 })
    expect(absent.fields()).toEqual({ text: "", rows: [], truncated: false })
  }
  expect((await readToolText("", { ...first, grep: "^$" }, signal)).data).toMatchObject({
    total_lines: 0,
    matches: 0
  })
  expect((await readToolText(text, first, signal)).fields()).toMatchObject({
    json: { other: true }
  })
})

it("never labels omitted matches as context", async () => {
  const page = await readToolText(
    "x\n".repeat(60),
    { ...first, grep: "x", grep_context: 3 },
    signal
  )
  expect(page.data).toMatchObject({
    total_lines: 60,
    matches: 60,
    has_more: true,
    next: { grep_offset: 51 }
  })
  expect(page.fields()["rows"]).toHaveLength(50)
  expect(page.result).toContain("Showing 50 of 60 matches")
  const end = await readToolText(
    "x\n".repeat(60),
    {
      ...first,
      grep: "x",
      grep_context: 3,
      grep_offset: 51
    },
    signal
  )
  expect(end.data).toMatchObject({ matches: 60, has_more: false })
  expect(end.data["next"]).toBeUndefined()
  expect(end.fields()["rows"]).toHaveLength(10)
  expect(end.result).toMatch(/^51\|x/u)
})

it("continues from the first omitted hit even when the byte budget fills before the match limit", async () => {
  const lines = Array.from({ length: 105 }, (_, i) =>
    i % 3 === 0 ? "context" : `match${i}${"笑".repeat(i % 5 === 0 ? 2 : 600)}`
  )
  const hits = lines.flatMap((s, i) => (s.startsWith("match") ? [i + 1] : []))
  const shown: number[] = []
  let grep_offset = 1
  for (let step = 0; step < 10; step++) {
    const selected = await selectText(
      lines.join("\n"),
      { grep: "match", grep_context: 4, grep_offset },
      signal
    )
    expect(selected.matches).toBe(hits.length)
    for (const row of selected.rows) {
      expect(row.match).toBe(hits.includes(row.line))
      if (row.match) shown.push(row.line)
    }
    if (selected.next === undefined) break
    expect(selected.next.grep_offset).toBe(shown.length + 1)
    expect(selected.text).toContain(`grep_offset=${selected.next.grep_offset}`)
    grep_offset = selected.next.grep_offset
  }
  expect(shown).toEqual(hits)
})

it.each([12, 580])(
  "returns all context across search pages with %i character lines",
  async (width) => {
    const text = `${"hit".padEnd(width)}\n${"tail".padEnd(width)}\n`.repeat(51)
    const seen: number[] = []
    let offset = 1
    for (let page = 0; page < 5; page++) {
      const result = await selectText(
        text,
        { grep: "^hit", grep_context: 1, grep_offset: offset },
        signal
      )
      seen.push(...result.rows.map((row) => row.line))
      if (!result.next) break
      offset = result.next.grep_offset
    }
    expect(seen).toEqual(Array.from({ length: 102 }, (_, i) => i + 1))
  }
)

it("keeps an oversized context from hiding the hit or the continuation", async () => {
  const context = `${"笑".repeat(600)}\n`.repeat(50)
  const text = `${context}hit\n`.repeat(2)
  const page = await selectText(text, { grep: "^hit", grep_context: 50 }, signal)
  expect(page.rows.filter((row) => row.match).map((row) => row.line)).toEqual([51])
  expect(page.next).toEqual({ grep_offset: 2 })
  expect(page.text).toContain("Context was limited")
})

it("locates a cut match in the original line without splitting Unicode", async () => {
  const text = `${"🎯".repeat(900)}aTARGET${"🎯".repeat(900)}`
  const page = await readToolText(text, { ...first, grep: "TARGET" }, signal)
  expect(page.data["has_more"]).toBe(false)
  const from = text.indexOf("TARGET") - 201
  const snippet = text.slice(from, from + 601)
  expect(page.result).toContain(snippet)
  expect(page.fields()).toEqual({
    text: snippet,
    rows: [{ line: 1, column: from + 1, text: snippet, match: true, truncated: true }],
    truncated: true
  })
})

it.each(["numbered", "plain"] as const)(
  "reassembles %s pages exactly with the published cursor",
  (format) => {
    const text = `🎯\r\n${"😄a".repeat(28_000)}\r\n\n${"笑\n".repeat(2_000)}last`
    let cursor = { offset: 1, column: 1 }
    let contents = ""
    for (let page = 0; page < 12; page++) {
      const part = readTextPage(text, { ...cursor, limit: 4000, format })
      expect(part.total).toBe(2004)
      expect(Buffer.byteLength(part.plain)).toBeLessThanOrEqual(32768)
      expect(part.plain).not.toContain("\uFFFD")
      contents += part.plain
      if (part.next === undefined) break
      const { offset, column } = part.next
      expect(offset > cursor.offset || (offset === cursor.offset && column > cursor.column)).toBe(
        true
      )
      expect(part.content).toContain(`offset=${offset}`)
      if (column > 1) expect(part.content).toContain(`column=${column}`)
      cursor = part.next
    }
    expect(contents === text).toBe(true)
    expect(() => readTextPage(text, { ...first, column: 2 })).toThrow(/column/)
  }
)

it.each([
  ["270k tabs", "\t".repeat(270_000)],
  [
    "front-loaded control chars",
    `${"\u0001".repeat(80)}\n`.repeat(1_200) + `${"a".repeat(200)}\n`.repeat(1_500)
  ]
])(
  "bounds serialized Code Mode script fields under 512 KiB for %s and reassembles cleanly",
  async (_label, text) => {
    let offset = 1
    let column: number | undefined
    let combined = ""
    for (let step = 0; step < 6; step++) {
      const toolText = await readToolText(
        text,
        {
          offset,
          ...(column === undefined ? {} : { column }),
          grep_context: 0
        },
        signal
      )
      const fields = toolText.fields()
      expect(Buffer.byteLength(JSON.stringify(fields), "utf8")).toBeLessThanOrEqual(
        CODE_MODE_INLINE_MAX_BYTES
      )
      const chunk = fields["text"]
      expect(typeof chunk).toBe("string")
      combined += String(chunk)
      if (fields["has_more"] === false) {
        expect(fields["next"]).toBeNull()
        break
      }
      const next = fields["next"] as { readonly offset: number; readonly column: number }
      expect(next.offset > offset || (next.offset === offset && next.column > (column ?? 1))).toBe(
        true
      )
      offset = next.offset
      column = next.column
    }
    expect(combined).toBe(text)
  }
)

it("offers full Code Mode passages to research capture while keeping direct captures at 32 KiB", async () => {
  const source = `${"line-content-".repeat(8)}\n`.repeat(1_200)
  const offered: Array<ReadonlyArray<SourcePassage>> = []
  const directRun = serverRunContext({
    offerSource: (_id, passages) => offered.push(passages)
  })
  presentToolText(
    { run: directRun, toolCallId: "direct-1" },
    await readToolText(source, { offset: 1, grep_context: 0 }, signal)
  )
  const codeRun = serverRunContext({
    codeMode: {
      readOnly: true,
      changesState: () => false,
      concurrencyGroup: () => null,
      scriptFields: () => true,
      call: () => Promise.reject(new Error("unused"))
    },
    offerSource: (_id, passages) => offered.push(passages)
  })
  presentToolText(
    { run: codeRun, toolCallId: "code-1" },
    await readToolText(source, { offset: 1, grep_context: 0 }, signal)
  )
  expect(offered[0]?.[0]?.text.length).toBeLessThan(35_000)
  expect(offered[1]?.[0]?.text).toBe(source)
})

it("falls back to text-only fields when deeply nested JSON cannot be stringified", async () => {
  const deep = `${"[".repeat(10_000)}0${"]".repeat(10_000)}`
  const fields = (await readToolText(deep, { offset: 1, grep_context: 0 }, signal)).fields()
  expect(fields["text"]).toBe(deep)
  expect(fields["json"]).toBeUndefined()
  expect(fields["has_more"]).toBe(false)
})
