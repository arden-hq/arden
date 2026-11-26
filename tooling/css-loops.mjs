import { readFileSync, readdirSync } from "node:fs"
import { join, relative, resolve } from "node:path"
import { PUNCTUATION } from "./node-values.mjs"

const root = resolve(import.meta.dirname, "..")
const src = join(root, "apps/desktop/src")

const OWNER = "design/foundation.css"
const PREFIX = ':root[data-presented="false"] '

const walk = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    return entry.isDirectory() ? walk(path) : [path]
  })

const lineOf = (text, offset) => text.slice(0, offset).split("\n").length
const blank = (text) => text.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, " "))
const squash = (selector) => selector.replace(/\s+/g, " ").trim()

function parts(selector) {
  const out = []
  let depth = 0
  let start = 0
  for (let index = 0; index < selector.length; index += 1) {
    const char = selector[index]
    if (char === PUNCTUATION.openParen || char === PUNCTUATION.openBracket) depth += 1
    else if (char === PUNCTUATION.closeParen || char === PUNCTUATION.closeBracket) depth -= 1
    else if (char === PUNCTUATION.comma && depth === 0) {
      out.push(squash(selector.slice(start, index)))
      start = index + 1
    }
  }
  out.push(squash(selector.slice(start)))
  return out.filter(Boolean)
}

function* rules(text) {
  const stack = []
  let start = 0
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (char === PUNCTUATION.openBrace) {
      stack.push({ head: text.slice(start, index).trim(), at: index })
      start = index + 1
    } else if (char === PUNCTUATION.closeBrace) {
      const open = stack.pop()
      if (open && !open.head.startsWith("@")) {
        const inner = text.slice(open.at + 1, index)
        if (!inner.includes("{")) yield { selector: open.head, declarations: inner, offset: open.at }
      }
      start = index + 1
    } else if (char === PUNCTUATION.semicolon) start = index + 1
  }
}

const runsForever = (declarations) =>
  /(^|[;\s])animation\s*:[^;]*\binfinite\b/.test(declarations) ||
  /(^|[;\s])animation-iteration-count\s*:[^;]*\binfinite\b/.test(declarations)

const loops = new Map()
/** @type {Set<string> | undefined} */
let paused
const problems = []

for (const path of walk(src).filter((file) => file.endsWith(".css"))) {
  const rel = relative(src, path)
  const text = blank(readFileSync(path, "utf8"))
  for (const rule of rules(text)) {
    const selectors = parts(rule.selector)
    if (
      rel === OWNER &&
      selectors.every((selector) => selector.startsWith(PREFIX)) &&
      /animation-play-state\s*:\s*paused\s*!important/.test(rule.declarations)
    ) {
      if (paused) problems.push(`${rel}:${lineOf(text, rule.offset)}  a second pause rule: keep one`)
      paused = new Set(selectors.map((selector) => selector.slice(PREFIX.length)))
      continue
    }
    if (!runsForever(rule.declarations)) continue
    for (const selector of selectors) loops.set(selector, `${rel}:${lineOf(text, rule.offset)}`)
  }
}

if (!paused) problems.push(`${OWNER}: the pause rule (${PREFIX}… { animation-play-state: paused !important }) is missing`)
else {
  for (const [selector, at] of loops)
    if (!paused.has(selector))
      problems.push(`${at}  ${selector} runs an infinite animation: add it to the pause rule in ${OWNER}`)
  for (const selector of paused)
    if (!loops.has(selector))
      problems.push(`${OWNER}  the pause rule names ${selector}, which no longer runs an infinite animation: remove it`)
}

if (problems.length > 0) {
  console.error(`css:loops — endless motion the hidden-window pause does not cover:\n${problems.map((line) => `  ${line}`).join("\n")}`)
  process.exit(1)
}
console.log(`css:loops — all ${loops.size} infinite animations pause while the window is not shown`)
