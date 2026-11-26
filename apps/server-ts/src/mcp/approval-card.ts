import { APPROVAL_PRESENTATION_LIMITS } from "@arden-hq/protocol/chat"
import { countOf } from "@arden-hq/std/count"
import { isRecord } from "@arden-hq/std/json"
import { cutText, foldSpace, upperFirst } from "@arden-hq/std/text"
import type { ApprovalFieldDraft } from "../persistence/tools/approval-draft.js"
import type { ServerApprovalPrompt } from "../tools/define.js"
import type { McpToolBinding } from "./catalog.js"
import { redactTextSecrets } from "./stderr-tail.js"

const MAX_APPROVAL_FIELD_CHARS = 240
const MAX_REDACTION_SCAN_CHARS = 2_048
const MAX_STRUCTURED_DEPTH = 3
const MAX_STRUCTURED_ITEMS = 12
const REDACTED_FIELD_VALUE = "[redacted]"

const SENSITIVE_KEY_WORDS =
  /\b(?:token|secret|password|passwd|pwd|api key|access key|private key|authorization|auth|credential|credentials|cookie|cookies|session key|bearer)\b/iu

const keyWords = (key: string): string =>
  foldSpace(
    key
      .replace(/([a-z0-9])([A-Z])/gu, "$1 $2")
      .replace(/([A-Z]+)([A-Z][a-z])/gu, "$1 $2")
      .replace(/[_-]+/gu, " ")
  ).toLowerCase()

const isSensitiveKey = (key: string): boolean => SENSITIVE_KEY_WORDS.test(keyWords(key))

const fieldLabel = (key: string): string =>
  cutText(
    upperFirst(keyWords(key) || key.trim() || "argument"),
    APPROVAL_PRESENTATION_LIMITS.fieldLabel
  )

const formatInlineString = (value: string): string => {
  const trimmed = value.trimStart()
  if (trimmed.length === 0) return "(empty)"
  const sampled = foldSpace(trimmed.slice(0, MAX_REDACTION_SCAN_CHARS))
  if (sampled.length === 0) return "(empty)"
  const candidate = trimmed.length > MAX_REDACTION_SCAN_CHARS ? `${sampled}…` : sampled
  return cutText(redactTextSecrets(candidate), MAX_APPROVAL_FIELD_CHARS)
}

const isRedactedEmpty = (value: unknown): string | undefined => {
  if (value === null) return "null"
  if (typeof value === "string" && value.trim().length === 0) return "(empty)"
  if (Array.isArray(value) && value.length === 0) return "[]"
  if (isRecord(value) && Object.keys(value).length === 0) return "{}"
  return undefined
}

const sanitizeStructured = (value: unknown, depth: number): unknown => {
  if (value === null || typeof value === "boolean" || typeof value === "number") return value
  if (typeof value === "string") return formatInlineString(value)
  if (depth >= MAX_STRUCTURED_DEPTH) return "…"
  if (Array.isArray(value)) {
    const items = value
      .slice(0, MAX_STRUCTURED_ITEMS)
      .map((item) => sanitizeStructured(item, depth + 1))
    return value.length > MAX_STRUCTURED_ITEMS ? [...items, "…"] : items
  }
  if (isRecord(value)) {
    const entries = Object.entries(value).filter(([, entry]) => entry !== undefined)
    const shown = entries
      .slice(0, MAX_STRUCTURED_ITEMS)
      .map(([key, entry]) => [
        key,
        isSensitiveKey(key)
          ? (isRedactedEmpty(entry) ?? REDACTED_FIELD_VALUE)
          : sanitizeStructured(entry, depth + 1)
      ])
    const projected = Object.fromEntries(shown)
    return entries.length > MAX_STRUCTURED_ITEMS ? { ...projected, "…": "…" } : projected
  }
  return String(value)
}

const isPrimitiveItem = (value: unknown): value is string | number | boolean | null =>
  value === null ||
  typeof value === "string" ||
  typeof value === "number" ||
  typeof value === "boolean"

const formatFieldValue = (key: string, value: unknown): string => {
  if (isSensitiveKey(key)) return isRedactedEmpty(value) ?? REDACTED_FIELD_VALUE
  if (value === null) return "null"
  if (typeof value === "string") return formatInlineString(value)
  if (typeof value === "boolean" || typeof value === "number") return String(value)
  if (Array.isArray(value)) {
    if (value.length === 0) return "[]"
    if (value.every(isPrimitiveItem)) {
      const joined = value
        .slice(0, MAX_STRUCTURED_ITEMS)
        .map((item) => {
          if (item === null) return "null"
          return typeof item === "string" ? formatInlineString(item) : String(item)
        })
        .join(", ")
      const candidate = value.length > MAX_STRUCTURED_ITEMS ? `${joined}, …` : joined
      return cutText(candidate, MAX_APPROVAL_FIELD_CHARS)
    }
    return cutText(JSON.stringify(sanitizeStructured(value, 0)), MAX_APPROVAL_FIELD_CHARS)
  }
  if (isRecord(value)) {
    return cutText(JSON.stringify(sanitizeStructured(value, 0)), MAX_APPROVAL_FIELD_CHARS)
  }
  return cutText(String(value), MAX_APPROVAL_FIELD_CHARS)
}

const orderedEntries = (
  binding: Pick<McpToolBinding, "inputSchema">,
  input: Readonly<Record<string, unknown>>
): ReadonlyArray<readonly [string, unknown]> => {
  const required = binding.inputSchema["required"]
  const orderedKeys = new Set<string>()
  const entries: Array<readonly [string, unknown]> = []
  if (Array.isArray(required)) {
    for (const key of required) {
      if (typeof key !== "string" || orderedKeys.has(key) || input[key] === undefined) continue
      orderedKeys.add(key)
      entries.push([key, input[key]])
    }
  }
  for (const [key, value] of Object.entries(input)) {
    if (value === undefined || orderedKeys.has(key)) continue
    orderedKeys.add(key)
    entries.push([key, value])
  }
  return entries
}

export const mcpApprovalPrompt = (
  binding: Pick<McpToolBinding, "serverTitle" | "remoteName" | "title" | "inputSchema">,
  title: string,
  preview: string,
  input: Readonly<Record<string, unknown>>
): ServerApprovalPrompt => {
  const entries = orderedEntries(binding, input)
  const shown = entries.slice(0, APPROVAL_PRESENTATION_LIMITS.fields)
  const omitted = entries.length - shown.length
  const fields: ReadonlyArray<ApprovalFieldDraft> = shown.map(([key, value]) => ({
    label: fieldLabel(key),
    value: formatFieldValue(key, value)
  }))
  return {
    preview,
    presentation: {
      title,
      fields,
      ...(omitted > 0 ? { note: `${countOf(omitted, "more argument")} not shown.` } : {})
    }
  }
}
