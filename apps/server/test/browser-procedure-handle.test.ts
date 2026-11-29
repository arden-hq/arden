import { describe, expect, it } from "vitest"

import { findProcedure, procedureHandle } from "../src/browser/procedures/service.js"

describe("browser procedure handle", () => {
  it("names a saved procedure by its name and a short suffix, never its id", () => {
    const id = "3f9a1c2e-8b7d-4e6f-9a1b-2c3d4e5f6a7b"
    const handle = procedureHandle({ id, name: "Search the catalog" })
    expect(handle).toMatch(/^search-the-catalog~[0-9a-z]{6}$/u)
    expect(handle).not.toContain(id)
    expect(procedureHandle({ id, name: "Search the catalog" })).toBe(handle)
  })

  it("finds a procedure by its handle and refuses its stored id", () => {
    const id = "bp-3f9a1c2e-8b7d-4e6f-9a1b-2c3d4e5f6a7b"
    const candidates = [{ id, spec: { name: "Search the catalog" } }]
    expect(findProcedure(candidates, procedureHandle({ id, name: "Search the catalog" }))).toBe(
      candidates[0]
    )
    expect(findProcedure(candidates, id)).toBeUndefined()
    expect(findProcedure(candidates, null)).toBeUndefined()
  })
})
