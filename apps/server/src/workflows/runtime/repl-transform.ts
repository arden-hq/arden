import {
  parse,
  type ClassDeclaration,
  type Expression,
  type Node,
  type Pattern,
  type Program,
  type Statement
} from "acorn"

const WRAP_PREFIX = "async function __arden_repl__() {\n"
const WRAP_SUFFIX = "\n}"

export const RESERVED_REPL_NAMES: ReadonlySet<string> = new Set([
  "arden",
  "tools",
  "describe",
  "agent",
  "parallel",
  "pipeline",
  "phase",
  "log",
  "console",
  "args",
  "budget",
  "state",
  "scratch",
  "scripts",
  "blob",
  "deliver",
  "llm",
  "llmBatch",
  "decide",
  "decideBatch",
  "ctx",
  "now",
  "sleepUntil",
  "waitForEvent",
  "continueAsNew",
  "vars",
  "globalThis",
  "Date",
  "URL",
  "URLSearchParams",
  "Math",
  "JSON",
  "Object",
  "Array",
  "Function",
  "Promise",
  "Number",
  "String",
  "Boolean",
  "Symbol",
  "BigInt",
  "Map",
  "Set",
  "WeakMap",
  "WeakSet",
  "RegExp",
  "Error",
  "TypeError",
  "RangeError",
  "SyntaxError",
  "ReferenceError",
  "URIError",
  "EvalError",
  "AggregateError",
  "Proxy",
  "Reflect",
  "Int8Array",
  "Uint8Array",
  "Uint8ClampedArray",
  "Int16Array",
  "Uint16Array",
  "Int32Array",
  "Uint32Array",
  "Float32Array",
  "Float64Array",
  "BigInt64Array",
  "BigUint64Array",
  "ArrayBuffer",
  "DataView",
  "undefined",
  "NaN",
  "Infinity",
  "isNaN",
  "isFinite",
  "parseInt",
  "parseFloat",
  "encodeURI",
  "decodeURI",
  "encodeURIComponent",
  "decodeURIComponent",
  "eval",
  "arguments"
])

const isReservedReplName = (name: string): boolean =>
  name.startsWith("__") || RESERVED_REPL_NAMES.has(name)

interface SpanEdit {
  readonly start: number
  readonly end: number
  readonly replacement: string
}

export interface TransformedReplCell {
  readonly code: string
}

const collectPatternNames = (pattern: Pattern, names: string[]): void => {
  switch (pattern.type) {
    case "Identifier":
      names.push(pattern.name)
      return
    case "RestElement":
      collectPatternNames(pattern.argument, names)
      return
    case "AssignmentPattern":
      collectPatternNames(pattern.left, names)
      return
    case "ArrayPattern":
      for (const element of pattern.elements) {
        if (element !== null) collectPatternNames(element, names)
      }
      return
    case "ObjectPattern":
      for (const property of pattern.properties) {
        if (property.type === "RestElement") collectPatternNames(property.argument, names)
        else collectPatternNames(property.value, names)
      }
      return
    case "MemberExpression":
      return
  }
}

const collectPatternEdits = (
  pattern: Pattern,
  edits: SpanEdit[],
  shouldPromote: (name: string) => boolean
): void => {
  switch (pattern.type) {
    case "Identifier":
      if (shouldPromote(pattern.name)) {
        edits.push({
          start: pattern.start,
          end: pattern.end,
          replacement: `__ardenReplGlobal.${pattern.name}`
        })
      }
      return
    case "RestElement":
      collectPatternEdits(pattern.argument, edits, shouldPromote)
      return
    case "AssignmentPattern":
      collectPatternEdits(pattern.left, edits, shouldPromote)
      return
    case "ArrayPattern":
      for (const element of pattern.elements) {
        if (element !== null) collectPatternEdits(element, edits, shouldPromote)
      }
      return
    case "ObjectPattern":
      for (const prop of pattern.properties) {
        if (prop.type === "RestElement") {
          collectPatternEdits(prop.argument, edits, shouldPromote)
          continue
        }
        const value = prop.value
        if (prop.shorthand) {
          if (value.type === "Identifier") {
            if (shouldPromote(value.name)) {
              edits.push({
                start: value.start,
                end: value.end,
                replacement: `${value.name}: __ardenReplGlobal.${value.name}`
              })
            }
            continue
          }
          if (value.type === "AssignmentPattern" && value.left.type === "Identifier") {
            if (shouldPromote(value.left.name)) {
              edits.push({
                start: value.left.start,
                end: value.left.end,
                replacement: `${value.left.name}: __ardenReplGlobal.${value.left.name}`
              })
            }
            continue
          }
        }
        collectPatternEdits(value, edits, shouldPromote)
      }
      return
    case "MemberExpression":
      return
  }
}

const applyEdits = (source: string, edits: ReadonlyArray<SpanEdit>): string => {
  if (edits.length === 0) return source
  const sorted = [...edits].sort((a, b) => a.start - b.start)
  let output = ""
  let cursor = 0
  for (const edit of sorted) {
    output += source.slice(cursor, edit.start) + edit.replacement
    cursor = edit.end
  }
  return output + source.slice(cursor)
}

const rewritePattern = (
  source: string,
  pattern: Pattern,
  shouldPromote: (name: string) => boolean
): string => {
  const edits: SpanEdit[] = []
  collectPatternEdits(pattern, edits, shouldPromote)
  const localEdits = edits.map((edit) => ({
    start: edit.start - pattern.start,
    end: edit.end - pattern.start,
    replacement: edit.replacement
  }))
  return applyEdits(source.slice(pattern.start, pattern.end), localEdits)
}

const preservedNewlines = (text: string): string => {
  let count = 0
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) count += 1
  }
  return "\n".repeat(count)
}

const asWrapperBody = (program: Program): ReadonlyArray<Statement> | undefined => {
  const first = program.body[0]
  if (first === undefined || first.type !== "FunctionDeclaration") return undefined
  return first.body.body
}

const isNode = (value: unknown): value is Node =>
  typeof value === "object" && value !== null && "type" in value && "start" in value

const declaresNestedName = (node: Node): boolean =>
  Object.values(node)
    .flat()
    .filter(isNode)
    .some(
      (child) =>
        child.type === "FunctionDeclaration" ||
        ("kind" in child && child.type === "VariableDeclaration" && child.kind === "var") ||
        (!child.type.includes("Function") &&
          !child.type.startsWith("Class") &&
          declaresNestedName(child))
    )

const declaresLocalName = (statements: ReadonlyArray<Statement>): boolean => {
  const names: string[] = []
  for (const statement of statements) {
    if (statement.type === "VariableDeclaration")
      for (const { id } of statement.declarations) collectPatternNames(id, names)
    else if (statement.type === "FunctionDeclaration" || statement.type === "ClassDeclaration")
      names.push(statement.id.name)
    else if (declaresNestedName(statement)) return true
  }
  return names.some(isReservedReplName)
}

const isRepeatable = (node: Expression | ClassDeclaration): boolean => {
  if (node.type === "ArrowFunctionExpression" || node.type === "FunctionExpression") return true
  if (node.type !== "ClassExpression" && node.type !== "ClassDeclaration") return false
  const { superClass, body } = node
  return (
    (superClass === null || superClass === undefined || superClass.type === "Identifier") &&
    body.body.every(
      (member) =>
        member.type !== "StaticBlock" &&
        !member.computed &&
        (member.type === "MethodDefinition" || !member.static)
    )
  )
}

export const transformReplCell = (code: string): TransformedReplCell => {
  const wrapped = `${WRAP_PREFIX}${code}${WRAP_SUFFIX}`
  let program: Program
  try {
    program = parse(wrapped, { ecmaVersion: "latest", sourceType: "script" })
  } catch {
    return { code }
  }
  const statements = asWrapperBody(program)
  if (statements === undefined) return { code }

  const offset = WRAP_PREFIX.length
  const edits: SpanEdit[] = []
  const hoisted: string[] = []
  let hoistedCounter = 0
  const isSelfContained = !declaresLocalName(statements)
  const topLevel = (source: string, node?: Expression | ClassDeclaration): string => {
    if (!isSelfContained || (node !== undefined && !isRepeatable(node))) return `(${source})`
    const parent =
      node !== undefined && "superClass" in node && node.superClass?.type === "Identifier"
        ? `, ${JSON.stringify(node.superClass.name)}`
        : ""
    return `__ardenTopLevel(${source}${parent})`
  }

  for (const statement of statements) {
    if (statement.type === "FunctionDeclaration") {
      const id = statement.id
      if (id === null || isReservedReplName(id.name)) continue
      const alias = `__fn_${hoistedCounter++}_${id.name}`
      edits.push({ start: id.start - offset, end: id.end - offset, replacement: alias })
      hoisted.push(
        `__ardenDefineProperty(${alias}, "name", { value: ${JSON.stringify(id.name)}, configurable: true }); __ardenReplGlobal.${id.name} = ${topLevel(alias)};`
      )
      continue
    }

    if (statement.type === "ClassDeclaration") {
      const id = statement.id
      if (id === null || isReservedReplName(id.name)) continue
      const start = statement.start - offset
      const end = statement.end - offset
      edits.push({
        start,
        end,
        replacement: `__ardenReplGlobal.${id.name} = ${topLevel(code.slice(start, end), statement)};`
      })
      continue
    }

    if (statement.type !== "VariableDeclaration") continue
    let anyPromoted = false
    const pieces: Array<{
      readonly start: number
      readonly end: number
      readonly text: string
    }> = []

    for (const declarator of statement.declarations) {
      const names: string[] = []
      collectPatternNames(declarator.id, names)
      const start = declarator.start - offset
      const end = declarator.end - offset
      const nonReserved = names.filter((name) => !isReservedReplName(name))

      if (nonReserved.length === 0) {
        pieces.push({
          start,
          end,
          text: `${statement.kind} ${code.slice(start, end)};`
        })
        continue
      }

      anyPromoted = true
      const reserved = names.filter(isReservedReplName)
      const init = declarator.init
      if (declarator.id.type === "Identifier") {
        const name = declarator.id.name
        if (init === null || init === undefined) {
          pieces.push({
            start,
            end,
            text:
              statement.kind === "var"
                ? `if (!(${JSON.stringify(name)} in __ardenReplGlobal)) __ardenReplGlobal.${name} = undefined;`
                : `__ardenReplGlobal.${name} = undefined;`
          })
        } else {
          const initGap = preservedNewlines(wrapped.slice(declarator.id.end, init.start))
          const initTail = preservedNewlines(wrapped.slice(init.end, declarator.end))
          const initText = wrapped.slice(init.start, init.end)
          pieces.push({
            start,
            end,
            text: `__ardenReplGlobal.${name} = ${initGap}${topLevel(initText, init)}${initTail};`
          })
        }
      } else if (init !== null && init !== undefined) {
        const target = rewritePattern(wrapped, declarator.id, (name) => !isReservedReplName(name))
        const initGap = preservedNewlines(wrapped.slice(declarator.id.end, init.start))
        const initTail = preservedNewlines(wrapped.slice(init.end, declarator.end))
        const initText = wrapped.slice(init.start, init.end)
        const localDeclKind = statement.kind === "var" ? "var" : "let"
        const localPrefix = reserved.length === 0 ? "" : `${localDeclKind} ${reserved.join(", ")}; `
        pieces.push({
          start,
          end,
          text: `${localPrefix};(${target} = ${initGap}(${initText})${initTail});`
        })
      }
    }

    if (!anyPromoted || pieces.length === 0) continue
    const stmtStart = statement.start - offset
    const stmtEnd = statement.end - offset
    const firstPiece = pieces[0]
    const lastPiece = pieces[pieces.length - 1]
    const leadingNewlines =
      firstPiece === undefined ? "" : preservedNewlines(code.slice(stmtStart, firstPiece.start))
    const trailingNewlines =
      lastPiece === undefined ? "" : preservedNewlines(code.slice(lastPiece.end, stmtEnd))
    let replacement = leadingNewlines
    let previousEnd: number | undefined
    for (const piece of pieces) {
      if (previousEnd !== undefined) {
        const gap = code.slice(previousEnd, piece.start)
        const newlines = preservedNewlines(gap)
        replacement += newlines.length > 0 ? newlines : " "
      }
      replacement += piece.text
      previousEnd = piece.end
    }
    replacement += trailingNewlines
    edits.push({
      start: stmtStart,
      end: stmtEnd,
      replacement
    })
  }

  const lastStatement = statements.at(-1)
  if (
    lastStatement !== undefined &&
    lastStatement.type === "ExpressionStatement" &&
    lastStatement.expression.type !== "AssignmentExpression" &&
    lastStatement.expression.type !== "UpdateExpression"
  ) {
    const expr = lastStatement.expression
    const stmtStart = lastStatement.start - offset
    const stmtEnd = lastStatement.end - offset
    const exprStart = expr.start - offset
    const exprEnd = expr.end - offset
    const leading = preservedNewlines(code.slice(stmtStart, exprStart))
    const trailing = preservedNewlines(code.slice(exprEnd, stmtEnd))
    edits.push({
      start: stmtStart,
      end: stmtEnd,
      replacement: `${leading}return (${code.slice(exprStart, exprEnd)})${trailing};`
    })
  }

  const transformedBody = applyEdits(code, edits)
  const header = hoisted.length === 0 ? "" : `${hoisted.join(" ")} `
  return {
    code: header.length === 0 ? transformedBody : `${header}${transformedBody}`
  }
}
