import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { engineRoot, isLocalEngine } from "../apps/desktop/scripts/engine.mjs"
import { readJsonFileSync } from "./json-edge.mjs"

const PINNED_ENGINE = "pinned"


const root = path.resolve(import.meta.dirname, "..")
const stampPath = path.join(root, "node_modules/.cache/arden-install.json")
const LOCKFILES = ["bun.lock", "landing/bun.lock"]

const lockHash = () => {
  const hash = createHash("sha256")
  for (const file of LOCKFILES) hash.update(readFileSync(path.join(root, file)))
  return hash.digest("hex")
}

const pin = () => readFileSync(path.join(root, ".engine-pin"), "utf8").trim()

const engineHead = () => {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: engineRoot(),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"]
    }).trim()
  } catch {
    return undefined
  }
}

const savedLockHash = () => {
  try {
    return readJsonFileSync(stampPath).lock
  } catch {
    return undefined
  }
}

export const staleReason = () => {
  if (!existsSync(path.join(root, ".engine"))) return "no engine in .engine"
  if (!isLocalEngine() && engineHead() !== pin()) return ".engine-pin changed"
  if (savedLockHash() !== lockHash()) return "bun.lock changed"
  return undefined
}

export const install = (engine) => {
  const run = (cwd, command, ...args) => execFileSync(command, args, { cwd, stdio: "inherit" })
  if (engine === PINNED_ENGINE) run(root, process.execPath, "tooling/engine-source.mjs", "sync")
  run(root, "bun", "install", "--frozen-lockfile")
  run(path.join(root, "landing"), "bun", "install", "--frozen-lockfile")
  mkdirSync(path.dirname(stampPath), { recursive: true })
  writeFileSync(stampPath, JSON.stringify({ lock: lockHash() }))
}

export const engineInUse = () =>
  existsSync(path.join(root, ".engine")) && isLocalEngine() ? "local" : "pinned"

if (import.meta.main) install("pinned")
