import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { readJsonFileSync } from "./json-edge.mjs"

const root = path.resolve(import.meta.dirname, "..")
const stampPath = path.join(root, "node_modules/.cache/arden-install.json")

const lockHash = () =>
  createHash("sha256").update(readFileSync(path.join(root, "bun.lock"))).digest("hex")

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
  execFileSync("bun", ["install", "--frozen-lockfile"], { cwd: root, stdio: "inherit" })
  mkdirSync(path.dirname(stampPath), { recursive: true })
  writeFileSync(stampPath, JSON.stringify({ lock: lockHash() }))
}

if (import.meta.main) install()
