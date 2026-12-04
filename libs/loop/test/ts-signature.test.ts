import { describe, expect, it } from "vitest"

import { renderJsonSchemaToTs, renderToolSignature } from "../src/index.js"

const utf8Bytes = (text: string): number => new TextEncoder().encode(text).length

describe("renderJsonSchemaToTs", () => {
  it("renders primitives, boolean schemas, nullable, enum, and const without redundant types", () => {
    expect(renderJsonSchemaToTs({ type: "string" })).toBe("string")
    expect(renderJsonSchemaToTs({ type: "number" })).toBe("number")
    expect(renderJsonSchemaToTs({ type: "integer" })).toBe("number")
    expect(renderJsonSchemaToTs({ type: "boolean" })).toBe("boolean")
    expect(renderJsonSchemaToTs({ type: "null" })).toBe("null")
    expect(renderJsonSchemaToTs(true)).toBe("unknown")
    expect(renderJsonSchemaToTs(false)).toBe("never")
    expect(renderJsonSchemaToTs(undefined)).toBe("unknown")
    expect(renderJsonSchemaToTs({ type: ["string", "null"] })).toBe("string | null")
    expect(renderJsonSchemaToTs({ type: "string", nullable: true })).toBe("string | null")
    expect(renderJsonSchemaToTs({ type: "string", enum: ["open", "closed"] })).toBe(
      '"open" | "closed"'
    )
    expect(renderJsonSchemaToTs({ enum: [] })).toBe("never")
    expect(renderJsonSchemaToTs({ type: "string", const: "fixed" })).toBe('"fixed"')
    expect(renderJsonSchemaToTs({ const: { ok: true, items: [1, "two"] } })).toBe(
      '{ ok: true; items: [1, "two"] }'
    )
  })

  it("renders objects with required/optional keys, quoted keys, and additionalProperties", () => {
    expect(
      renderJsonSchemaToTs({
        type: "object",
        properties: {
          channel: { type: "string" },
          "thread-ts": { type: "string" },
          urgent: { type: "boolean" }
        },
        required: ["channel"]
      })
    ).toBe('{ channel: string; "thread-ts"?: string; urgent?: boolean }')

    expect(
      renderJsonSchemaToTs({
        type: "object",
        properties: { id: { type: "string" } },
        required: ["id"],
        additionalProperties: { type: "number" }
      })
    ).toBe("{ id: string; [key: string]: number }")

    expect(
      renderJsonSchemaToTs({ type: "object", properties: {}, additionalProperties: false })
    ).toBe("{}")
    expect(renderJsonSchemaToTs({ type: "object" })).toBe("Record<string, unknown>")
    expect(
      renderJsonSchemaToTs({ type: "object", additionalProperties: { type: "boolean" } })
    ).toBe("Record<string, boolean>")
  })

  it("renders homogeneous arrays, top-level union arrays with Array<...>, and tuples", () => {
    expect(renderJsonSchemaToTs({ type: "array", items: { type: "string" } })).toBe("string[]")
    expect(
      renderJsonSchemaToTs({
        type: "array",
        items: { anyOf: [{ type: "string" }, { type: "number" }] }
      })
    ).toBe("Array<string | number>")
    expect(
      renderJsonSchemaToTs({
        type: "array",
        items: {
          allOf: [
            { type: "object", properties: { a: { type: "string" } }, required: ["a"] },
            { type: "object", properties: { b: { type: "number" } }, required: ["b"] }
          ]
        }
      })
    ).toBe("Array<{ a: string } & { b: number }>")
    expect(
      renderJsonSchemaToTs({
        type: "array",
        prefixItems: [{ type: "string" }, { type: "number" }],
        items: false
      })
    ).toBe("[string, number]")
    expect(
      renderJsonSchemaToTs({
        type: "array",
        prefixItems: [{ type: "string" }],
        items: { anyOf: [{ type: "number" }, { type: "boolean" }] }
      })
    ).toBe("[string, ...Array<number | boolean>]")
    expect(
      renderJsonSchemaToTs({
        type: "array",
        items: [{ type: "boolean" }, { type: "string" }],
        additionalItems: { type: "number" }
      })
    ).toBe("[boolean, string, ...number[]]")
  })

  it("renders anyOf, oneOf, and allOf with proper operator precedence", () => {
    expect(
      renderJsonSchemaToTs({
        allOf: [
          { oneOf: [{ type: "string" }, { type: "number" }] },
          { type: "object", properties: { tag: { const: "x" } }, required: ["tag"] }
        ]
      })
    ).toBe('(string | number) & { tag: "x" }')

    expect(
      renderJsonSchemaToTs({
        anyOf: [
          {
            allOf: [
              { type: "object", properties: { a: { type: "string" } }, required: ["a"] },
              { type: "object", properties: { b: { type: "number" } }, required: ["b"] }
            ]
          },
          { type: "null" }
        ]
      })
    ).toBe("({ a: string } & { b: number }) | null")
  })

  it("resolves local $ref pointers and guards recursive cycles and total expansion count", () => {
    const escapedRefSchema = {
      $defs: {
        "a/b~c": { type: "object", properties: { name: { type: "string" } }, required: ["name"] }
      },
      type: "object",
      properties: {
        item: { $ref: "#/$defs/a~1b~0c" }
      },
      required: ["item"]
    }
    expect(renderJsonSchemaToTs(escapedRefSchema)).toBe("{ item: { name: string } }")

    const recursiveSchema = {
      $defs: {
        Node: {
          type: "object",
          properties: {
            id: { type: "string" },
            next: { $ref: "#/$defs/Node" }
          },
          required: ["id"]
        }
      },
      $ref: "#/$defs/Node"
    }
    expect(renderJsonSchemaToTs(recursiveSchema)).toBe(
      "{ id: string; next?: { id: string; next?: unknown } }"
    )

    const fanOutProperties: Record<string, unknown> = {}
    for (let i = 0; i < 40; i += 1) {
      fanOutProperties[`f${i}`] = { $ref: "#/$defs/Leaf" }
    }
    const fanOutRendered = renderJsonSchemaToTs({
      $defs: { Leaf: { type: "string" } },
      type: "object",
      properties: fanOutProperties
    })
    expect(fanOutRendered).toContain("f0?: string")
    expect(fanOutRendered).toContain("f31?: string")
    expect(fanOutRendered).toContain("f32?: unknown")
    expect(fanOutRendered).toContain("f39?: unknown")

    expect(renderJsonSchemaToTs({ $ref: "https://example.com/external.json" })).toBe("unknown")
    expect(renderJsonSchemaToTs({ $ref: "#/$defs/Missing" })).toBe("unknown")
  })

  it("enforces maxBytes budget and degrades cleanly to valid TypeScript or unknown", () => {
    const largeProperties: Record<string, unknown> = {}
    for (let i = 0; i < 400; i += 1) {
      largeProperties[`field_${String(i).padStart(3, "0")}`] = { type: "string" }
    }
    const largeSchema = { type: "object", properties: largeProperties }

    const defaultRendered = renderJsonSchemaToTs(largeSchema)
    expect(utf8Bytes(defaultRendered)).toBeLessThanOrEqual(8_000)
    expect(defaultRendered.endsWith("[key: string]: unknown }")).toBe(true)

    const tightRendered = renderJsonSchemaToTs(largeSchema, { maxBytes: 80 })
    expect(utf8Bytes(tightRendered)).toBeLessThanOrEqual(80)
    expect(tightRendered.startsWith("{ field_000?: string")).toBe(true)
    expect(tightRendered.endsWith("[key: string]: unknown }")).toBe(true)

    expect(renderJsonSchemaToTs(largeSchema, { maxBytes: 12 })).toBe("unknown")
  })
})

describe("renderToolSignature", () => {
  it("renders required, optional, empty, and typed-output tool signatures", () => {
    expect(
      renderToolSignature({
        name: "slack_send",
        parameters: {
          type: "object",
          properties: {
            channel: { type: "string" },
            text: { type: "string" },
            thread_ts: { type: "string" }
          },
          required: ["channel", "text"]
        }
      })
    ).toBe(
      "slack_send(args: { channel: string; text: string; thread_ts?: string }): Promise<unknown>"
    )

    expect(
      renderToolSignature({
        name: "list_channels",
        parameters: {
          type: "object",
          properties: { limit: { type: "integer" } }
        },
        outputSchema: {
          type: "object",
          properties: { channels: { type: "array", items: { type: "string" } } },
          required: ["channels"]
        }
      })
    ).toBe("list_channels(args?: { limit?: number }): Promise<{ channels: string[] }>")

    expect(
      renderToolSignature({
        name: "current_time",
        parameters: { type: "object", properties: {}, additionalProperties: false }
      })
    ).toBe("current_time(): Promise<unknown>")
  })
})
