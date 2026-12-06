import { slugify, uniqueName } from "@arden-hq/std/slug"
import { escapeRegExp } from "@arden-hq/std/text"
import type { Schema } from "effect"
import { BROWSER_ACT_ACTION, BROWSER_TARGET_KIND, BROWSER_TOOL } from "../../browser/service.js"
import { isJsonObject, jsonText, type JsonObject } from "../json.js"
import type { ProcedureEvidenceCall } from "./model.js"
import { parseSnapshotNode } from "./snapshot-line.js"
import { maskPathIds } from "./start.js"

type Json = Schema.Json
export const FIELD_ROLES = new Set(["textbox", "searchbox", "combobox", "spinbutton"])
const CHOICE_ROLES = new Set(["checkbox", "radio", "switch", "menuitemcheckbox", "menuitemradio"])
const CHECKED = /(?<=[[\s,])checked(?:=(?:true|false|mixed))?(?=[,\]])/gu
const LINK_TARGET = /^(\s*- \/url: )(\S+)/gmu
const URL_PART = /(https?:\/\/[^\s"'<>`]+)/giu
const ORIGIN = /^https?:\/\/[^/?#]*/iu
const WORD = "[\\p{L}\\p{N}_]"
const STRUCTURE = new Set(
  "action kind condition origin profile_ref tab_ref snapshot_ref direction amount timeout_ms max_chars mode disposition depth exact procedure_learning".split(
    " "
  )
)
const WAIT_DATA = new Set(["text", "url"])

const labelOf = (name: string): string =>
  slugify(name, { separator: "_", max: 40, trimCut: true, fallback: "value" })
const decodedKey = (key: string): string => {
  try {
    return decodeURIComponent(key.replaceAll("+", " "))
  } catch {
    return key
  }
}
const sentinel = (i: number): string => `\u0000${String.fromCodePoint(0xf0000 + i)}\u0000`
const bounded = (src: string): RegExp => new RegExp(`(?<!${WORD})(?:${src})(?!${WORD})`, "giu")

export interface RedactedEvidence {
  readonly calls: ReadonlyArray<ProcedureEvidenceCall>
  readonly placeholders: ReadonlySet<string>
}

const sourcesOf = (v: string): ReadonlyArray<string> => {
  const enc = encodeURIComponent(v)
  const digits = v.replace(/\D/gu, "")
  const phone = /^[\d\s().+-]+$/u.test(v) && digits.length >= 7
  const lines = v.includes("\n")
    ? v
        .split(/\r?\n/u)
        .map((l) => l.trim())
        .filter((l) => l.length >= 3)
    : []
  return [v, ...(enc === v ? [] : [enc, enc.replaceAll("%20", "+")]), ...lines]
    .map(escapeRegExp)
    .concat(phone ? [`\\+?${[...digits].join("[\\s().-]*")}`] : [])
}

export const redactEvidenceCalls = (
  calls: ReadonlyArray<ProcedureEvidenceCall>
): RedactedEvidence => {
  const placeholders = new Map<string, string>()
  const fields = new Map<string, string>()
  const used = new Set<string>()
  const typed = new Set<string>()
  const refs = new Map<string, { readonly role: string; readonly name: string }>()
  const choices = new Map<string, string>()
  const fresh = (name: string): string => {
    const label = uniqueName(labelOf(name), used, "_")
    used.add(label)
    return `{${label}}`
  }
  const placeholder = (value: string, name: string | undefined): string => {
    const key = value.trim()
    if (name !== undefined && !fields.has(key)) fields.set(key, name)
    const known = placeholders.get(key)
    if (known !== undefined) return known
    const next = fresh(name ?? "value")
    placeholders.set(key, next)
    return next
  }
  const typedPh = (v: string, name: string | undefined): string => {
    const named = placeholder(v, name)
    typed.add(named)
    return named
  }
  const refOf = (target: JsonObject) => refs.get(jsonText(target["node_ref"]).replace(/^@/u, ""))
  const redactFields = (content: string): string =>
    content
      .split("\n")
      .map((line) => {
        const node = parseSnapshotNode(line)
        if (node === undefined || !FIELD_ROLES.has(node.role) || !node.value) return line
        const label = node.name ?? (node.ref === undefined ? undefined : refs.get(node.ref)?.name)
        return `${line.slice(0, node.valueAt)}${placeholder(node.value, label)}`
      })
      .join("\n")
      .replace(CHECKED, "checked={checked}")
  const typedName = (t: JsonObject): string | undefined => {
    const named = jsonText(t["name"])
    if (named !== "") return named
    const kind = jsonText(t["kind"])
    return kind === BROWSER_TARGET_KIND.label || kind === BROWSER_TARGET_KIND.placeholder
      ? jsonText(t["value"]) || undefined
      : refOf(t)?.name
  }
  const redactAct = (given: JsonObject): JsonObject => {
    const target = isJsonObject(given["target"]) ? given["target"] : undefined
    const action = jsonText(given["action"])
    const ctrl = target === undefined ? undefined : refOf(target)
    if (
      target !== undefined &&
      (action === BROWSER_ACT_ACTION.check ||
        action === BROWSER_ACT_ACTION.uncheck ||
        (action === BROWSER_ACT_ACTION.click && CHOICE_ROLES.has(ctrl?.role ?? "")))
    ) {
      const picked = fresh("choice")
      const label = ctrl?.name.trim() ?? ""
      if (label.length >= 3 && !choices.has(label)) choices.set(label, picked)
      const opts = [...refs.values()]
        .filter((r) => r.role === ctrl?.role)
        .map((r) => r.name.trim().slice(0, 80))
      return {
        ...given,
        target: { node_ref: picked },
        target_label: ctrl?.role ?? "choice",
        ...(opts.length === 0 ? {} : { options: [...new Set(opts)].slice(0, 20) })
      }
    }
    const name = target === undefined ? undefined : typedName(target)
    const args =
      ctrl === undefined
        ? given
        : { ...given, target_label: `${ctrl.role} "${ctrl.name.slice(0, 80)}"` }
    if (
      (action === BROWSER_ACT_ACTION.fill || action === BROWSER_ACT_ACTION.type) &&
      typeof args["value"] === "string"
    )
      return { ...args, value: typedPh(args["value"], name) }
    if (action === BROWSER_ACT_ACTION.select && Array.isArray(args["values"]))
      return {
        ...args,
        values: args["values"].map((v) => (typeof v === "string" ? typedPh(v, name) : v))
      }
    return args
  }

  const redactArgs = (name: string, given: JsonObject): JsonObject => {
    if (name === BROWSER_TOOL.act) return redactAct(given)
    if (name === BROWSER_TOOL.steps && Array.isArray(given["steps"]))
      return {
        ...given,
        steps: given["steps"].map((step) => (isJsonObject(step) ? redactAct(step) : step))
      }
    return given
  }

  const located = calls.map((c) => {
    const args = redactArgs(c.name, c.args)
    const content = jsonText(c.result["content"])
    for (const line of content.split("\n")) {
      const node = parseSnapshotNode(line)
      if (node?.ref !== undefined && node.name !== undefined)
        refs.set(node.ref, { role: node.role, name: node.name })
    }
    return {
      ...c,
      args,
      result: content === "" ? c.result : { ...c.result, content: redactFields(content) }
    }
  })

  const variants: Array<{
    readonly pattern: RegExp
    readonly placeholder: string
    readonly weight: number
  }> = []
  for (const [val, label] of placeholders) {
    if (val.length < 3) {
      const field = fields.get(val)
      if (field !== undefined && val !== "")
        variants.push({
          pattern: bounded(`(?<=${escapeRegExp(field)}\\s*:?\\s*)${escapeRegExp(val)}`),
          placeholder: label,
          weight: val.length
        })
      continue
    }
    variants.push({
      pattern: bounded(sourcesOf(val).join("|")),
      placeholder: label,
      weight: val.length
    })
    const first = /^(\p{L}[\p{L}'’-]{2,})(?:\s+\p{L}[\p{L}'’.-]*){1,3}$/u.exec(val)?.[1]
    if (first !== undefined)
      variants.push({
        pattern: bounded(escapeRegExp(first)),
        placeholder: label.replace(/\}$/u, "_first}"),
        weight: first.length
      })
  }
  variants.sort((a, b) => b.weight - a.weight)
  const scrubText = (t: string): string =>
    variants.reduce(
      (cur, v, i) => cur.replaceAll(sentinel(i), v.placeholder),
      variants.reduce((cur, v, i) => cur.replace(v.pattern, sentinel(i)), t)
    )
  const choiceVars = [...choices]
    .toSorted(([a], [b]) => b.length - a.length)
    .map(([label, picked]) => ({ pattern: bounded(escapeRegExp(label)), placeholder: picked }))
  const scrubChoices = (content: Json): Json =>
    typeof content !== "string"
      ? content
      : content
          .split("\n")
          .map((line) =>
            CHOICE_ROLES.has(parseSnapshotNode(line)?.role ?? "")
              ? line
              : choiceVars.reduce((cur, v) => cur.replace(v.pattern, v.placeholder), line)
          )
          .join("\n")
  const scrubUrl = (url: string): string => {
    const origin = ORIGIN.exec(url)?.[0] ?? ""
    const rest = url.slice(origin.length)
    const hashAt = rest.indexOf("#")
    const beforeHash = hashAt < 0 ? rest : rest.slice(0, hashAt)
    const queryAt = beforeHash.indexOf("?")
    if (queryAt < 0) return `${origin}${scrubText(maskPathIds(beforeHash))}`
    const query = beforeHash
      .slice(queryAt + 1)
      .split("&")
      .map((pair) => {
        const k = pair.split("=", 1)[0] ?? ""
        return pair.includes("=") ? `${k}={${labelOf(decodedKey(k))}}` : "{value}"
      })
      .join("&")
    return `${origin}${scrubText(maskPathIds(beforeHash.slice(0, queryAt)))}?${query}`
  }
  const scrubString = (text: string): string =>
    text
      .replace(LINK_TARGET, (_line, head: string, target: string) => {
        if (/^https?:/iu.test(target)) return `${head}${target}`
        const scheme = /^([a-z][a-z0-9+.-]*):/iu.exec(target)?.[1]
        return `${head}${scheme === undefined ? scrubUrl(target) : `${scheme}:{value}`}`
      })
      .split(URL_PART)
      .map((part, i) => (i % 2 === 1 ? scrubUrl(part) : scrubText(part)))
      .join("")
  const scrub = (v: Json): Json => {
    if (typeof v === "string") return scrubString(v)
    if (Array.isArray(v)) return v.map(scrub)
    return isJsonObject(v) ? scrubObj(v) : v
  }
  const scrubObj = (v: JsonObject, keep?: string): Record<string, Json> =>
    Object.fromEntries(
      Object.entries(v).map(([k, val]) => [k, STRUCTURE.has(k) || k === keep ? val : scrub(val)])
    )
  return {
    placeholders: new Set([...typed, ...choiceVars.map((v) => v.placeholder)]),
    calls: located.map((c) => ({
      ...c,
      args: scrubObj(
        c.args,
        c.name === BROWSER_TOOL.wait && !WAIT_DATA.has(jsonText(c.args["condition"]))
          ? "value"
          : undefined
      ),
      result: (({ content, ...rest }) => ({ ...rest, content: scrubChoices(content ?? "") }))(
        scrubObj(c.result)
      )
    }))
  }
}
