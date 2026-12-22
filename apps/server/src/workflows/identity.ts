import { canonicalJson } from "@arden-hq/std/json"
import { Schema } from "effect"
import { namedPublicRef } from "../persistence/public-ref.js"
import { sha256Bytes, sha256Hex } from "@arden-hq/std/hash"
import type { ScriptAgentRequest, ScriptAgentSpecification } from "./runtime/contract.js"

export const workflowHash = (value: Schema.Json): string => sha256Hex(canonicalJson(value))

export const occurrenceCounter = (): ((key: string) => number) => {
  const counts = new Map<string, number>()
  return (key) => {
    const occurrence = counts.get(key) ?? 0
    counts.set(key, occurrence + 1)
    return occurrence
  }
}

export const scriptReference = (input: {
  readonly originRunId: string
  readonly originToolCallId: string
}): string =>
  namedPublicRef(
    "workflow",
    workflowHash({
      origin_run_id: input.originRunId,
      origin_tool_call_id: input.originToolCallId
    })
  )

export const workflowOperationId = (...parts: ReadonlyArray<string>): string => {
  const bytes = sha256Bytes(canonicalJson([...parts])).subarray(0, 16)
  bytes[6] = (bytes.readUInt8(6) & 0x0f) | 0x40
  bytes[8] = (bytes.readUInt8(8) & 0x3f) | 0x80
  const hex = bytes.toString("hex")
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20)
  ].join("-")
}

export const workflowNodeIds = (
  executionProfileHash: string,
  prefix = ""
): ((
  spec: ScriptAgentSpecification
) => Pick<ScriptAgentRequest, "logicalKey" | "specificationHash">) => {
  const occurrenceOf = occurrenceCounter()
  return (input) => {
    const specificationHash = workflowHash({
      prompt: input.prompt,
      mode: input.mode,
      ...(input.workingDirectory === undefined
        ? {}
        : { working_directory: input.workingDirectory }),
      ...(input.requiredTools === undefined ? {} : { required_tools: input.requiredTools }),
      model: input.model ?? null,
      reasoning_effort: input.reasoningEffort ?? null,
      label: input.label ?? null,
      phase: input.phase ?? null,
      schema: input.schema ?? null,
      ...(input.context === undefined
        ? {}
        : { context: input.context.map(({ source }) => source) }),
      execution_profile_hash: executionProfileHash
    })
    if (input.key !== undefined) return { logicalKey: prefix + input.key, specificationHash }
    return {
      logicalKey: `${prefix}auto:${specificationHash.slice(0, 32)}:${occurrenceOf(specificationHash)}`,
      specificationHash
    }
  }
}
