import { errorMessage } from "@arden-hq/std/errors"
import vm from "node:vm"
import { MATCH_BUDGET_MS, textLines, type MatchRequest, type TextMatches } from "./jobs.js"

const matchScript = new vm.Script(`(() => {
  const re = new RegExp(pattern, flags)
  const hits = []
  let count = 0
  let previous = -1
  for (let i = 0; i < lines.length; i += 1) {
    const found = re.exec(lines[i])
    if (found === null) continue
    count += 1
    if (count < offset) previous = i
    else if (hits.length < limit) hits.push({ line: i, position: found.index })
  }
  report({ count, hits, previous })
})()`)

export const matchLines = ({
  text,
  pattern,
  ignoreCase,
  offset,
  limit
}: MatchRequest): TextMatches => {
  const base = ignoreCase ? "i" : ""
  const isUnicode = compileError(pattern, `${base}u`) === undefined
  const message = isUnicode ? undefined : compileError(pattern, base)
  if (message !== undefined) return { kind: "invalid", message }
  let matches: Omit<Extract<TextMatches, { readonly kind: "found" }>, "kind"> | undefined
  const report = (found: typeof matches): void => {
    matches = found
  }
  const flags = isUnicode ? `${base}u` : base
  try {
    matchScript.runInNewContext(
      { pattern, flags, lines: textLines(text), limit, offset, report },
      { timeout: MATCH_BUDGET_MS }
    )
  } catch (cause) {
    return { kind: "stopped", message: errorMessage(cause, "timeout") }
  }
  return matches === undefined
    ? { kind: "stopped", message: "no result" }
    : { kind: "found", ...matches }
}

const compileError = (pattern: string, flags: string): string | undefined => {
  try {
    new RegExp(pattern, flags)
    return undefined
  } catch (cause) {
    return errorMessage(cause, "invalid")
  }
}
