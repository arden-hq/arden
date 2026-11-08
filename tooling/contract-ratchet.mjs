import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { relative, resolve } from "node:path"
import { baselinedContracts, contractBaselinePath } from "../apps/desktop/lint.contracts.mjs"

const root = resolve(import.meta.dirname, "..")
const desktop = resolve(root, "apps/desktop")
const seed = process.argv.includes("--seed")

const config = resolve(mkdtempSync(resolve(tmpdir(), "contract-ratchet-")), "oxlintrc.json")
writeFileSync(
  config,
  JSON.stringify({
    jsPlugins: [resolve(root, "tooling/lint-plugin.mjs")],
    rules: { "arden/source-contracts": "error" }
  })
)

const run = () => {
  try {
    return execFileSync(
      process.execPath,
      [
        resolve(root, "node_modules/oxlint/bin/oxlint"),
        "-c",
        config,
        "-f",
        "json",
        "apps/desktop/src/features",
        "apps/desktop/src/app"
      ],
      { cwd: root, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, env: { ...process.env, ARDEN_CONTRACT_COUNT: "1" } }
    )
  } catch (error) {
    // oxlint exits 1 when it reports anything; the report is still on stdout.
    if (typeof error.stdout === "string" && error.stdout.startsWith("{")) return error.stdout
    throw error
  }
}

const counts = Object.fromEntries(baselinedContracts.map(({ baseline }) => [baseline, {}]))
for (const diagnostic of JSON.parse(run()).diagnostics) {
  if (diagnostic.code !== "arden(source-contracts)") continue
  const row = baselinedContracts.find(({ message }) => diagnostic.message === message)
  if (row === undefined) continue
  const file = relative(desktop, resolve(root, diagnostic.filename))
  counts[row.baseline][file] = (counts[row.baseline][file] ?? 0) + 1
}

const baseline = JSON.parse(readFileSync(contractBaselinePath, "utf8"))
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
writeFileSync(contractBaselinePath, `${JSON.stringify(next, null, 2)}\n`)
for (const [name, files] of Object.entries(next)) {
  if (files === null) continue
  const total = Object.values(files).reduce((sum, count) => sum + count, 0)
  console.log(`contracts: ${name} ${total} in ${Object.keys(files).length} files`)
}
