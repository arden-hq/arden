import { countOf } from "@arden-hq/std/count"
import { utf8Prefix } from "@arden-hq/std/text"
import type { ScriptFields } from "../workflows/runtime/contract.js"
import type { ServerRunContext } from "./run-context.js"
import { bodyFields } from "./code-mode-result.js"
import {
  selectText,
  selectionData,
  selectionFields,
  type SourcePassage,
  type TextSelectOptions
} from "./text-select.js"
import { toolRefusal } from "./tool-failure.js"
import { optInt } from "./tool-kit.js"

export const continuationColumn = optInt(
  "Resume at this 1-based column of the first line. Copy column from the preceding page.",
  1
)

const MAX_BYTES = 32 * 1024
const MAX_LINES = 1_500

type Position = {
  readonly offset: number
  readonly column: number
}

export interface TextPage {
  readonly content: string
  readonly plain: string
  readonly total: number
  readonly shown: number
  readonly next: Position | undefined
}

export interface ToolText {
  readonly result: string
  readonly preview: string
  readonly data: ScriptFields
  readonly fields: () => ScriptFields
  readonly passages: ReadonlyArray<SourcePassage>
}

export const pagePassages = (page: TextPage, firstLine: number): ReadonlyArray<SourcePassage> =>
  page.shown === 0 ? [] : [{ firstLine, lastLine: firstLine + page.shown - 1, text: page.plain }]

export const presentToolText = (
  ctx: { readonly run: ServerRunContext; readonly toolCallId: string },
  page: ToolText
): Pick<ToolText, "result" | "preview" | "data"> => {
  ctx.run.codeMode.scriptFields(ctx.toolCallId, page.fields)
  ctx.run.offerSource?.(ctx.toolCallId, page.passages)
  return { result: page.result, preview: page.preview, data: page.data }
}

export const readToolText = (
  text: string,
  options: TextSelectOptions & {
    readonly offset: number
    readonly limit: number
    readonly column?: number
    readonly line_numbers?: boolean
  }
): ToolText => {
  if (options.grep !== undefined) {
    const selected = selectText(text, options)
    return {
      result: selected.text,
      preview: `${countOf(selected.matches, "matching line")} of ${selected.lines}`,
      data: selectionData(selected),
      passages: selected.passages,
      fields: () => selectionFields(selected)
    }
  }
  const page = readTextPage(text, {
    ...options,
    format: options.line_numbers === false ? "plain" : "numbered"
  })
  return {
    result: page.content,
    preview: `Read ${page.shown} of ${page.total} lines`,
    data: {
      total_lines: page.total,
      has_more: page.next !== undefined,
      ...(page.next === undefined ? {} : { next: page.next })
    },
    passages: pagePassages(page, options.offset),
    fields: () => bodyFields(page.plain)
  }
}

export const readTextPage = (
  text: string,
  options: {
    readonly offset: number
    readonly limit: number
    readonly column?: number
    readonly format?: "plain" | "numbered"
  }
): TextPage => {
  const { offset, limit, column = 1 } = options
  const plain: Array<string> = []
  const rendered: Array<string> = []
  let remaining = MAX_BYTES
  let total = 0
  let next: Position | undefined
  for (let start = 0; start < text.length;) {
    const lf = text.indexOf("\n", start)
    const end = lf < 0 ? text.length : lf + 1
    const lineStart = start
    start = end
    total++
    if (total < offset || next !== undefined) continue
    if (plain.length >= Math.min(limit, MAX_LINES)) {
      next = { offset: total, column: 1 }
      continue
    }
    const from = lineStart + (total === offset ? column - 1 : 0)
    if (from >= end || (text.charCodeAt(from) >= 0xdc00 && text.charCodeAt(from) <= 0xdfff))
      throw toolRefusal(
        "Use the column from the preceding page or start at column 1.",
        "Invalid column"
      )
    const prefix = options.format === "numbered" ? `${total}|` : ""
    const room = remaining - prefix.length
    const part = utf8Prefix(
      text.slice(from, Math.min(end, from + MAX_BYTES + 1)),
      Math.max(0, room)
    )
    if (from + part.length < end) {
      if (plain.length > 0) {
        next = { offset: total, column: 1 }
        continue
      }
      next = { offset: total, column: column + part.length }
    }
    plain.push(part)
    rendered.push(prefix + part)
    remaining = room - Buffer.byteLength(part)
  }
  const shown = plain.length
  const body = plain.join("")
  const content = rendered.join("")
  if (shown === 0) {
    const empty = offset === 1 && column === 1
    return {
      content: empty ? "" : `[No lines at offset ${offset}. ${total} lines total.]`,
      plain: body,
      total,
      shown,
      next
    }
  }
  if (offset === 1 && column === 1 && next === undefined)
    return { content, plain: body, total, shown, next }
  const where = `Showing lines ${offset}-${offset + shown - 1} of ${total}.`
  const resume =
    next === undefined
      ? "End of content."
      : `Use offset=${next.offset}${next.column === 1 && column === 1 ? "" : ` and column=${next.column}`} to continue.`
  return { content: `${content}\n\n[${where} ${resume}]`, plain: body, total, shown, next }
}
