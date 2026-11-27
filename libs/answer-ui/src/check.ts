import { formatBytes } from "@arden-hq/std/count"
import { isRecord } from "@arden-hq/std/json"
import type { ASTNode, ElementNode, ParseResult } from "@openuidev/lang-core"
import { isAstNode, walkElements } from "./ast.js"
import { ANSWER_UI_MAX_BYTES } from "./fence.js"
import { FORMULA_READ_KIND, missingVariables, readFormula } from "./formula.js"
import { COMPONENT_NAME } from "./parts.js"
import { BLOCK_READ_KIND, readBlock, ROOT_STATEMENT, type Statement } from "./read.js"
import {
  readToolResult,
  TOOL_RESULT_QUERY,
  TOOL_RESULT_STATUS,
  TOOL_RESULT_VALUE_MISS,
  toolResultMissText
} from "./tool-result.js"

export interface BlockIssue {
  readonly line: number | undefined
  readonly message: string
}

export interface CheckOptions {
  readonly now?: () => number
  readonly toolResult?: (callId: string) => string | undefined
}

const MAX_TREE_BYTES = 256 * 1024
const MAX_PARSE_MS = 1000
const QUERY_SHAPE = `write \`Query("${TOOL_RESULT_QUERY}", {call: "<tool call id>", path: "<field.path>"}, <default>)\``

export function checkAnswerBlock(
  source: string,
  { now = Date.now, toolResult }: CheckOptions = {}
): ReadonlyArray<BlockIssue> {
  const started = now()
  const read = readBlock(source)
  switch (read.kind) {
    case BLOCK_READ_KIND.tooLarge:
      return [
        {
          line: undefined,
          message: `The block is over ${formatBytes(ANSWER_UI_MAX_BYTES)} and is shown as code. Split it or show less.`
        }
      ]
    case BLOCK_READ_KIND.unreadable:
      return [{ line: undefined, message: "The block could not be read. Rewrite it more simply." }]
    case BLOCK_READ_KIND.expands:
      return [
        {
          line: undefined,
          message:
            "References expand too far: statements that each reuse another one several times multiply. Compute values once and reuse fewer references."
        }
      ]
    case BLOCK_READ_KIND.parsed:
      break
  }
  const { parsed, statements } = read
  if (now() - started > MAX_PARSE_MS || JSON.stringify(parsed.root ?? null).length > MAX_TREE_BYTES)
    return [{ line: undefined, message: "The block is too large to draw. Show less in it." }]
  const lineOf = (name: string | undefined) =>
    name === undefined ? undefined : statements.find((statement) => statement.name === name)?.line
  return [
    ...(parsed.root === null
      ? [{ line: undefined, message: "The block has no `root = Stack([...])` line." }]
      : []),
    ...parsed.meta.errors.map((error) => ({
      line: lineOf(error.statementId),
      message: error.message
    })),
    ...parsed.meta.unresolved.map((name) => ({
      line: undefined,
      message: `\`${name}\` is used but never defined, so it draws nothing.`
    })),
    ...statements
      .filter((statement) => statement.computed)
      .map(({ name, line }) => ({
        line,
        message: `\`${name}\` is state set from an expression. State starts as a literal; write a derived value as a plain statement (\`${name.slice(1)} = …\`) instead.`
      })),
    ...usedBeforeDeclared(statements).map(({ statement, state }) => ({
      line: statement.line,
      message: `\`${statement.name}\` uses \`${state}\` before \`${state} = …\` is declared. Put every $state line first, right after root.`
    })),
    ...parsed.mutationStatements.map((mutation) => ({
      line: lineOf(mutation.statementId),
      message: `\`${mutation.statementId}\` is a Mutation. A block never changes anything; use a Button whose text asks for the change instead.`
    })),
    ...formulaIssues(parsed.root).map(({ statementId, message }) => ({
      line: lineOf(statementId),
      message
    })),
    ...parsed.queryStatements.flatMap((query) =>
      queryIssues(query, toolResult).map((message) => ({
        line: lineOf(query.statementId),
        message: `\`${query.statementId}\`: ${message}`
      }))
    )
  ]
}

function formulaIssues(
  root: ElementNode | null
): ReadonlyArray<{ readonly statementId: string | undefined; readonly message: string }> {
  const issues: Array<{ readonly statementId: string | undefined; readonly message: string }> = []
  walkElements(root, (el, at) => {
    const report = (message: string) => issues.push({ statementId: at, message })
    if (el.typeName === COMPONENT_NAME.Formula) {
      const label = typeof el.props["label"] === "string" ? el.props["label"] : "Formula"
      const problem = formulaProblem(el.props["fn"], el.props["vars"], [])
      if (problem !== undefined) report(`Formula "${label}": ${problem}`)
      return false
    }
    if (el.typeName === COMPONENT_NAME.Plot) {
      const spec = el.props["spec"]
      if (!isRecord(spec)) return false
      const x = spec["x"]
      if (isRecord(x) && typeof x["from"] === "number" && typeof x["to"] === "number")
        if (!(x["to"] > x["from"])) report("Plot: x.to must be larger than x.from.")
      if (Array.isArray(spec["series"])) {
        spec["series"].forEach((line, index) => {
          if (!isRecord(line)) return
          const name = typeof line["name"] === "string" ? line["name"] : `series ${index + 1}`
          const problem = formulaProblem(line["fn"], line["vars"], ["x"])
          if (problem !== undefined) report(`Plot series "${name}": ${problem}`)
        })
      }
      return false
    }
    return undefined
  })
  return issues
}

function formulaProblem(fn: unknown, vars: unknown, given: readonly string[]): string | undefined {
  if (isAstNode(fn)) return undefined
  if (typeof fn !== "string") return 'fn must be a string, such as "m * (1 + r)^x".'
  const read = readFormula(fn)
  if (read.kind === FORMULA_READ_KIND.invalid) return `${read.reason}.`
  if (vars !== undefined && !isRecord(vars)) return undefined
  const missing = missingVariables(read.formula, [...given, ...Object.keys(vars ?? {})])
  if (missing.length === 0) return undefined
  const names = missing.map((name) => `\`${name}\``).join(", ")
  return `${names} ${missing.length === 1 ? "is" : "are"} not in vars; add ${missing.length === 1 ? "it" : "them"} to vars (a number or a $variable).`
}

function queryIssues(
  query: ParseResult["queryStatements"][number],
  toolResult: CheckOptions["toolResult"]
): ReadonlyArray<string> {
  const tool = literalString(query.toolAST)
  if (tool !== TOOL_RESULT_QUERY)
    return [
      `a block reads only tool results already in this chat; it cannot call ${tool === undefined ? "a tool" : `\`${tool}\``}. Call the tool yourself first, then ${QUERY_SHAPE}.`
    ]
  const args = queryArgs(query.argsAST)
  if (args === undefined) return [`the call id and path must be plain strings: ${QUERY_SHAPE}.`]
  const issues =
    query.refreshAST === null ? [] : ["a tool result never changes; drop the refresh interval."]
  if (toolResult === undefined) return issues
  const result = toolResult(args.call)
  if (result === undefined)
    return [...issues, `${toolResultMissText(TOOL_RESULT_VALUE_MISS.noCall)} (\`${args.call}\`).`]
  const read = readToolResult(result, args.path)
  return read.status === TOOL_RESULT_STATUS.value
    ? issues
    : [...issues, `${toolResultMissText(read.reason)} (\`${args.path}\`).`]
}

const literalString = (node: ASTNode | null | undefined): string | undefined =>
  node?.k === "Str" ? node.v : undefined

function queryArgs(
  node: ASTNode | null
): { readonly call: string; readonly path: string } | undefined {
  if (node?.k !== "Obj") return undefined
  const fields = new Map(node.entries)
  if (![...fields.keys()].every((key) => key === "call" || key === "path")) return undefined
  const call = literalString(fields.get("call"))
  const path = fields.has("path") ? literalString(fields.get("path")) : ""
  return call === undefined || call.length === 0 || path === undefined ? undefined : { call, path }
}

function usedBeforeDeclared(
  statements: ReadonlyArray<Statement>
): ReadonlyArray<{ readonly statement: Statement; readonly state: string }> {
  return statements.flatMap((statement, index) =>
    statement.isState || statement.name === ROOT_STATEMENT
      ? []
      : [...new Set(statement.states)].flatMap((state) => {
          const declared = statements.findIndex((other) => other.name === state)
          return declared > index ? [{ statement, state }] : []
        })
  )
}
