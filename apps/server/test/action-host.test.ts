import { Schema } from "effect"
import { describe, expect, it } from "vitest"
import { makeActionHost } from "../src/tools/action-host.js"
import { defineServerTool } from "../src/tools/define.js"
import { readToolMeta, writeToolMeta } from "../src/tools/tool-kit.js"
import { serverRunContext } from "./kit.js"

const parameters = Schema.toStandardSchemaV1(Schema.Struct({}))

const noteWrite = defineServerTool({
  name: "note_write",
  description: "Write a note.",
  parameters,
  metadata: writeToolMeta({
    effect: "arden_db",
    destructive: false,
    display_name: "Write note",
    source: "_notes",
    concurrency_group: "notes"
  }),
  execute: async () => ({ result: "ok", preview: "ok" })
})

const noteRead = defineServerTool({
  name: "note_read",
  description: "Read a note.",
  parameters,
  metadata: readToolMeta({ display_name: "Read note", source: "_notes" }),
  execute: async () => ({ result: "ok", preview: "ok" })
})

describe("action host", () => {
  it("names the lock of the action a run_action call runs, so it orders with direct calls in that group", () => {
    const run = serverRunContext()
    const host = makeActionHost({
      run,
      actions: [noteWrite, noteRead],
      deniedTools: async () => new Set(),
      toolset: () => undefined,
      browserObservations: run.browserObservations
    })
    expect({
      write: host.lockFor({ action: " note_write ", input: {} }),
      read: host.lockFor({ action: "note_read" }),
      describe: host.lockFor({ action: "note_write", mode: "describe" }),
      unknown: host.lockFor({ action: "note_delete" }),
      missing: host.lockFor({})
    }).toEqual({
      write: { group: "notes", changes_state: true },
      read: { group: "note_read", changes_state: false },
      describe: undefined,
      unknown: undefined,
      missing: undefined
    })
  })
})
