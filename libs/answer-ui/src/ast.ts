import { isRecord } from "@arden-hq/std/json"
import type { ASTNode, ElementNode } from "@openuidev/lang-core"
import type { ComponentName } from "./parts.js"

const AST_KINDS: ReadonlySet<string> = new Set<ASTNode["k"]>([
  "Comp",
  "Ref",
  "StateRef",
  "RuntimeRef",
  "BinOp",
  "UnaryOp",
  "Ternary",
  "Member",
  "Index",
  "Assign",
  "Str",
  "Num",
  "Bool",
  "Null",
  "Arr",
  "Obj",
  "Ph"
])

export function isAstNode(value: unknown): value is ASTNode {
  return isRecord(value) && typeof value["k"] === "string" && AST_KINDS.has(value["k"])
}

export const isElement = (value: unknown): value is ElementNode =>
  isRecord(value) &&
  value["type"] === "element" &&
  typeof value["typeName"] === "string" &&
  isRecord(value["props"])

export function walkElements(
  value: unknown,
  visit: (element: ElementNode, statementId: string | undefined) => boolean | void,
  statementId?: string
): void {
  if (Array.isArray(value)) {
    for (const item of value) walkElements(item, visit, statementId)
    return
  }
  if (!isElement(value)) return
  const at = value.statementId ?? statementId
  if (visit(value, at) === false) return
  for (const prop of Object.values(value.props)) walkElements(prop, visit, at)
}

export function mapElements(
  value: unknown,
  transform: (element: ElementNode, mappedProps: Record<string, unknown>) => ElementNode
): unknown {
  if (Array.isArray(value)) return value.map((item) => mapElements(item, transform))
  if (!isElement(value)) return value
  const props = Object.fromEntries(
    Object.entries(value.props).map(([key, prop]) => [key, mapElements(prop, transform)])
  )
  return transform(value, props)
}

export const CONTROL_VALUE_PROP = "value"

const UNBOUND_FIELD: Partial<Record<ComponentName, string>> = {
  Segmented: "name",
  Tabs: "name",
  OptionCards: "name",
  VisualCards: "name",
  Checklist: "name",
  Slider: "label",
  Switch: "label",
  Stepper: "label"
}

export function unboundFieldName(
  part: ElementNode,
  bound: (value: unknown) => boolean
): string | undefined {
  const propName = Object.hasOwn(UNBOUND_FIELD, part.typeName)
    ? UNBOUND_FIELD[part.typeName as ComponentName]
    : undefined
  if (propName === undefined || bound(part.props[CONTROL_VALUE_PROP])) return undefined
  const name = part.props[propName]
  return typeof name === "string" && !name.startsWith("$") ? name : undefined
}

export function stateRefName(value: unknown): string | undefined {
  return isRecord(value) && value["k"] === "StateRef" && typeof value["n"] === "string"
    ? value["n"]
    : undefined
}

export function isFieldValue(value: unknown): value is { readonly value: unknown } {
  return isRecord(value) && "value" in value
}
