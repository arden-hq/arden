import { Option, Schema } from "effect"
import type { Migration } from "./index.js"

const NO_MODEL = { modelId: null, reasoningEffort: null }
const JsonObject = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown))

export const asideModelRole: Migration = {
  version: 218,
  name: "aside_model_role",
  foreignKeys: { kind: "enforced" },
  up: (database) => {
    const row = database.prepare("SELECT settings_json AS text FROM model_settings").get()
    if (row === undefined || row.text === null) return
    const decoded = Schema.decodeUnknownOption(JsonObject)(String(row.text))
    if (Option.isNone(decoded)) return
    const settings = decoded.value
    const overrides = settings["roleOverrides"]
    if (typeof overrides !== "object" || overrides === null || Array.isArray(overrides)) return
    const nextOverrides = overrides as Record<string, unknown>
    if ("aside" in nextOverrides) return
    database.prepare("UPDATE model_settings SET settings_json = ?").run(
      JSON.stringify({
        ...settings,
        roleOverrides: { ...nextOverrides, aside: NO_MODEL }
      })
    )
  }
}
