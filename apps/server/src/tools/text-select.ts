import { Effect, Schema } from "effect"
import {
  MATCH_BUDGET_MS,
  MATCH_LIMIT,
  selectLines,
  textLines,
  type TextSelection,
  type TextSelectOptions
} from "../content/content.js"
import type { ScriptFields } from "../workflows/runtime/contract.js"
import { toolRefusal } from "./tool-failure.js"
import { opt, optInt } from "./tool-kit.js"

const MAX_PATTERN_CHARS = 300
const MAX_CONTEXT_LINES = 50

export const textSelectFields = {
  grep: opt(
    Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(MAX_PATTERN_CHARS)).annotate({
      description: `Return only the lines matching this JavaScript regular expression (escape literal . ( ) [ ] ? + * | characters; start with (?i) to ignore case) as number|line, with grep_context lines around each match, instead of the full text. At most ${MATCH_LIMIT} matching lines; long lines are cut around the match.`
    })
  ),
  grep_offset: optInt(
    "With grep, resume at this 1-based matching line in the same search. Copy grep_offset from the previous result.",
    1
  ),
  grep_context: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: MAX_CONTEXT_LINES })).pipe(
    Schema.withDecodingDefault(Effect.succeed(0)),
    Schema.annotateEncoded({
      description: `With grep: lines before and after each match (0-${MAX_CONTEXT_LINES}). Defaults to 0.`
    })
  )
}

export const selectionData = (selection: TextSelection): ScriptFields => ({
  matches: selection.matches,
  total_lines: selection.lines,
  has_more: selection.next !== undefined,
  ...(selection.next === undefined ? {} : { next: selection.next })
})

export const selectionFields = (
  selection: TextSelection
): Pick<TextSelection, "rows" | "text" | "truncated"> => ({
  text: selection.rows.map((row) => row.text).join("\n"),
  rows: selection.rows,
  truncated: selection.truncated
})

export const selectText = async (
  text: string,
  options: TextSelectOptions,
  signal: AbortSignal
): Promise<TextSelection> => {
  const { grep } = options
  if (grep === undefined) {
    const lines = textLines(text).length
    return {
      text,
      rows: [],
      passages: text.length === 0 ? [] : [{ firstLine: 1, lastLine: lines, text }],
      matches: 0,
      lines,
      truncated: false
    }
  }
  const outcome = await selectLines({ ...options, text, grep }, signal)
  switch (outcome.kind) {
    case "selected":
      return outcome.selection
    case "invalid":
      throw toolRefusal(
        `grep is not a valid JavaScript regular expression (${outcome.message}); escape literal special characters with a backslash.`,
        "Invalid grep pattern"
      )
    case "stopped":
      throw toolRefusal(
        `grep took longer than ${MATCH_BUDGET_MS} ms and was stopped (${outcome.message}); use a simpler pattern without nested repeats.`,
        "Invalid grep pattern"
      )
  }
}
