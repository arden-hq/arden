import { isRecord } from "@arden-hq/std/json"
import type { ToolDeclaration } from "./index.js"

export interface RenderJsonSchemaToTsOptions {
  readonly maxBytes?: number
}

export type ToolSignatureInput = Pick<ToolDeclaration, "name" | "parameters"> & {
  readonly outputSchema?: unknown
  readonly includeReturn?: boolean
}

type Precedence = "atom" | "intersection" | "union"

interface RenderedType {
  readonly text: string
  readonly precedence: Precedence
}

interface RenderState {
  readonly root: unknown
  readonly maxBytes: number
  usedBytes: number
  totalRefExpansions: number
  readonly refDepths: Map<string, number>
}

const DEFAULT_MAX_BYTES = 8_000
const MAX_REF_DEPTH = 2
const MAX_REF_EXPANSIONS = 32
const IDENTIFIER_KEY = /^[A-Za-z_$][A-Za-z0-9_$]*$/u
const TEXT_ENCODER = new TextEncoder()

const UNKNOWN: RenderedType = { text: "unknown", precedence: "atom" }
const NEVER: RenderedType = { text: "never", precedence: "atom" }
const NULL_TYPE: RenderedType = { text: "null", precedence: "atom" }

const byteLength = (text: string): number => TEXT_ENCODER.encode(text).length

const normalizeMaxBytes = (value: number | undefined): number =>
  value !== undefined && Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : DEFAULT_MAX_BYTES

const formatPropertyKey = (key: string): string =>
  IDENTIFIER_KEY.test(key) ? key : JSON.stringify(key)

const formatLiteral = (value: unknown): string => {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  ) {
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) {
    return `[${value.map(formatLiteral).join(", ")}]`
  }
  if (isRecord(value)) {
    const entries = Object.entries(value)
    if (entries.length === 0) return "{}"
    return `{ ${entries.map(([k, v]) => `${formatPropertyKey(k)}: ${formatLiteral(v)}`).join("; ")} }`
  }
  return "unknown"
}

const combineUnion = (parts: ReadonlyArray<RenderedType>): RenderedType => {
  const unique: RenderedType[] = []
  const seen = new Set<string>()
  for (const part of parts) {
    if (seen.has(part.text)) continue
    seen.add(part.text)
    unique.push(part)
  }
  const filtered = unique.length > 1 ? unique.filter((part) => part.text !== "never") : unique
  if (filtered.length === 0) return NEVER
  if (filtered.length === 1) return filtered[0] ?? NEVER
  if (filtered.some((part) => part.text === "unknown")) return UNKNOWN
  const rendered = filtered
    .map((part) => (part.precedence === "intersection" ? `(${part.text})` : part.text))
    .join(" | ")
  return { text: rendered, precedence: "union" }
}

const combineIntersection = (parts: ReadonlyArray<RenderedType>): RenderedType => {
  const unique: RenderedType[] = []
  const seen = new Set<string>()
  for (const part of parts) {
    if (seen.has(part.text)) continue
    seen.add(part.text)
    unique.push(part)
  }
  const filtered = unique.length > 1 ? unique.filter((part) => part.text !== "unknown") : unique
  if (filtered.length === 0) return UNKNOWN
  if (filtered.length === 1) return filtered[0] ?? UNKNOWN
  if (filtered.some((part) => part.text === "never")) return NEVER
  const rendered = filtered
    .map((part) => (part.precedence === "union" ? `(${part.text})` : part.text))
    .join(" & ")
  return { text: rendered, precedence: "intersection" }
}

const resolveLocalRef = (root: unknown, pointer: string): unknown => {
  if (pointer === "#") return root
  if (!pointer.startsWith("#/")) return undefined
  const segments = pointer.slice(2).split("/")
  let current: unknown = root
  for (const rawSegment of segments) {
    let decoded: string
    try {
      decoded = decodeURIComponent(rawSegment)
    } catch {
      return undefined
    }
    const key = decoded.replace(/~1/gu, "/").replace(/~0/gu, "~")
    if (Array.isArray(current)) {
      const index = Number(key)
      if (!Number.isSafeInteger(index) || index < 0 || index >= current.length) return undefined
      current = current[index]
      continue
    }
    if (isRecord(current) && Object.hasOwn(current, key)) {
      current = current[key]
      continue
    }
    return undefined
  }
  return current
}

const renderArrayType = (
  node: Readonly<Record<string, unknown>>,
  state: RenderState
): RenderedType => {
  const formatRest = (schema: unknown): string => {
    if (schema === true) return "...unknown[]"
    const element = renderNode(schema, state)
    return element.precedence === "atom" ? `...${element.text}[]` : `...Array<${element.text}>`
  }

  if (Array.isArray(node.prefixItems)) {
    const items: string[] = []
    for (const item of node.prefixItems) {
      if (state.usedBytes >= state.maxBytes) return UNKNOWN
      const rendered = renderNode(item, state).text
      state.usedBytes += byteLength(rendered) + 2
      items.push(rendered)
    }
    if (node.items === true || isRecord(node.items)) {
      items.push(formatRest(node.items))
    }
    const text = `[${items.join(", ")}]`
    return byteLength(text) > state.maxBytes ? UNKNOWN : { text, precedence: "atom" }
  }

  if (Array.isArray(node.items)) {
    const items: string[] = []
    for (const item of node.items) {
      if (state.usedBytes >= state.maxBytes) return UNKNOWN
      const rendered = renderNode(item, state).text
      state.usedBytes += byteLength(rendered) + 2
      items.push(rendered)
    }
    if (node.additionalItems === true || isRecord(node.additionalItems)) {
      items.push(formatRest(node.additionalItems))
    }
    const text = `[${items.join(", ")}]`
    return byteLength(text) > state.maxBytes ? UNKNOWN : { text, precedence: "atom" }
  }

  if (node.items !== undefined) {
    const element = renderNode(node.items, state)
    if (element.precedence === "atom") {
      return { text: `${element.text}[]`, precedence: "atom" }
    }
    return { text: `Array<${element.text}>`, precedence: "atom" }
  }

  return { text: "unknown[]", precedence: "atom" }
}

const renderObjectType = (
  node: Readonly<Record<string, unknown>>,
  state: RenderState
): RenderedType => {
  const hasPropertiesKey = "properties" in node && isRecord(node.properties)
  const properties =
    hasPropertiesKey && isRecord(node.properties) ? Object.entries(node.properties) : []
  const additional = node.additionalProperties

  if (properties.length === 0) {
    if (additional === false) return { text: "{}", precedence: "atom" }
    if (additional === true) return { text: "Record<string, unknown>", precedence: "atom" }
    if (isRecord(additional)) {
      const valueType = renderNode(additional, state)
      return { text: `Record<string, ${valueType.text}>`, precedence: "atom" }
    }
    return hasPropertiesKey
      ? { text: "{}", precedence: "atom" }
      : { text: "Record<string, unknown>", precedence: "atom" }
  }

  const required = new Set(
    Array.isArray(node.required)
      ? node.required.filter((entry): entry is string => typeof entry === "string")
      : []
  )
  const fields: string[] = []
  let truncated = false
  let objectBytes = 4

  for (const [key, propSchema] of properties) {
    const prefix = `${formatPropertyKey(key)}${required.has(key) ? "" : "?"}: `
    const prefixBytes = byteLength(prefix)
    if (state.usedBytes + objectBytes + prefixBytes >= state.maxBytes) {
      truncated = true
      break
    }
    const beforeUsed = state.usedBytes
    state.usedBytes += prefixBytes
    const renderedProp = renderNode(propSchema, state)
    const field = `${prefix}${renderedProp.text}`
    const fieldBytes = byteLength(field) + (fields.length > 0 ? 2 : 0)
    if (beforeUsed + objectBytes + fieldBytes > state.maxBytes) {
      state.usedBytes = beforeUsed
      truncated = true
      break
    }
    fields.push(field)
    objectBytes += fieldBytes
    state.usedBytes = beforeUsed + fieldBytes
  }

  if (truncated) {
    while (fields.length > 0) {
      const candidate = `{ ${[...fields, "[key: string]: unknown"].join("; ")} }`
      if (byteLength(candidate) <= state.maxBytes) {
        return { text: candidate, precedence: "atom" }
      }
      fields.pop()
    }
    return UNKNOWN
  }

  if (additional === true) {
    fields.push("[key: string]: unknown")
  } else if (isRecord(additional)) {
    const valueType = renderNode(additional, state)
    fields.push(`[key: string]: ${valueType.text}`)
  }

  const result = `{ ${fields.join("; ")} }`
  return byteLength(result) > state.maxBytes ? UNKNOWN : { text: result, precedence: "atom" }
}

const renderPrimitiveType = (
  kind: string,
  node: Readonly<Record<string, unknown>>,
  state: RenderState
): RenderedType => {
  switch (kind) {
    case "string":
      return { text: "string", precedence: "atom" }
    case "number":
    case "integer":
      return { text: "number", precedence: "atom" }
    case "boolean":
      return { text: "boolean", precedence: "atom" }
    case "null":
      return NULL_TYPE
    case "array":
      return renderArrayType(node, state)
    case "object":
      return renderObjectType(node, state)
    default:
      return UNKNOWN
  }
}

const renderCombinatorList = (
  entries: ReadonlyArray<unknown>,
  combine: (parts: ReadonlyArray<RenderedType>) => RenderedType,
  state: RenderState
): RenderedType => {
  const parts: RenderedType[] = []
  for (const entry of entries) {
    if (state.usedBytes >= state.maxBytes) return UNKNOWN
    const rendered = renderNode(entry, state)
    state.usedBytes += byteLength(rendered.text) + 3
    parts.push(rendered)
  }
  const combined = combine(parts)
  return byteLength(combined.text) > state.maxBytes ? UNKNOWN : combined
}

const renderNode = (schema: unknown, state: RenderState): RenderedType => {
  if (schema === true) return UNKNOWN
  if (schema === false) return NEVER
  if (!isRecord(schema)) return UNKNOWN
  if (state.usedBytes >= state.maxBytes) return UNKNOWN

  const parts: RenderedType[] = []

  if (typeof schema.$ref === "string") {
    const ref = schema.$ref
    const depth = state.refDepths.get(ref) ?? 0
    if (depth >= MAX_REF_DEPTH || state.totalRefExpansions >= MAX_REF_EXPANSIONS) {
      parts.push(UNKNOWN)
    } else {
      const target = resolveLocalRef(state.root, ref)
      if (target === undefined) {
        parts.push(UNKNOWN)
      } else {
        state.totalRefExpansions += 1
        state.refDepths.set(ref, depth + 1)
        const resolved = renderNode(target, state)
        if (depth === 0) state.refDepths.delete(ref)
        else state.refDepths.set(ref, depth)
        parts.push(resolved)
      }
    }
  }

  const hasLiteralConstraint = "const" in schema || Array.isArray(schema.enum)

  if ("const" in schema) {
    parts.push({ text: formatLiteral(schema.const), precedence: "atom" })
  }

  if (Array.isArray(schema.enum)) {
    const literals = schema.enum.map((entry): RenderedType => ({
      text: formatLiteral(entry),
      precedence: "atom"
    }))
    parts.push(combineUnion(literals))
  }

  if (Array.isArray(schema.anyOf)) {
    parts.push(renderCombinatorList(schema.anyOf, combineUnion, state))
  }

  if (Array.isArray(schema.oneOf)) {
    parts.push(renderCombinatorList(schema.oneOf, combineUnion, state))
  }

  if (Array.isArray(schema.allOf)) {
    parts.push(renderCombinatorList(schema.allOf, combineIntersection, state))
  }

  if (!hasLiteralConstraint) {
    if (typeof schema.type === "string") {
      parts.push(renderPrimitiveType(schema.type, schema, state))
    } else if (Array.isArray(schema.type)) {
      const kinds = schema.type.filter((entry): entry is string => typeof entry === "string")
      if (kinds.length > 0) {
        parts.push(combineUnion(kinds.map((kind) => renderPrimitiveType(kind, schema, state))))
      }
    } else if ("properties" in schema || "additionalProperties" in schema || "required" in schema) {
      parts.push(renderObjectType(schema, state))
    } else if ("items" in schema || "prefixItems" in schema) {
      parts.push(renderArrayType(schema, state))
    }
  }

  const base = parts.length === 0 ? UNKNOWN : combineIntersection(parts)
  const result = schema.nullable === true ? combineUnion([base, NULL_TYPE]) : base
  return byteLength(result.text) > state.maxBytes ? UNKNOWN : result
}

const hasNoRequiredParameters = (schema: unknown): boolean => {
  if (!isRecord(schema)) return false
  if (
    typeof schema.$ref === "string" ||
    Array.isArray(schema.anyOf) ||
    Array.isArray(schema.oneOf) ||
    Array.isArray(schema.allOf)
  ) {
    return false
  }
  const isObject =
    schema.type === "object" ||
    (schema.type === undefined && ("properties" in schema || "additionalProperties" in schema))
  if (!isObject) return false
  return !Array.isArray(schema.required) || schema.required.length === 0
}

export const renderJsonSchemaToTs = (
  schema: unknown,
  options: RenderJsonSchemaToTsOptions = {}
): string => {
  const maxBytes = normalizeMaxBytes(options.maxBytes)
  const state: RenderState = {
    root: schema,
    maxBytes,
    usedBytes: 0,
    totalRefExpansions: 0,
    refDepths: new Map()
  }
  const rendered = renderNode(schema, state)
  return byteLength(rendered.text) > maxBytes ? "unknown" : rendered.text
}

export const renderToolSignature = (
  tool: ToolSignatureInput,
  options: RenderJsonSchemaToTsOptions = {}
): string => {
  const paramsTs = renderJsonSchemaToTs(tool.parameters, options)
  const suffix =
    tool.includeReturn === false
      ? ""
      : `: Promise<${tool.outputSchema === undefined ? "unknown" : renderJsonSchemaToTs(tool.outputSchema, options)}>`
  if (paramsTs === "{}") {
    return `${tool.name}()${suffix}`
  }
  const optional = hasNoRequiredParameters(tool.parameters) ? "?" : ""
  return `${tool.name}(args${optional}: ${paramsTs})${suffix}`
}
