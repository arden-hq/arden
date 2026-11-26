// oxlint runs JS plugin rules (the React Compiler rules and `arden/*`) on one
// thread per process, so the renderer files are split across processes. More
// than one process per two cores was slower: each also runs the native rules
// on every core.
import { execFileSync, spawn } from "node:child_process"
import { availableParallelism } from "node:os"
import { resolve } from "node:path"
import { baselinedRules } from "./lint-plugin.mjs"

const root = resolve(import.meta.dirname, "..")
const oxlint = resolve(root, "node_modules/oxlint/bin/oxlint")
const args = process.argv.slice(2)
const renderer = "apps/desktop/src"
const rendererShards = Math.max(1, Math.min(4, Math.floor(availableParallelism() / 2)))

const rendererFiles = () =>
  execFileSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...["ts", "tsx", "js", "jsx", "mjs", "cjs", "mts", "cts"].map((extension) => `${renderer}/*.${extension}`)],
    { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }
  )
    .split("\0")
    .filter((path) => path !== "")

const wholeRepo = () => {
  const files = rendererFiles()
  const shards = Array.from({ length: rendererShards }, (_, shard) =>
    files.filter((_, index) => index % rendererShards === shard)
  ).filter((shard) => shard.length > 0)
  return [...shards.map((shard) => [...args, ...shard]), [...args, "--ignore-pattern", `${renderer}/**`]]
}

const shards = args.some((arg) => !arg.startsWith("-")) ? [args] : wholeRepo()

const lint = (shardArgs) =>
  new Promise((done) => {
    const child = spawn(
      process.execPath,
      [oxlint, "--report-unused-disable-directives-severity=error", ...shardArgs],
      { cwd: root, stdio: ["ignore", "pipe", "pipe"] }
    )
    let output = ""
    child.stdout.on("data", (chunk) => (output += chunk))
    child.stderr.on("data", (chunk) => (output += chunk))
    child.on("close", (code) => done({ code, output }))
  })


const directiveLines = (() => {
  try {
    return execFileSync("git", ["grep", "-nE", "(//|/\\*)[[:space:]]*(oxlint|eslint)-disable", "--", ":(exclude)tooling/lint-plugin.mjs", ":(exclude)tooling/lint.mjs"], {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024
    })
      .split("\n")
      .filter((line) => line !== "")
  } catch {
    return []
  }
})()
const baselinedNames = new Set(baselinedRules.map(({ rule }) => `arden/${rule}`))
const disabledBaselined = directiveLines.filter((line) => {
  const directive = line.match(/(?:\/\/|\/\*)\s*(?:oxlint|eslint)-disable(?:-next-line|-line)?(.*)$/)
  if (directive === null) return false
  const ruleList = directive[1].split(/\s--\s|\*\//)[0].trim()
  if (ruleList === "") return true
  return ruleList.split(/[\s,]+/).some((name) => baselinedNames.has(name))
})
if (disabledBaselined.length > 0) {
  console.error("These lines switch off every rule, or a rule that has a baseline. Name the rule you switch off, and never a baselined one: fix the case instead, old cases are already allowed:")
  for (const line of disabledBaselined) console.error(`  ${line}`)
  process.exitCode = 1
}

const results = await Promise.all(shards.map(lint))
for (const { output } of results) process.stdout.write(output)
process.exitCode = Math.max(process.exitCode ?? 0, ...results.map(({ code }) => code ?? 1))
