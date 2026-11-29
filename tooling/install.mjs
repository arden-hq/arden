import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { readJsonFileSync } from "./json-edge.mjs"

const root = path.resolve(import.meta.dirname, "..")
const stampPath = path.join(root, "node_modules/.cache/arden-install.json")
const LOCKFILES = ["bun.lock", "landing/bun.lock"]

const lockHash = () => {
  const hash = createHash("sha256")
  for (const file of LOCKFILES) hash.update(readFileSync(path.join(root, file)))
  return hash.digest("hex")
}

const savedLockHash = () => {
  try {
    return readJsonFileSync(stampPath).lock
  } catch {
    return undefined
  }
}

export const staleReason = () => {
  if (savedLockHash() !== lockHash()) return "bun.lock changed"
  return undefined
}

export const install = () => {
  const run = (cwd, command, ...args) => execFileSync(command, args, { cwd, stdio: "inherit" })
  run(root, "bun", "install", "--frozen-lockfile")
  run(path.join(root, "landing"), "bun", "install", "--frozen-lockfile")
  mkdirSync(path.dirname(stampPath), { recursive: true })
  writeFileSync(stampPath, JSON.stringify({ lock: lockHash() }))
}

if (import.meta.main) install()
