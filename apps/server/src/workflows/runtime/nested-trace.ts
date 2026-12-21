import { cutText } from "@arden-hq/std/text"
import { Schema } from "effect"

import { workflowHash } from "../identity.js"
import type { NestedCallFacts } from "./contract.js"
import type { NestedCallMarker } from "../../persistence/tools/tool-roles.js"

export const PREVIEW_CHARS = 200
const ARG_CHARS = 200

export const SCRIPT_PROGRESS_STATUS = {
  running: "running",
  waiting: "waiting",
  completed: "completed",
  failed: "failed"
} as const

export type ScriptProgressStatus = "running" | "completed" | "failed"
type ScriptProgressToolStatus = (typeof SCRIPT_PROGRESS_STATUS)[keyof typeof SCRIPT_PROGRESS_STATUS]

export interface ScriptProgressTool extends NestedCallFacts {
  readonly phase_id: string | null
  readonly tool_call_id: string
  readonly name: string
  readonly phase: string | null
  readonly status: ScriptProgressToolStatus
  readonly changes_state: boolean
  readonly args: Readonly<Record<string, Schema.Json>>
  readonly preview: string | null
}

export const nestedCallIds = (
  parentToolCallId: string,
  marker: `${NestedCallMarker}${string}`
): ((name: string, args: Schema.Json) => string) => {
  const occurrences = new Map<string, number>()
  return (name: string, args: Schema.Json): string => {
    const contentKey = workflowHash({ name, args }).slice(0, 24)
    const occurrence = occurrences.get(contentKey) ?? 0
    occurrences.set(contentKey, occurrence + 1)
    return `${parentToolCallId}${marker}${contentKey}:${occurrence}`
  }
}

export const isJsonObject = Schema.is(Schema.Record(Schema.String, Schema.Json))

export const resultPreview = (value: Schema.Json): string | null =>
  isJsonObject(value) && typeof value["preview"] === "string"
    ? value["preview"].slice(0, PREVIEW_CHARS)
    : null

export const trimmedArgs = (
  args: Readonly<Record<string, Schema.Json>>
): Readonly<Record<string, Schema.Json>> =>
  Object.fromEntries(
    Object.entries(args).map(([key, value]) => [
      key,
      typeof value === "string" ? cutText(value, ARG_CHARS) : value
    ])
  )

export const withoutSourceRefs = ({
  source_refs: _sources,
  ...tool
}: ScriptProgressTool): Omit<ScriptProgressTool, "source_refs"> => tool

export const mergeScriptProgressTools = (
  previous: ReadonlyArray<ScriptProgressTool>,
  next: ReadonlyArray<ScriptProgressTool>
): ReadonlyArray<ScriptProgressTool> => {
  const held = new Map<string, Schema.Json>()
  for (const tool of previous) {
    if (tool.change_evidence !== undefined) held.set(tool.tool_call_id, tool.change_evidence)
  }
  if (held.size === 0) return next.map(withoutSourceRefs)
  return next.map((raw) => {
    const tool = withoutSourceRefs(raw)
    if (tool.change_evidence !== undefined) return tool
    const evidence = held.get(tool.tool_call_id)
    return evidence === undefined ? tool : { ...tool, change_evidence: evidence }
  })
}
