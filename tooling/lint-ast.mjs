const scriptFile = /\.(?:js|mjs|cjs)$/

const typeTag = /^@(?:type|typedef|param|returns?|template|satisfies|import|property|prop|callback|overload|this|enum|extends|implements)\b/

const citesSource = /https?:\/\/(?!localhost|127\.0\.0\.1|\[::1\])\S+|\b[\w.-]+\/[\w.-]+#\d+\b|\bcrbug\s+\d+|\bRFC\s?\d+\b/

const licenseHeader = /^(?:\*\s*)?(?:@license|SPDX-License-Identifier:|Copyright\b)/

const formatterIgnore = /^(?:prettier|oxfmt)-ignore\b/

export const allowedComment = (comment, filename) => {
  const text = comment.value.trim()
  if (citesSource.test(text) || licenseHeader.test(text) || formatterIgnore.test(text)) return true
  if (/^(?:oxlint|eslint)-(?:disable|enable)\S*\s.*\s--\s+\S/.test(text)) return true
  if (/^@ts-expect-error\s+\S/.test(text)) return true
  if (
    comment.type === "Line" &&
    /^\/\s*<reference(?:\s+(?:types|path|lib|no-default-lib|preserve|resolution-mode)=(["'])[^"']*\1)+\s*\/>\s*$/.test(
      comment.value
    )
  )
    return true
  if (comment.type !== "Block" || !comment.value.startsWith("*") || !scriptFile.test(filename))
    return false
  const lines = comment.value
    .split("\n")
    .map((line) => line.replace(/^\s*\*?\s?/, "").trim())
    .filter((line) => line !== "")
  let depth = 0
  for (const line of lines) {
    if (depth === 0 && !typeTag.test(line)) return false
    depth += (line.match(/\{/g)?.length ?? 0) - (line.match(/\}/g)?.length ?? 0)
  }
  return lines.length > 0
}

export const unwrap = (node) =>
  [
    "TSAsExpression",
    "TSSatisfiesExpression",
    "TSNonNullExpression",
    "TSTypeAssertion",
    "ParenthesizedExpression"
  ].includes(node.type)
    ? unwrap(node.expression)
    : node

export const isStringLiteral = (wrapped) => {
  const node = unwrap(wrapped)
  return (
    (node.type === "Literal" && typeof node.value === "string" && node.value !== "") ||
    (node.type === "TemplateLiteral" &&
      node.expressions.length === 0 &&
      node.quasis[0].value.cooked !== "")
  )
}

export const timingCalls = new Set([
  "useEffect",
  "useLayoutEffect",
  "setTimeout",
  "setInterval",
  "requestAnimationFrame",
  "requestIdleCallback"
])

const timingHosts = new Set(["window", "globalThis", "self", "React"])

export const memberName = (member) => {
  if (!member.computed) return member.property.name
  const property = unwrap(member.property)
  return property.type === "Literal" && typeof property.value === "string"
    ? property.value
    : undefined
}

export const isTimingCall = (callee, aliases) =>
  (callee.type === "Identifier" && (timingCalls.has(callee.name) || aliases.has(callee.name))) ||
  (callee.type === "MemberExpression" &&
    callee.object.type === "Identifier" &&
    timingHosts.has(callee.object.name) &&
    timingCalls.has(memberName(callee)))

export const sources = "{js,jsx,mjs,cjs,ts,tsx,mts,cts}"

export const testFiles = [`**/{test,tests}/**/*.${sources}`, `**/*.test.${sources}`]

export const idName = /(^id$|Id$|_id$|^ref$|Ref$)/

const idLikeName = /(^id$|Id$|_id$|^ref$|Ref$|^key$|Key$|^index$|Index$)/

export const objectName = (node) => {
  const target = unwrap(node)
  if (target.type === "Identifier") return target.name
  if (target.type === "MemberExpression" && !target.computed) return target.property.name
  return undefined
}

const isNumberLiteral = (wrapped) => {
  const node = unwrap(wrapped)
  return node.type === "Literal" && typeof node.value === "number"
}

export const cutsToLength = (method, args) =>
  ["slice", "substring", "substr"].includes(method) &&
  args.length === 2 &&
  isNumberLiteral(args[0]) &&
  unwrap(args[0]).value === 0 &&
  isNumberLiteral(args[1])

export const cleansCharacters = (method, args) => {
  const pattern = args.length === 2 ? unwrap(args[0]) : undefined
  return (
    method === "replace" && pattern?.type === "Literal" && pattern.regex?.flags.includes("g") === true
  )
}

export const bundlerHooks = new Set(["transform", "load", "resolveId"])

export const idMethods = new Set([
  "startsWith",
  "endsWith",
  "split",
  "slice",
  "substring",
  "substr",
  "indexOf",
  "lastIndexOf",
  "match",
  "replace"
])

export const isMadeUpDefault = (node) => {
  const right = unwrap(node.right)
  const name = objectName(node.left)
  if (name === undefined || !idLikeName.test(name)) return false
  return (
    (right.type === "Literal" && (right.value === "" || right.value === 0)) ||
    (right.type === "TemplateLiteral" &&
      right.expressions.length === 0 &&
      right.quasis[0].value.cooked === "") ||
    (right.type === "UnaryExpression" &&
      right.operator === "-" &&
      right.argument.type === "Literal" &&
      right.argument.value === 1)
  )
}

export const isFunction = (node) =>
  node !== null && (node.type === "ArrowFunctionExpression" || node.type === "FunctionExpression")

export const testEscapes = new Set([
  "only",
  "skip",
  "todo",
  "skipIf",
  "runIf",
  "fails",
  "failing",
  "if"
])

const testNames = new Set(["it", "test", "describe", "suite", "bench"])

export const testRoot = (node) => {
  const target = unwrap(node)
  if (target.type === "Identifier") return testNames.has(target.name)
  if (target.type === "MemberExpression") return testRoot(target.object)
  if (target.type === "CallExpression") return testRoot(target.callee)
  return false
}

export const allowsUndefined = (node) => {
  const annotation = node.typeAnnotation?.typeAnnotation
  return (
    annotation?.type === "TSUnionType" &&
    annotation.types.some((member) => member.type === "TSUndefinedKeyword")
  )
}

export const optionalSchemas = new Set([
  "optional",
  "optionalKey",
  "optionalWith",
  "NullOr",
  "UndefinedOr"
])
