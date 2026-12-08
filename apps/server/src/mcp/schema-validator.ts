import type {
  JsonSchemaType,
  JsonSchemaValidator,
  jsonSchemaValidator
} from "@modelcontextprotocol/sdk/validation"
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv"

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const isValidUnicodeRegExp = (pattern: string): boolean => {
  try {
    new RegExp(pattern, "u")
    return true
  } catch {
    return false
  }
}

const SUBSCHEMA_MAP_KEYWORDS = new Set(["properties", "$defs", "definitions", "dependentSchemas"])

const SUBSCHEMA_ARRAY_KEYWORDS = new Set(["prefixItems", "anyOf", "oneOf", "allOf"])

const SUBSCHEMA_SINGLE_KEYWORDS = new Set([
  "additionalProperties",
  "contains",
  "not",
  "if",
  "then",
  "else"
])

const sanitizeSubschema = (value: unknown): unknown =>
  isRecord(value) ? sanitizeSchemaObject(value) : value

const sanitizeSchemaObject = (record: Readonly<Record<string, unknown>>): JsonSchemaType => {
  const out: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(record)) {
    if (key === "pattern" && typeof entry === "string" && !isValidUnicodeRegExp(entry)) {
      continue
    }
    if (key === "patternProperties" && isRecord(entry)) {
      const cleaned: Record<string, unknown> = {}
      for (const [pattern, subschema] of Object.entries(entry)) {
        if (isValidUnicodeRegExp(pattern)) cleaned[pattern] = sanitizeSubschema(subschema)
      }
      if (Object.keys(cleaned).length > 0) out[key] = cleaned
      continue
    }
    if (SUBSCHEMA_MAP_KEYWORDS.has(key) && isRecord(entry)) {
      const mapped: Record<string, unknown> = {}
      for (const [prop, subschema] of Object.entries(entry)) {
        mapped[prop] = sanitizeSubschema(subschema)
      }
      out[key] = mapped
      continue
    }
    if (SUBSCHEMA_ARRAY_KEYWORDS.has(key) && Array.isArray(entry)) {
      out[key] = entry.map(sanitizeSubschema)
      continue
    }
    if (SUBSCHEMA_SINGLE_KEYWORDS.has(key)) {
      out[key] = sanitizeSubschema(entry)
      continue
    }
    if (key === "items") {
      out[key] = Array.isArray(entry) ? entry.map(sanitizeSubschema) : sanitizeSubschema(entry)
      continue
    }
    out[key] = entry
  }
  return out
}

export const sanitizeMcpListToolsResult = (raw: Readonly<Record<string, unknown>>): unknown => {
  const tools = raw["tools"]
  if (!Array.isArray(tools)) return raw
  return {
    ...raw,
    tools: tools.map((entry: unknown) => {
      if (!isRecord(entry)) return entry
      const outputSchema = entry["outputSchema"]
      const dropOutputSchema =
        outputSchema !== undefined && (!isRecord(outputSchema) || outputSchema["type"] !== "object")
      const inputSchema = entry["inputSchema"]
      const patchInputType = isRecord(inputSchema) && inputSchema["type"] === undefined
      if (!dropOutputSchema && !patchInputType) return entry
      const copy: Record<string, unknown> = { ...entry }
      if (patchInputType) copy["inputSchema"] = { ...inputSchema, type: "object" }
      if (dropOutputSchema) delete copy["outputSchema"]
      return copy
    })
  }
}

export class SafeMcpJsonSchemaValidator implements jsonSchemaValidator {
  private readonly inner = new AjvJsonSchemaValidator()

  getValidator<T>(schema: JsonSchemaType): JsonSchemaValidator<T> {
    try {
      return this.inner.getValidator<T>(schema)
    } catch {
      return this.inner.getValidator<T>(sanitizeSchemaObject(schema))
    }
  }
}
