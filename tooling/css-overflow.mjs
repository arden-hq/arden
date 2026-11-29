import { readFileSync } from "node:fs"
import { join, resolve } from "node:path"

const src = resolve(import.meta.dirname, "../apps/desktop/src")

const KEPT = [
  {
    file: "design/reset.css",
    selector: "*",
    declaration: "grid-auto-columns: minmax(0, auto)",
    reason: "a grid with no column sizes would grow to its widest child and run past its card"
  },
  {
    file: "design/foundation.css",
    selector: ".arden-tooltip",
    declaration: "overflow-wrap: anywhere",
    reason: "a long path in a tooltip would run past its edge"
  }
]

const rule = (text, selector) => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  return text.match(new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`))?.[1]
}

const problems = KEPT.filter(({ file, selector, declaration }) => {
  const body = rule(readFileSync(join(src, file), "utf8"), selector)
  return !body?.replace(/\s+/g, " ").includes(`${declaration};`)
})

for (const { file, selector, declaration, reason } of problems)
  console.error(`${file} ${selector} must keep "${declaration}": without it ${reason}.`)
if (problems.length > 0) process.exit(1)
console.log(`css-overflow: ${KEPT.length} rules hold.`)
