import type { ElementNode, ParseResult } from "@openuidev/lang-core"
import {
  CONTROL_VALUE_PROP,
  isElement,
  isFieldValue,
  stateRefName,
  unboundFieldName,
  walkElements
} from "./ast.js"
import { utf8Bytes } from "./fence.js"
import { ANSWER_PARTS, isComponentName } from "./parts.js"
import { readAnswerBlock } from "./read.js"

export const ANSWER_BLOCK_STATE_MAX_BYTES = 8 * 1024

export type AnswerBlockState = Readonly<Record<string, unknown>>

export const SAVED_BLOCK_STATE_KIND = {
  saved: "saved",
  tooLarge: "too_large",
  unreadable: "unreadable"
} as const

export type SavedBlockState =
  | { readonly kind: typeof SAVED_BLOCK_STATE_KIND.saved; readonly state: AnswerBlockState }
  | { readonly kind: typeof SAVED_BLOCK_STATE_KIND.tooLarge }
  | { readonly kind: typeof SAVED_BLOCK_STATE_KIND.unreadable }

interface Binding {
  readonly part: ElementNode
  readonly prop: string
}

const isStateRef = (value: unknown) => stateRefName(value) !== undefined

export function savedBlockState(source: string, sent: AnswerBlockState): SavedBlockState {
  const parsed = readAnswerBlock(source)
  if (parsed === undefined) return { kind: SAVED_BLOCK_STATE_KIND.unreadable }
  const bindings = new Map<string, Array<Binding>>()
  const unbound = new Map<string, ElementNode>()
  walkElements(parsed.root, (el) => {
    for (const [prop, propValue] of Object.entries(el.props)) {
      const target = stateRefName(propValue)
      if (target !== undefined)
        bindings.set(target, [...(bindings.get(target) ?? []), { part: el, prop }])
    }
    const field = unboundFieldName(el, isStateRef)
    if (field !== undefined && !unbound.has(field)) unbound.set(field, el)
  })
  const state: Record<string, unknown> = {}
  for (const [key, initial] of Object.entries(parsed.stateDeclarations)) {
    if (!Object.hasOwn(sent, key)) continue
    const value = checkedValue(sent[key], initial, bindings.get(key) ?? [])
    if (value !== undefined) state[key] = value
  }
  for (const [field, part] of unbound) {
    const sentField = sent[field]
    if (!isFieldValue(sentField)) continue
    const value = checkedValue(sentField.value, null, [{ part, prop: CONTROL_VALUE_PROP }])
    if (value !== undefined) state[field] = { value }
  }
  return utf8Bytes(JSON.stringify(state)) > ANSWER_BLOCK_STATE_MAX_BYTES
    ? { kind: SAVED_BLOCK_STATE_KIND.tooLarge }
    : { kind: SAVED_BLOCK_STATE_KIND.saved, state }
}

export function blockHasControls(parsed: ParseResult): boolean {
  if (Object.keys(parsed.stateDeclarations).length > 0) return true
  let found = false
  walkElements(parsed.root, (el) => {
    if (unboundFieldName(el, isStateRef) === undefined) return undefined
    found = true
    return false
  })
  return found
}

function checkedValue(value: unknown, initial: unknown, bindings: ReadonlyArray<Binding>): unknown {
  if (initial !== null && kindOf(value) !== kindOf(initial)) return undefined
  if (typeof value === "number" && !Number.isFinite(value)) return undefined
  let checked = value
  for (const { part, prop } of bindings) {
    if (checked === undefined) return undefined
    if (propSchema(part.typeName, prop)?.safeParse(checked).success === false) return undefined
    if (prop === CONTROL_VALUE_PROP) checked = withinControl(checked, part)
  }
  return checked
}

function withinControl(value: unknown, part: ElementNode): unknown {
  const { min, max } = part.props
  if (typeof value === "number") {
    const low = typeof min === "number" ? Math.max(value, min) : value
    return typeof max === "number" ? Math.min(low, max) : low
  }
  const options = optionValues(part)
  if (options === undefined) return value
  if (typeof value === "string") return options.has(value) ? value : undefined
  if (Array.isArray(value)) return value.filter((item) => options.has(item))
  return value
}

function optionValues(part: ElementNode): ReadonlySet<unknown> | undefined {
  for (const propValue of Object.values(part.props)) {
    if (!Array.isArray(propValue)) continue
    const values = propValue.flatMap((item) =>
      isElement(item) && typeof item.props.value === "string" ? [item.props.value] : []
    )
    if (values.length > 0) return new Set(values)
  }
  return undefined
}

function propSchema(typeName: string, prop: string) {
  if (!isComponentName(typeName)) return undefined
  const shape: Readonly<Record<string, { safeParse: (v: unknown) => { success: boolean } }>> =
    ANSWER_PARTS[typeName].props.shape
  return shape[prop]
}

function kindOf(value: unknown): string {
  if (value === null) return "null"
  return Array.isArray(value) ? "array" : typeof value
}
