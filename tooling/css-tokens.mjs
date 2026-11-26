import { readFileSync, readdirSync } from "node:fs"
import { join, resolve } from "node:path"
import { reportAdhocValues, reportHandMadeCopies, reportLayoutBudgets, reportTokenReferences, selectorsOf, subjectOf } from "./css-audit.mjs"
import { checkOwners } from "./css-token-owner-checks.mjs"
import { checkComposerAndContent } from "./css-token-composer-checks.mjs"
import { checkReachAndRows } from "./css-token-reach-checks.mjs"
import { checkLateRules } from "./css-token-late-checks.mjs"

const root = resolve(import.meta.dirname, ".."), src = join(root, "apps/desktop/src")
const files = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    return entry.isDirectory() ? files(path) : [path]
  })

const all = files(src)
const css = all.filter((path) => path.endsWith(".css"))
const ts = all.filter((path) => /\.tsx?$/.test(path) && !/\.test\.tsx?$/.test(path))
const text = (path) => readFileSync(path, "utf8").replace(/\/\*[\s\S]*?\*\//g, "")
const lineOf = (body, index) => body.slice(0, index).split("\n").length
await reportTokenReferences({ css, ts, text, lineOf, src, root })
const forbidden = []
const selectorSubjects = (selector) => selectorsOf(selector).map((part) => subjectOf(part, { conditions: true }))
const context = { root, src, all, css, ts, text, lineOf, forbidden, selectorSubjects }
checkOwners(context)
checkComposerAndContent(context)
reportLayoutBudgets({ root, css, ts, text, forbidden })
checkReachAndRows(context)
reportHandMadeCopies({ root, ts, css, text, forbidden })
reportAdhocValues({ root, ts, css, text, forbidden })

for (const message of forbidden) console.error(message)
if (forbidden.length > 0) process.exitCode = 1
checkLateRules(context)
