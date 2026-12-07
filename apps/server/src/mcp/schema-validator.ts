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

const sanitizeSchemaNode = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(sanitizeSchemaNode)
  if (!isRecord(value)) return value
  return sanitizeSchemaObject(value)
}

const sanitizeSchemaObject = (record: Readonly<Record<string, unknown>>): JsonSchemaType => {
  const out: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(record)) {
    if (key === "pattern" && typeof entry === "string" && !isValidUnicodeRegExp(entry)) {
      continue
    }
    if (key === "patternProperties" && isRecord(entry)) {
      const cleaned: Record<string, unknown> = {}
      for (const [pattern, subschema] of Object.entries(entry)) {
        if (isValidUnicodeRegExp(pattern)) cleaned[pattern] = sanitizeSchemaNode(subschema)
      }
      if (Object.keys(cleaned).length > 0) out[key] = cleaned
      continue
    }
    out[key] = sanitizeSchemaNode(entry)
  }
  return out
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
