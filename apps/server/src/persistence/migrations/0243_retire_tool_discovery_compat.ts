import { isRecord } from "@arden-hq/std/json"
import { Option, Schema } from "effect"
import type { DatabaseSync } from "node:sqlite"
import type { Migration } from "./index.js"

const RETIRED_COMPAT_KEYS: ReadonlyArray<string> = ["toolDiscovery", "toolDiscoveryRunner"]
const decodeState = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown))

const withoutRetiredCompat = (model: unknown): unknown => {
  if (!isRecord(model) || !isRecord(model["compat"])) return model
  const prior = Object.entries(model["compat"])
  const current = prior.filter(([key]) => !RETIRED_COMPAT_KEYS.includes(key))
  return current.length === prior.length ? model : { ...model, compat: Object.fromEntries(current) }
}

const withoutRetiredEndpoints = (state: unknown): unknown => {
  if (!isRecord(state) || !Array.isArray(state["chat"])) return state
  const chat = state["chat"].map((endpoint: unknown) => {
    if (!isRecord(endpoint) || !Array.isArray(endpoint["models"])) return endpoint
    const prior = endpoint["models"]
    const models = prior.map(withoutRetiredCompat)
    return models.some((model, index) => model !== prior[index])
      ? { ...endpoint, models }
      : endpoint
  })
  const prior = state["chat"]
  return chat.some((endpoint, index) => endpoint !== prior[index]) ? { ...state, chat } : state
}

const up = (database: DatabaseSync): void => {
  const row = database
    .prepare("SELECT state FROM monitor_state WHERE namespace = 'model_endpoint_settings'")
    .get()
  if (row === undefined || typeof row["state"] !== "string") return
  const decoded = decodeState(row["state"])
  if (Option.isNone(decoded)) return
  const next = withoutRetiredEndpoints(decoded.value)
  if (next === decoded.value) return
  database
    .prepare("UPDATE monitor_state SET state = ? WHERE namespace = 'model_endpoint_settings'")
    .run(JSON.stringify(next))
}

export const retireToolDiscoveryCompat: Migration = {
  version: 243,
  name: "retire_tool_discovery_compat",
  foreignKeys: { kind: "enforced" },
  up
}
