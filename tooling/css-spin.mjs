import { readFileSync, readdirSync } from "node:fs"
import { join, relative, resolve } from "node:path"
import { PUNCTUATION } from "./node-values.mjs"

const root = resolve(import.meta.dirname, "..")
const src = join(root, "apps/desktop/src")

const OWNER = { file: "design/foundation.css", keyframes: "rail-ring-turn", selector: ".icon-spin" }

const IGNORES = new Map()

const walk = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    return entry.isDirectory() ? walk(path) : [path]
  })

const lineOf = (text, offset) => text.slice(0, offset).split("\n").length
const blank = (text) => text.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, " "))

function block(text, open) {
  let depth = 0
  for (let index = open; index < text.length; index += 1) {
    if (text[index] === PUNCTUATION.openBrace) depth += 1
    else if (text[index] === PUNCTUATION.closeBrace) {
      depth -= 1
      if (depth === 0) return text.slice(open + 1, index)
    }
  }
  return text.slice(open + 1)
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

const problems = []
const seen = new Set()
for (const path of walk(src).filter((file) => file.endsWith(".css"))) {
  const rel = relative(src, path)
  const text = blank(readFileSync(path, "utf8"))
  for (const match of text.matchAll(/@keyframes\s+([\w-]+)\s*\{/g)) {
    const name = match[1]
    const body = block(text, match.index + match[0].length - 1)
    if (!/\brotate\s*[(:]|\brotate[XYZ3d]*\(/.test(body)) continue
    const key = `${rel}::${name}`
    seen.add(key)
    if (rel === OWNER.file && name === OWNER.keyframes) continue
    if (IGNORES.has(key)) continue
    problems.push(
      `${rel}:${lineOf(text, match.index)}  @keyframes ${name} turns: use <Spinner> or an icon's spin prop (.icon-spin)`
    )
  }
  for (const rule of rules(text)) {
    if (!new RegExp(`animation(?:-name)?\\s*:[^;]*\\b${OWNER.keyframes}\\b`).test(rule.declarations)) continue
    if (rel === OWNER.file && rule.selector.trim() === OWNER.selector) continue
    problems.push(
      `${rel}:${lineOf(text, rule.offset)}  ${rule.selector.replace(/\s+/g, " ")} runs ${OWNER.keyframes}: use <Spinner> or an icon's spin prop (.icon-spin)`
    )
  }
}

for (const key of IGNORES.keys())
  if (!seen.has(key)) problems.push(`${key} is listed in IGNORES but no longer turns: remove it from tooling/css-spin.mjs`)

if (problems.length > 0) {
  console.error(`css:spin — a turning mark outside Spinner / .icon-spin:\n${problems.map((line) => `  ${line}`).join("\n")}`)
  process.exit(1)
}
console.log("css:spin — every turning mark is Spinner / .icon-spin")
