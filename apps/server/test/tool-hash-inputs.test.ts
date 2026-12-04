import { createToolset } from "@arden-hq/loop"
import { Effect, Schema } from "effect"
import { describe, expect, it } from "vitest"

import { eventsHandler } from "../src/automations/handlers/system-handlers.js"
import { hashInputPaths, rawIdInputPaths } from "../src/tools/tool-contract.js"

const text = (description: string) => ({ type: "string", description })

describe("hashInputPaths", () => {
  it("finds a hash input by its name", () => {
    const parameters = { type: "object", properties: { revision: text("Which change to read.") } }
    expect(hashInputPaths("read_change", parameters)).toEqual(["read_change.revision"])
  })

  it("finds a hash input by its description", () => {
    const parameters = {
      type: "object",
      properties: { expected: text("The sha256 of the file as last read.") }
    }
    expect(hashInputPaths("update", parameters)).toEqual(["update.expected"])
  })

  it("looks inside lists, choices and shared definitions", () => {
    const parameters = {
      type: "object",
      properties: {
        sources: { type: "array", items: { anyOf: [{ $ref: "#/$defs/Source" }] } }
      },
      $defs: {
        Source: { type: "object", properties: { revision: text("The exact turn read.") } }
      }
    }
    expect(hashInputPaths("propose", parameters)).toEqual(["propose.sources.revision"])
  })

  it("lets a counter and a fixed choice pass", () => {
    const parameters = {
      type: "object",
      properties: {
        expected_revision: { type: "integer", description: "The offer's revision number." },
        snapshot: { anyOf: [{ type: "string", enum: ["none"] }, { type: "object" }] },
        page: text("The page's link, such as arden:memory/projects/arden.")
      }
    }
    expect(hashInputPaths("act", parameters)).toEqual([])
  })
})

describe("list inputs", () => {
  it("finds a raw id list and a hash list by the list's name", () => {
    const parameters = {
      type: "object",
      properties: {
        task_ids: { type: "array", items: { type: "string" } },
        hashes: { type: "array", items: { type: "string", description: "Exact versions." } },
        names: { type: "array", items: { type: "string" } }
      }
    }
    expect(rawIdInputPaths("tool", parameters)).toEqual(["tool.task_ids"])
    expect(hashInputPaths("tool", parameters)).toEqual(["tool.hashes"])
  })
})

describe("rawIdInputPaths", () => {
  it("finds a raw id input at every path that reuses a shared definition", () => {
    const parameters = {
      type: "object",
      $defs: { Ref: { type: "object", properties: { page_id: { type: "string" } } } },
      properties: {
        first: { $ref: "#/$defs/Ref" },
        second: { $ref: "#/$defs/Ref" },
        count: { type: "integer" },
        attachment_id: { type: "integer" },
        name: { type: "string" }
      }
    }
    expect(rawIdInputPaths("tool", parameters)).toEqual([
      "tool.first.page_id",
      "tool.second.page_id",
      "tool.attachment_id"
    ])
  })

  it("passes ids that Arden does not own", () => {
    const parameters = {
      type: "object",
      properties: { calendar_id: { type: "string" }, event_id: { type: "string" } }
    }
    expect(rawIdInputPaths("calendar_read_event", parameters)).toEqual([])
  })

  it("checks handler-bound tools such as post_message for raw Arden ids", async () => {
    const toolset = (eventsHandler.tools ?? ((base) => base))(
      createToolset([], {
        toJsonSchema: (schema: Schema.Constraint) => Schema.toJsonSchemaDocument(schema).schema
      })(undefined),
      {
        spaces: { getByRef: () => Effect.succeed(null), list: () => Effect.succeed([]) },
        batchItems: [],
        hasNonItemEvents: false
      }
    )
    const entries = await toolset.entries()
    expect(entries.map((entry) => entry.meta.name)).toContain("post_message")
    const violations = entries.flatMap((entry) =>
      rawIdInputPaths(entry.meta.name, entry.parameters)
    )
    expect(violations).toEqual([])
  })
})
