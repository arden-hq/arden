import { spawnSync } from "node:child_process"
import { mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { afterEach, describe, expect, it } from "vitest"

import { databaseSchema } from "../src/persistence/schema/database.js"
import { searchSchemaSection } from "../src/persistence/schema/search.js"

const script = join(import.meta.dirname, "..", "scripts", "storage-maintenance.mjs")
const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

const dataRoot = (): string => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "arden-storage-maintenance-")))
  roots.push(root)
  const database = new DatabaseSync(join(root, "arden.db"))
  try {
    for (const statement of databaseSchema.statements) database.exec(statement)
    database.prepare("ATTACH DATABASE ? AS search").run(join(root, "search.sqlite"))
    for (const statement of searchSchemaSection.statements) database.exec(statement)
    database.exec(`PRAGMA search.user_version = ${String(searchSchemaSection.version)}`)
  } finally {
    database.close()
  }
  return root
}

const run = (...args: ReadonlyArray<string>) =>
  spawnSync("node", [script, ...args], { encoding: "utf8" })

describe("storage maintenance script", () => {
  it("checks and rebuilds a current data root", () => {
    const root = dataRoot()
    const expected = {
      status: "ok",
      operational: {
        messages: 0,
        indexed: 0,
        schemaObjects: expect.any(Number)
      },
      search: { version: searchSchemaSection.version }
    }
    for (const command of [
      ["storage", "check"],
      ["search", "rebuild"]
    ]) {
      const result = run(...command, "--data-root", root, "--confirm-stopped")
      expect({ status: result.status, stderr: result.stderr }).toEqual({ status: 0, stderr: "" })
      expect(JSON.parse(result.stdout)).toEqual(expected)
    }
  })
})
