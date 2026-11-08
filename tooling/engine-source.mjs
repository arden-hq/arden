// Where the desktop gets the Arden engine packages (@arden-hq/*).
//
// The committed package.json names npm versions; Renovate bumps them after each
// engine release. While you change the engine and the app together, point the
// app at your local engine checkout instead:
//
//   just engine local   link every @arden-hq/* package to ../engine (run `just link` there first)
//   just engine npm     go back to the npm versions
//   just engine check   fail when a local link is in package.json or bun.lock (CI runs this)
//
// `local` saves the npm versions in .engine-local.json (ignored by git) and
// `npm` puts them back, so the switch never loses the version Renovate wrote.

import { execFileSync } from "node:child_process"
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import path from "node:path"

const root = path.resolve(import.meta.dirname, "..")
const manifestPath = path.join(root, "apps/desktop/package.json")
const lockPath = path.join(root, "bun.lock")
const savedPath = path.join(root, ".engine-local.json")
const SCOPE = "@arden-hq/"
const SECTIONS = ["dependencies", "devDependencies"]

const readJson = (file) => JSON.parse(readFileSync(file, "utf8"))
const writeJson = (file, value) => writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`)
const isLocal = (spec) => /^(link|file|portal):/.test(spec)

/** Every engine package the desktop names: [section, name, spec]. */
const enginePackages = (manifest) =>
  SECTIONS.flatMap((section) =>
    Object.entries(manifest[section] ?? {})
      .filter(([name]) => name.startsWith(SCOPE))
      .map(([name, spec]) => [section, name, spec])
  )

const install = () => execFileSync("bun", ["install"], { cwd: root, stdio: "inherit" })

const toLocal = () => {
  const manifest = readJson(manifestPath)
  const saved = existsSync(savedPath) ? readJson(savedPath) : {}
  for (const [section, name, spec] of enginePackages(manifest)) {
    if (!isLocal(spec)) saved[name] = spec
    manifest[section][name] = `link:${name}`
  }
  writeJson(savedPath, saved)
  writeJson(manifestPath, manifest)
  install()
  console.log("The desktop now uses your local engine. Run `just engine npm` before you commit.")
}

const toNpm = () => {
  const manifest = readJson(manifestPath)
  const linked = enginePackages(manifest).some(([, , spec]) => isLocal(spec))
  if (!linked && !existsSync(savedPath)) {
    console.log("Already on the npm versions.")
    return
  }
  const saved = existsSync(savedPath) ? readJson(savedPath) : {}
  const missing = enginePackages(manifest)
    .filter(([, name, spec]) => isLocal(spec) && saved[name] === undefined)
    .map(([, name]) => name)
  if (missing.length > 0) {
    console.error(`No saved npm version for ${missing.join(", ")}. Set it in apps/desktop/package.json.`)
    process.exit(1)
  }
  for (const [section, name, spec] of enginePackages(manifest))
    if (isLocal(spec)) manifest[section][name] = saved[name]
  writeJson(manifestPath, manifest)
  rmSync(savedPath, { force: true })
  install()
  console.log("The desktop now uses the npm versions of the engine.")
}

const check = () => {
  const linked = enginePackages(readJson(manifestPath))
    .filter(([, , spec]) => isLocal(spec))
    .map(([, name, spec]) => `${name} (${spec})`)
  // bun.lock records a linked package as "@arden-hq/x@link:…" (or file:/portal:).
  const lockLinked = /"@arden-hq\/[^"@]+@(link|file|portal):/.test(readFileSync(lockPath, "utf8"))
  if (linked.length === 0 && !lockLinked) return
  console.error(
    [
      "The desktop points at a local engine checkout:",
      ...linked.map((entry) => `  ${entry}`),
      ...(lockLinked ? ["  bun.lock holds a local engine link"] : []),
      "Run `just engine npm` and commit the npm versions."
    ].join("\n")
  )
  process.exit(1)
}

const modes = { local: toLocal, npm: toNpm, check }
const mode = modes[process.argv[2] ?? ""]
if (mode === undefined) {
  console.error("Usage: node tooling/engine-source.mjs local|npm|check")
  process.exit(1)
}
mode()
