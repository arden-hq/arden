import { execFileSync, spawn, spawnSync } from "node:child_process"
import { availableParallelism } from "node:os"
import { resolve } from "node:path"
import { baselinedRules } from "./desktop-lint-plugin.mjs"
import { customRules } from "./engine-lint-plugin.mjs"

const root = resolve(import.meta.dirname, "..")
const oxlint = resolve(root, "node_modules/oxlint/bin/oxlint")
const rawArgs = process.argv.slice(2)
const onlyEngine = rawArgs.includes("--engine")
const onlyDesktop = rawArgs.includes("--desktop")
const args = rawArgs.filter((arg) => arg !== "--engine" && arg !== "--desktop")
const renderer = "apps/desktop/src"
const rendererShards = Math.max(1, Math.min(4, Math.floor(availableParallelism() / 2)))

const checkDirectives = (paths, blockedNames, message) => {
  const directiveLines = (() => {
    try {
      return execFileSync(
        "git",
        [
          "grep",
          "-nE",
          "(//|/\\*)[[:space:]]*(oxlint|eslint)-disable",
          "--",
          ...paths,
          ":(exclude)tooling/engine-lint-plugin.mjs",
          ":(exclude)tooling/desktop-lint-plugin.mjs",
          ":(exclude)tooling/lint.mjs"
        ],
        { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }
      )
        .split("\n")
        .filter((line) => line !== "")
    } catch {
      return []
    }
  })()
  const disabled = directiveLines.filter((line) => {
    const directive = line.match(/(?:\/\/|\/\*)\s*(?:oxlint|eslint)-disable(?:-next-line|-line)?(.*)$/)
    if (directive === null) return false
    const ruleList = directive[1].split(/\s--\s|\*\//)[0].trim()
    if (ruleList === "") return true
    return ruleList.split(/[\s,]+/).some((name) => blockedNames.has(name))
  })
  if (disabled.length > 0) {
    console.error(message)
    for (const line of disabled) console.error(`  ${line}`)
    process.exitCode = 1
  }
}

const runEngine = (extraArgs) => {
  const enforcedNames = new Set(customRules.map(({ rule }) => `arden/${rule}`))
  checkDirectives(
    ["libs", "apps/cli", "apps/server", "apps/relay", "benchmarks"],
    enforcedNames,
    "These lines switch off every rule, or an enforced arden/* rule. Name the rule you switch off, and fix enforced arden/* violations instead:"
  )
  const result = spawnSync(
    process.execPath,
    [oxlint, "--report-unused-disable-directives-severity=error", ...extraArgs],
    { cwd: root, env: { ...process.env, ARDEN_LINT_SCOPE: "engine" }, stdio: "inherit" }
  )
  process.exitCode = Math.max(process.exitCode ?? 0, result.status ?? 1)
}

const rendererFiles = () =>
  execFileSync(
    "git",
    [
      "ls-files",
      "-z",
      "--cached",
      "--others",
      "--exclude-standard",
      "--",
      ...["ts", "tsx", "js", "jsx", "mjs", "cjs", "mts", "cts"].map((extension) => `${renderer}/*.${extension}`)
    ],
    { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }
  )
    .split("\0")
    .filter((file) => file !== "")

const runDesktop = async (extraArgs) => {
  const baselinedNames = new Set(baselinedRules.map(({ rule }) => `arden/${rule}`))
  checkDirectives(
    ["apps/desktop"],
    baselinedNames,
    "These lines switch off every rule, or a rule that has a baseline. Name the rule you switch off, and never a baselined one: fix the case instead, old cases are already allowed:"
  )
  const hasTargets = extraArgs.some((arg) => !arg.startsWith("-"))
  const shards = hasTargets
    ? [extraArgs]
    : (() => {
        const files = rendererFiles()
        const split = Array.from({ length: rendererShards }, (_, shard) =>
          files.filter((_, index) => index % rendererShards === shard)
        ).filter((shard) => shard.length > 0)
        return [...split.map((shard) => [...extraArgs, ...shard]), [...extraArgs, "--ignore-pattern", `${renderer}/**`]]
      })()
  const lintShard = (shardArgs) =>
    new Promise((done) => {
      const child = spawn(
        process.execPath,
        [oxlint, "--report-unused-disable-directives-severity=error", ...shardArgs],
        { cwd: root, env: { ...process.env, ARDEN_LINT_SCOPE: "desktop" }, stdio: ["ignore", "pipe", "pipe"] }
      )
      let output = ""
      child.stdout.on("data", (chunk) => (output += chunk))
      child.stderr.on("data", (chunk) => (output += chunk))
      child.on("close", (code) => done({ code, output }))
    })
  const results = await Promise.all(shards.map(lintShard))
  for (const { output } of results) process.stdout.write(output)
  process.exitCode = Math.max(process.exitCode ?? 0, ...results.map(({ code }) => code ?? 1))
}

const isDesktopTarget = (target) => target.startsWith("apps/desktop") || target.startsWith("docs/vault")
const flags = args.filter((arg) => arg.startsWith("-"))
const targets = args.filter((arg) => !arg.startsWith("-"))

if (onlyEngine) {
  runEngine(args)
} else if (onlyDesktop) {
  await runDesktop(args)
} else if (targets.length > 0) {
  const desktopTargets = targets.filter(isDesktopTarget)
  const engineTargets = targets.filter((target) => !isDesktopTarget(target))
  if (engineTargets.length > 0) runEngine([...flags, ...engineTargets])
  if (desktopTargets.length > 0) await runDesktop([...flags, ...desktopTargets])
} else {
  runEngine(args)
  await runDesktop(args)
}
