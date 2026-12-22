import type { Schema } from "effect"
import {
  encodeMail,
  PDF_TEXT,
  fitPng,
  readHtml,
  readPdfText,
  WEB_FORMAT
} from "../src/content/content.js"
import { encodePng } from "../src/content/png.js"
import { OPENAI_IMAGE_INPUT } from "../src/lib/prompt-image.js"
import { afterEach, expect, it } from "vitest"
import { selectText } from "../src/tools/text-select.js"
import { createCodeModeReplPool } from "../src/workflows/runtime/code-mode-repl.js"
import { prepareQuickJsAsyncBody } from "../src/workflows/runtime/code-mode-runtime.js"
import { SCRIPT_OUTCOME_STATUS } from "../src/workflows/runtime/script-outcome.js"
import { executeScript } from "../src/workflows/runtime/script-runtime.js"
import { longestBlockMs, MAX_BLOCK_MS } from "./fixtures/longest-block.js"

const signal = new AbortController().signal
const pool = createCodeModeReplPool()
afterEach(() => pool.release("s"))

const rows = Array.from({ length: 100_000 }, (_, id) => ({ id, name: `row ${id}`, ok: true }))
const cell = async (code: string, tool: Schema.Json = null) =>
  executeScript({
    code,
    args: {},
    parentToolCallId: "call",
    signal,
    executionProfileHash: "test",
    repl: await pool.acquire({ sessionId: "s", signal }),
    agent: async () => null,
    tool: async () => tool
  })

it("notices work that does block the main thread", async () => {
  const spin = (): void => {
    const end = performance.now() + MAX_BLOCK_MS * 2
    while (performance.now() < end);
  }
  expect(await longestBlockMs(spin)).toBeGreaterThan(MAX_BLOCK_MS)
})

it("stays responsive while a script loops, keeps many rows and is prepared", async () => {
  await cell(`return 1`)
  const outcomes: Array<string> = []
  const run = (code: string, tool?: Schema.Json) =>
    longestBlockMs(async () => outcomes.push((await cell(code, tool)).status))
  const blocks = {
    loop: await run(`while (true) {}`),
    keepsRows: await run(
      `const rows = Array.from({ length: 100_000 }, (_, id) => ({ id, name: "row " + id }))`
    ),
    nextScript: await run(`return rows.length`),
    readsRows: await run(`const read = await tools.call("read", {}); return read.length`, rows),
    longCode: await longestBlockMs(() =>
      prepareQuickJsAsyncBody(`const total: number = ${"1 + ".repeat(100_000)}1; return total`)
    )
  }
  expect(outcomes).toEqual([
    SCRIPT_OUTCOME_STATUS.failed,
    SCRIPT_OUTCOME_STATUS.completed,
    SCRIPT_OUTCOME_STATUS.completed,
    SCRIPT_OUTCOME_STATUS.completed
  ])
  expect(Object.entries(blocks).filter(([, ms]) => ms > MAX_BLOCK_MS)).toEqual([])
})

const textPdf = (pages: number): Buffer => {
  const text = `BT /F1 8 Tf 10 10 Td ${"(Some words on this page.) Tj 0 1 Td ".repeat(200)} ET`
  const kids = Array.from({ length: pages }, (_, page) => `${4 + page} 0 R`).join(" ")
  const objects = [
    `<< /Type /Catalog /Pages 2 0 R >>`,
    `<< /Type /Pages /Kids [${kids}] /Count ${pages} >>`,
    `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>`,
    ...Array.from(
      { length: pages },
      () =>
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Contents ${4 + pages} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`
    ),
    `<< /Length ${text.length} >>\nstream\n${text}\nendstream`
  ]
  const body = objects.map((object, index) => `${index + 1} 0 obj\n${object}\nendobj\n`).join("")
  return Buffer.from(`%PDF-1.4\n${body}trailer\n<< /Root 1 0 R /Size ${objects.length + 1} >>\n`)
}

it("stays responsive while it reads a long page, a long PDF and a large image", async () => {
  const html = `<title>Long</title>${"<p>Some <b>words</b> and a <a href='/x'>link</a></p>".repeat(20_000)}`
  const pdf = textPdf(100)
  const bytes = encodePng({
    width: 2880,
    height: 1800,
    pixels: Uint8Array.from({ length: 2880 * 1800 * 4 }, (_, index) => (index * 7919) % 251)
  })
  const blocks = {
    page: await longestBlockMs(async () => {
      const page = await readHtml(
        { html, format: WEB_FORMAT.markdown, base: "https://example.com" },
        signal
      )
      expect(page.title).toBe("Long")
      expect(page.content).toContain("[link](https://example.com/x)")
    }),
    pdf: await longestBlockMs(async () =>
      expect(await readPdfText(pdf, signal)).toMatchObject({ kind: PDF_TEXT.text, pages: 100 })
    ),
    image: await longestBlockMs(async () =>
      expect(await fitPng({ bytes, limits: OPENAI_IMAGE_INPUT }, signal)).toBeDefined()
    )
  }
  expect(Object.entries(blocks).filter(([, ms]) => ms > MAX_BLOCK_MS)).toEqual([])
})

it("stays responsive while a search pattern runs out of time", async () => {
  const text = `${"a".repeat(40)}!\n`
  const blocked = await longestBlockMs(async () =>
    expect(selectText(text, { grep: "(a+)+$", grep_context: 0 }, signal)).rejects.toThrow(
      "grep took longer than 1000 ms"
    )
  )
  expect(blocked).toBeLessThan(MAX_BLOCK_MS)
})

it("gives up on a page when its reader is cancelled, and reads the next one", async () => {
  const cancel = new AbortController()
  const html = "<p>word</p>".repeat(100_000)
  const reading = readHtml({ html, format: WEB_FORMAT.text }, cancel.signal)
  cancel.abort(new Error("no longer needed"))
  await expect(reading).rejects.toThrow("no longer needed")
  expect((await readHtml({ html: "<p>next</p>", format: WEB_FORMAT.text }, signal)).content).toBe(
    "next"
  )
})

it("stays responsive while a 25 MB attachment is encoded", async () => {
  await readHtml({ html: "<p>warm</p>", format: WEB_FORMAT.text }, signal)
  const bytes = new Uint8Array(25 * 1024 * 1024).fill(97)
  let raw: string | undefined
  const blocked = await longestBlockMs(async () => {
    raw = await encodeMail({ parts: ["head", bytes], maxBytes: 40 * 1024 * 1024 }, signal)
  })
  expect(raw?.length).toBeGreaterThan(bytes.length)
  expect(blocked).toBeLessThan(MAX_BLOCK_MS)
})
