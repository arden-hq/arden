import type { Schema } from "effect"
import { BROWSER_TOOL, type BrowserToolName } from "../../browser/service.js"
import { isJsonObject, jsonText, type JsonObject } from "../json.js"
import {
  PAGE_TEXT_MAX_CHARS,
  type ProcedureEvidenceCall,
  type ProcedureEvidenceCondensed
} from "./model.js"
import { FIELD_ROLES, redactEvidenceCalls } from "./redact.js"
import { parseSnapshotNode, type SnapshotNode } from "./snapshot-line.js"
import { pathTemplate, shownPage } from "./start.js"

const MAX_CALLS = 120
const PAGE_START = "--- PAGE CONTENT"
const PAGE_END = "--- END PAGE CONTENT"
const URL_LINE = /^\s*- \/url: /u
const ECHO_SEG = /\\n|\n|\r/u
const ECHO_KEY = /^(?:"[\p{L}_-]{1,40}"\s*:\s*"?|\p{L}[\p{L}_-]*:\s*)$/u
const OMITTED = "steps_omitted"
const ACTIONS: ReadonlySet<string> = new Set<BrowserToolName>([
  BROWSER_TOOL.act,
  BROWSER_TOOL.steps,
  BROWSER_TOOL.open
])
const ROLES = new Set(
  "heading button link textbox searchbox combobox spinbutton checkbox radio switch slider listbox option menu menubar menuitem menuitemcheckbox menuitemradio tab tablist tabpanel dialog alertdialog form search navigation group LabelText".split(
    " "
  )
)
const TOOL_LINES =
  "Opened |Completed |Stopped |Tab: |Profile: |Origin: |origin: |Page:|Page after the action:|No browser tabs are open.|Verification required|The page could not be read".split(
    "|"
  )

export interface BrowserRunCall {
  readonly id: string
  readonly name: string
  readonly args: JsonObject
  readonly content: string
  readonly data: JsonObject
  readonly isError: boolean
  readonly changesState: boolean
  readonly pageChecked: boolean
}

export interface CondensedBrowserRun {
  readonly calls: ReadonlyArray<ProcedureEvidenceCall>
  readonly condensed: ProcedureEvidenceCondensed
}

const echoOf = (
  line: string,
  node: SnapshotNode | undefined,
  phs: ReadonlySet<string>
): string | undefined => {
  if (node === undefined) return undefined
  const kept = line
    .slice(node.indent.length + node.role.length)
    .replace(/^ "/u, "")
    .replaceAll('\\"', '"')
    .split(ECHO_SEG)
    .flatMap((seg) =>
      [...phs].flatMap((ph) => {
        const at = seg.indexOf(ph)
        const key = at < 0 ? undefined : ECHO_KEY.exec(seg.slice(0, at).trimStart())?.[0]
        return key === undefined ? [] : [`${key.trim()}${key.endsWith('"') ? "" : " "}${ph}`]
      })
    )
  return kept.length === 0 ? undefined : `${node.indent}${node.role}: ${kept.join(" … ")}`
}

const structureOnly = (content: string, phs: ReadonlySet<string>): string => {
  let inPage = false
  const kept: Array<string> = []
  for (const line of content.split("\n")) {
    if (line.startsWith(PAGE_START)) inPage = true
    const marker = line.startsWith(PAGE_START) || line.startsWith(PAGE_END)
    const node = parseSnapshotNode(line)
    const keep = inPage
      ? marker || line.startsWith("origin: ") || URL_LINE.test(line) || ROLES.has(node?.role ?? "")
      : TOOL_LINES.some((s) => line.startsWith(s))
    const echo = inPage && !keep ? echoOf(line, node, phs) : undefined
    if (echo !== undefined) kept.push(echo)
    else if (keep)
      kept.push(
        node === undefined || FIELD_ROLES.has(node.role) ? line : line.slice(0, node.headLength)
      )
    if (line.startsWith(PAGE_END)) inPage = false
  }
  return kept.join("\n")
}

const splitPage = (c: string): { readonly head: string; readonly page: string } => {
  const s = c.indexOf(PAGE_START)
  return s < 0 ? { head: c, page: "" } : { head: c.slice(0, s), page: c.slice(s) }
}
const cutLines = (text: string, budget: number): string => {
  if (text.length <= budget) return text
  const cut = text.lastIndexOf("\n", budget)
  return cut < 0 ? "" : text.slice(0, cut)
}
const withPage = (content: string, budget: number): string => {
  const { head, page } = splitPage(content)
  if (page.length <= budget) return content
  const kept = cutLines(page, budget)
  return `${head}${kept}${kept === "" ? "" : "\n"}[page: ${page.length - kept.length} chars not kept]`
}

const structureData = (data: JsonObject): JsonObject => {
  const tab = isJsonObject(data["tab"]) ? data["tab"] : undefined
  const change = isJsonObject(data["change_evidence"]) ? data["change_evidence"] : undefined
  const picked: Record<string, Schema.Json> = {}
  for (const k of ["origin", "snapshot_ref", "procedure_learning"])
    if (data[k] !== undefined) picked[k] = data[k]
  if (tab !== undefined)
    picked["tab"] = Object.fromEntries(
      ["url", "profile_ref", "tab_ref"].flatMap((k) => (tab[k] === undefined ? [] : [[k, tab[k]]]))
    )
  if (change?.["call_outcome"] !== undefined)
    picked["change_evidence"] = { call_outcome: change["call_outcome"] }
  return picked
}

const hasPageText = (c: ProcedureEvidenceCall): boolean => {
  const { page } = splitPage(jsonText(c.result["content"]))
  return page !== "" && !page.startsWith("[page:")
}

const fits = (calls: ReadonlyArray<ProcedureEvidenceCall>, maxChars: number): boolean =>
  calls.length <= MAX_CALLS && JSON.stringify(calls).length <= maxChars

const headAndTail = (calls: ReadonlyArray<ProcedureEvidenceCall>, maxChars: number) => {
  const marker = (n: number): ProcedureEvidenceCall => ({
    id: OMITTED,
    name: OMITTED,
    args: {},
    result: { content: `${n} steps omitted`, data: {}, is_error: false },
    changes_state: false
  })
  const sizes = calls.map((c) => JSON.stringify(c).length + 1)
  let [used, head, tail] = [JSON.stringify([marker(calls.length)]).length + 1, 0, 0]
  for (let turn = 0; head + tail < calls.length; turn++) {
    const fromEnd = turn % 2 === 0
    const size = sizes[fromEnd ? calls.length - 1 - tail : head] ?? 0
    if (used + size > maxChars || head + tail + 2 > MAX_CALLS) break
    used += size
    if (fromEnd) tail++
    else head++
  }
  const omitted = calls.length - head - tail
  return {
    calls: [...calls.slice(0, head), marker(omitted), ...calls.slice(calls.length - tail)],
    omitted
  }
}

export const condenseBrowserRun = (
  run: ReadonlyArray<BrowserRunCall>,
  maxChars: number = 96_000
): CondensedBrowserRun => {
  const { calls: redacted, placeholders } = redactEvidenceCalls(
    run.map((c) => ({
      id: c.id,
      name: c.name,
      args: c.args,
      result: { content: c.content, data: structureData(c.data), is_error: c.isError },
      changes_state: c.changesState
    }))
  )
  const structured: ReadonlyArray<ProcedureEvidenceCall> = redacted.map((c, i) => ({
    ...c,
    result: {
      ...c.result,
      content: cutLines(
        structureOnly(
          run[i]?.pageChecked === false
            ? withPage(jsonText(c.result["content"]), 0)
            : jsonText(c.result["content"]),
          placeholders
        ),
        PAGE_TEXT_MAX_CHARS
      )
    }
  }))
  const visits: Array<{ readonly key: string; readonly calls: Array<number> }> = []
  structured.forEach((c, i) => {
    const page = shownPage(c)
    const tab =
      isJsonObject(c.result["data"]) && isJsonObject(c.result["data"]["tab"])
        ? c.result["data"]["tab"]
        : {}
    const key =
      page === undefined
        ? (visits.at(-1)?.key ?? "")
        : `${jsonText(tab["tab_ref"]) || jsonText(c.args["tab_ref"])} ${page.origin}${pathTemplate(page)}`
    const cur = visits.at(-1)
    if (cur !== undefined && cur.key === key && c.name !== BROWSER_TOOL.open) cur.calls.push(i)
    else visits.push({ key, calls: [i] })
  })
  const isAction = (i: number) => ACTIONS.has(structured[i]?.name ?? "")
  const hasPage = (i: number) => splitPage(jsonText(structured[i]?.result["content"])).page !== ""
  const keptPage = new Set(
    visits.flatMap((v) => {
      const last = v.calls.findLast(hasPage)
      return last === undefined ? [] : [last]
    })
  )
  const lastVisit = visits.at(-1)
  const finalPage = lastVisit?.calls.findLast(hasPage)
  const quiet = new Set(
    visits
      .filter((v) => v !== visits[0] && v !== lastVisit && !v.calls.some(isAction))
      .flatMap((v) => v.calls)
  )
  const shaped = (budget: number, dropQuiet: boolean): Array<ProcedureEvidenceCall> =>
    structured.flatMap((c, i) => {
      if (dropQuiet && quiet.has(i) && !isAction(i)) return []
      let pageBudget = 0
      if (keptPage.has(i)) pageBudget = i === finalPage ? Math.max(budget, 2_000) : budget
      return [
        {
          ...c,
          result: { ...c.result, content: withPage(jsonText(c.result["content"]), pageBudget) }
        }
      ]
    })

  let calls = shaped(Number.MAX_SAFE_INTEGER, false)
  for (const [step, budget] of [8_000, 4_000, 2_000, 1_000, 0].entries()) {
    if (fits(calls, maxChars)) break
    calls = shaped(budget, step >= 1)
  }
  const finalCall = finalPage === undefined ? undefined : structured[finalPage]?.id
  if (!fits(calls, maxChars)) calls = calls.filter((c) => ACTIONS.has(c.name) || hasPageText(c))
  if (!fits(calls, maxChars)) calls = calls.filter((c) => ACTIONS.has(c.name) || c.id === finalCall)
  const fitted = fits(calls, maxChars) ? { calls, omitted: 0 } : headAndTail(calls, maxChars)
  return {
    calls: fitted.calls,
    condensed: {
      visits: visits.length,
      actions: structured.filter((c) => ACTIONS.has(c.name)).length,
      reads: structured.filter((c) => !ACTIONS.has(c.name)).length,
      reads_kept: fitted.calls.filter(
        (c) => !ACTIONS.has(c.name) && c.name !== OMITTED && hasPageText(c)
      ).length,
      steps_omitted: fitted.omitted
    }
  }
}
