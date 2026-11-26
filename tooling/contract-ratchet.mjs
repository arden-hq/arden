import { execFileSync } from "node:child_process"
import { readFileSync, rmSync, writeFileSync } from "node:fs"
import { relative, resolve } from "node:path"
import { baselinedContracts, contractBaselinePath } from "../apps/desktop/lint.contracts.mjs"
import { baselinedOverrides, baselinedRules } from "./lint-plugin.mjs"
import { parseJson, readJsonFileSync } from "./json-edge.mjs"

const SOURCE_CONTRACTS_RULE = "arden/source-contracts"


const root = resolve(import.meta.dirname, "..")
const desktop = resolve(root, "apps/desktop")
const seed = process.argv.includes("--seed")

const configFor = (rule) => {
  const config = resolve(root, `.oxlintrc.ratchet-${process.pid}.json`)
  writeFileSync(
    config,
    JSON.stringify({
      categories: { correctness: "off" },
      plugins: [],
      jsPlugins: [resolve(root, "tooling/lint-plugin.mjs")],
      ignorePatterns: ["landing/**", "apps/desktop/demo/**"],
      ...(rule === SOURCE_CONTRACTS_RULE
        ? { rules: { [rule]: "error" } }
        : { overrides: baselinedOverrides.filter((override) => Object.hasOwn(override.rules, rule)) })
    })
  )
  return config
}

const run = (rule, paths) => {
  const config = configFor(rule)
  try {
    return execFileSync(
      process.execPath,
      [
        resolve(root, "node_modules/oxlint/bin/oxlint"),
        "-c",
        config,
        "-f",
        "json",
        ...paths
      ],
      { cwd: root, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, env: { ...process.env, ARDEN_CONTRACT_COUNT: "1" } }
    )
  } catch (error) {
    if (typeof error.stdout === "string" && error.stdout.startsWith("{")) return error.stdout
    throw error
  } finally {
    rmSync(config, { force: true })
  }
}

const scan = (rule, paths) => {
  const report = parseJson(run(rule, paths))
  if (report.number_of_files === 0) throw new Error(`ratchet: oxlint read no files for ${rule}; no baseline was written.`)
  for (const diagnostic of report.diagnostics)
    if (diagnostic.code !== rule.replace(/^arden\/(.*)$/, "arden($1)"))
      throw new Error(`ratchet: ${diagnostic.filename}: ${diagnostic.message}. Fix it, then run the ratchet again; no baseline was written.`)
  return report.diagnostics
}

const counts = Object.fromEntries(baselinedContracts.map(({ baseline }) => [baseline, {}]))
for (const diagnostic of scan("arden/source-contracts", ["apps/desktop"])) {
  const row = baselinedContracts.find(({ message }) => diagnostic.message === message)
  if (row === undefined) continue
  const file = relative(desktop, resolve(root, diagnostic.filename))
  counts[row.baseline][file] = (counts[row.baseline][file] ?? 0) + 1
}

const baseline = readJsonFileSync(contractBaselinePath)
const next = {}
for (const [name, was] of Object.entries(baseline)) {
  const now = counts[name] ?? {}
  if (was === null && !seed) {
    next[name] = null
    continue
  }
  const kept =
    was === null
      ? Object.entries(now)
      : Object.entries(was).map(([file, count]) => [file, Math.min(count, now[file] ?? 0)])
  next[name] = Object.fromEntries(kept.filter(([, count]) => count > 0).sort(([a], [b]) => a.localeCompare(b)))
}

const results = baselinedRules.map(({ rule, baseline: path }) => {
  const now = {}
  for (const diagnostic of scan(`arden/${rule}`, ["."])) {
    const name = relative(root, resolve(root, diagnostic.filename))
    now[name] = (now[name] ?? 0) + 1
  }
  const was = readJsonFileSync(resolve(root, path))
  const kept = (seed ? Object.entries(now) : Object.entries(was).map(([name, count]) => [name, Math.min(count, now[name] ?? 0)]))
    .filter(([, count]) => count > 0)
    .sort(([a], [b]) => a.localeCompare(b))
  return { rule, path, kept }
})

writeFileSync(contractBaselinePath, `${JSON.stringify(next, null, 2)}\n`)
for (const [name, files] of Object.entries(next)) {
  if (files === null) continue
  const total = Object.values(files).reduce((sum, count) => sum + count, 0)
  console.log(`contracts: ${name} ${total} in ${Object.keys(files).length} files`)
}
for (const { rule, path, kept } of results) {
  writeFileSync(resolve(root, path), `${JSON.stringify(Object.fromEntries(kept), null, 2)}\n`)
  console.log(`${rule}: ${kept.reduce((sum, [, count]) => sum + count, 0)} in ${kept.length} files`)
}
