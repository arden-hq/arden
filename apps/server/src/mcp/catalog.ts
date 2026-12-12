import type { ToolDefaultApproval } from "@arden-hq/protocol/tools"
import { sha256Hex } from "@arden-hq/std/hash"
import { engineOrderedJson } from "@arden-hq/std/json"
import type { Client } from "@modelcontextprotocol/sdk/client/index.js"
import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js"
import type { JsonSchemaValidator } from "@modelcontextprotocol/sdk/validation"

import { currentMillis } from "../runtime/clock.js"
import { mcpToolName } from "./naming.js"
import { SafeMcpJsonSchemaValidator } from "./schema-validator.js"

const LIST_TIMEOUT_MS = 60_000
const MAX_LIST_PAGES = 100
const MAX_TOOLS = 2_048
const MAX_CURSOR_BYTES = 64 * 1_024
const MAX_SCHEMA_BYTES = 128 * 1_024

export interface McpToolBinding {
  readonly serverName: string
  readonly serverTitle: string
  readonly remoteName: string
  readonly fullName: string
  readonly title: string | null
  readonly description: string
  readonly inputSchema: Readonly<Record<string, unknown>>
  readonly outputSchema?: Readonly<Record<string, unknown>>
  readonly validate: JsonSchemaValidator<Readonly<Record<string, unknown>>>
  readonly validateOutput?: JsonSchemaValidator<Readonly<Record<string, unknown>>>
  readonly contract: string
  readonly outputContract?: string
  readonly executionIdentity?: true
  readonly bundled?: true
  readonly defaultApproval: ToolDefaultApproval
  readonly readOnly: boolean
  readonly destructive: boolean
  readonly idempotent: boolean
  readonly openWorld: boolean
}

export interface McpToolCatalogOptions {
  readonly serverName: string
  readonly serverTitle: string
  readonly bundled?: boolean
}

const BUNDLED_TOOL_NAME = /^[a-z][a-z0-9_]{0,63}$/

// https://modelcontextprotocol.io/specification/2025-06-18/server/tools
const cautiousToolHints = (
  annotations: ToolAnnotations | undefined
): Pick<McpToolBinding, "readOnly" | "destructive" | "idempotent" | "openWorld"> => {
  const readOnly = annotations?.readOnlyHint === true
  return {
    readOnly,
    destructive: !readOnly && annotations?.destructiveHint !== false,
    idempotent: annotations?.idempotentHint === true,
    openWorld: annotations?.openWorldHint !== false
  }
}

const checkedSchema = (
  schema: Readonly<Record<string, unknown>>,
  toolName: string
): Readonly<Record<string, unknown>> => {
  if (Buffer.byteLength(JSON.stringify(schema), "utf8") > MAX_SCHEMA_BYTES) {
    throw new Error(`MCP tool ${toolName} schema is too large`)
  }
  return schema
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const hasNullBranch = (branches: ReadonlyArray<unknown>): boolean =>
  branches.some(
    (branch) =>
      isRecord(branch) &&
      (branch["type"] === "null" ||
        (Array.isArray(branch["type"]) && branch["type"].includes("null")))
  )

const normalizeForAjv = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(normalizeForAjv)
  if (!isRecord(value)) return value
  const out: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value)) {
    out[key] = normalizeForAjv(entry)
  }
  const hasType =
    typeof out["type"] === "string" || (Array.isArray(out["type"]) && out["type"].length > 0)
  const nullable = out["nullable"]
  if (nullable === undefined) return out
  if (!hasType) {
    delete out["nullable"]
    if (nullable === true) {
      if (Array.isArray(out["anyOf"]) && !hasNullBranch(out["anyOf"])) {
        out["anyOf"] = [...out["anyOf"], { type: "null" }]
      } else if (Array.isArray(out["oneOf"]) && !hasNullBranch(out["oneOf"])) {
        out["oneOf"] = [...out["oneOf"], { type: "null" }]
      }
    }
    return out
  }
  const includesNull =
    out["type"] === "null" || (Array.isArray(out["type"]) && out["type"].includes("null"))
  if (includesNull && nullable === false) delete out["nullable"]
  return out
}

const permissiveObjectValidator: JsonSchemaValidator<Readonly<Record<string, unknown>>> = (
  input
) =>
  isRecord(input)
    ? { valid: true, data: input, errorMessage: undefined }
    : { valid: false, data: undefined, errorMessage: "data must be object" }

const compileValidator = (
  validator: SafeMcpJsonSchemaValidator,
  schema: Readonly<Record<string, unknown>>
): JsonSchemaValidator<Readonly<Record<string, unknown>>> => {
  const normalized = normalizeForAjv(schema)
  const candidate = isRecord(normalized) ? normalized : schema
  try {
    return validator.getValidator<Readonly<Record<string, unknown>>>(candidate)
  } catch {
    return permissiveObjectValidator
  }
}

export const listMcpTools = async (
  client: Pick<Client, "listTools">,
  options: McpToolCatalogOptions
): Promise<ReadonlyArray<McpToolBinding>> => {
  const deadline = currentMillis() + LIST_TIMEOUT_MS
  const validator = new SafeMcpJsonSchemaValidator()
  const seenCursors = new Set<string>()
  const seenNames = new Set<string>()
  const seenFullNames = new Set<string>()
  const tools: McpToolBinding[] = []
  let cursor: string | undefined
  for (let page = 0; page < MAX_LIST_PAGES; page += 1) {
    const remaining = deadline - currentMillis()
    if (remaining <= 0) throw new Error("MCP tool catalog timed out")
    const result = await client.listTools(cursor === undefined ? undefined : { cursor }, {
      timeout: remaining,
      maxTotalTimeout: remaining
    })
    for (const tool of result.tools) {
      if (tool.execution?.taskSupport === "required") {
        throw new Error(`MCP tool ${tool.name} requires unsupported task execution`)
      }
      if (tool.name.length === 0 || tool.name.length > 256) {
        throw new Error("MCP tool name is outside the supported size")
      }
      if (seenNames.has(tool.name)) throw new Error(`MCP server repeated tool ${tool.name}`)
      const fullName =
        options.bundled === true ? tool.name : mcpToolName(options.serverName, tool.name)
      if (options.bundled === true && !BUNDLED_TOOL_NAME.test(fullName)) {
        throw new Error(`Bundled MCP tool name is invalid: ${tool.name}`)
      }
      if (seenFullNames.has(fullName)) throw new Error(`MCP tool name collision: ${fullName}`)
      seenNames.add(tool.name)
      seenFullNames.add(fullName)
      const inputSchema = checkedSchema(tool.inputSchema, tool.name)
      const hints = cautiousToolHints(tool.annotations)
      const executionIdentity = tool._meta?.["arden/execution"] === true
      const outputSchema =
        tool.outputSchema === undefined ? undefined : checkedSchema(tool.outputSchema, tool.name)
      tools.push({
        serverName: options.serverName,
        serverTitle: options.serverTitle,
        remoteName: tool.name,
        fullName,
        title: (tool.title ?? tool.annotations?.title)?.slice(0, 512) ?? null,
        description: (tool.description ?? `MCP tool from ${options.serverName}`).slice(0, 32_768),
        inputSchema,
        validate: compileValidator(validator, inputSchema),
        ...(outputSchema === undefined
          ? {}
          : {
              outputSchema,
              validateOutput: compileValidator(validator, outputSchema),
              outputContract: sha256Hex(engineOrderedJson(outputSchema))
            }),
        contract: sha256Hex(engineOrderedJson({ inputSchema, hints, executionIdentity })),
        ...(executionIdentity ? { executionIdentity: true as const } : {}),
        ...(options.bundled === true ? { bundled: true as const } : {}),
        defaultApproval: options.bundled === true && hints.readOnly ? "approve" : "ask",
        ...hints
      })
      if (tools.length > MAX_TOOLS) throw new Error("MCP tool catalog is too large")
    }
    const next = result.nextCursor
    if (next === undefined) return tools
    if (Buffer.byteLength(next, "utf8") > MAX_CURSOR_BYTES)
      throw new Error("MCP cursor is too large")
    if (seenCursors.has(next)) throw new Error("MCP server repeated a tools cursor")
    seenCursors.add(next)
    cursor = next
  }
  throw new Error("MCP tool catalog has too many pages")
}
