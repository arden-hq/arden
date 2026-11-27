import { readFileSync, readdirSync } from "node:fs"
import { join, resolve } from "node:path"
import { reportAdhocValues, reportDesignTokenSafety, reportTokenReferences } from "./css-audit.mjs"

const root = resolve(import.meta.dirname, "..")
const src = join(root, "apps/desktop/src")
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
reportAdhocValues({ root, ts, css, text, forbidden })
reportDesignTokenSafety({ root, src, css, ts, text, lineOf, forbidden })

for (const message of forbidden) console.error(message)
if (forbidden.length > 0) process.exitCode = 1
