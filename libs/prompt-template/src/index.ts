export type PromptTemplateErrorReason =
  | "duplicate_value"
  | "empty_slot"
  | "extra_value"
  | "invalid_template"
  | "invalid_value"
  | "malformed_slot"
  | "missing_value"
  | "nested_slot"
  | "unresolved_value"
  | "unmatched_closing_delimiter"
  | "unmatched_opening_delimiter"

export interface PromptTemplateLocation {
  readonly byteOffset: number
  readonly line: number
  readonly column: number
}

export interface PromptTemplateErrorOptions {
  readonly reason: PromptTemplateErrorReason
  readonly message: string
  readonly location?: PromptTemplateLocation
}

export class PromptTemplateError extends Error {
  readonly reason: PromptTemplateErrorReason
  readonly location: PromptTemplateLocation | undefined
  constructor({ reason, message, location }: PromptTemplateErrorOptions) {
    super(message)
    this.name = "PromptTemplateError"
    this.reason = reason
    this.location = location
  }
}

type Token =
  | { readonly kind: "text"; readonly value: string }
  | { readonly kind: "slot"; readonly name: string }

export interface PromptTemplate {
  readonly source: string
  readonly slots: readonly string[]
}

export interface CompilePromptTemplateOptions {
  readonly source: string
}

export interface RenderPromptTemplateOptions {
  readonly template: PromptTemplate
  readonly values: Readonly<Record<string, string | undefined>>
}

export interface RenderPromptTemplateEntriesOptions {
  readonly template: PromptTemplate
  readonly values: Iterable<readonly [name: string, value: string | undefined]>
}

const compiled = new WeakMap<
  PromptTemplate,
  { readonly tokens: readonly Token[]; readonly slotSet: ReadonlySet<string> }
>()

const errAt = (
  reason: PromptTemplateErrorReason,
  message: string,
  source: string,
  index: number
): PromptTemplateError => {
  const prefix = source.slice(0, index)
  let byteOffset = 0
  for (const ch of prefix) {
    const cp = ch.codePointAt(0) ?? 0
    if (cp <= 0x7f) byteOffset += 1
    else if (cp <= 0x7ff) byteOffset += 2
    else if (cp <= 0xffff) byteOffset += 3
    else byteOffset += 4
  }
  const location = Object.freeze({
    byteOffset,
    line: prefix.split("\n").length,
    column: Array.from(source.slice(prefix.lastIndexOf("\n") + 1, index)).length + 1
  })
  return new PromptTemplateError({
    reason,
    message: `${message} at line ${location.line}, column ${location.column} (byte ${location.byteOffset}).`,
    location
  })
}

export const compilePromptTemplate = ({ source }: CompilePromptTemplateOptions): PromptTemplate => {
  const normalized = source.replace(/\r\n?/g, "\n")
  const tokens: Token[] = []
  const slots: string[] = []
  const seen = new Set<string>()
  const pushText = (value: string): void => {
    if (value.length === 0) return
    const prev = tokens.at(-1)
    if (prev?.kind === "text") {
      tokens[tokens.length - 1] = Object.freeze({ kind: "text", value: prev.value + value })
      return
    }
    tokens.push(Object.freeze({ kind: "text", value }))
  }

  let cursor = 0
  let litStart = 0
  while (cursor < normalized.length) {
    if (normalized.startsWith("{{{{", cursor) || normalized.startsWith("}}}}", cursor)) {
      pushText(normalized.slice(litStart, cursor))
      pushText(normalized.slice(cursor, cursor + 2))
      cursor += 4
      litStart = cursor
    } else if (normalized.startsWith("{{", cursor)) {
      pushText(normalized.slice(litStart, cursor))
      const declStart = cursor + 2
      const nextOpen = normalized.indexOf("{{", declStart)
      const close = normalized.indexOf("}}", declStart)
      if (nextOpen !== -1 && (close === -1 || nextOpen < close)) {
        throw errAt("nested_slot", "Prompt template slots cannot be nested", normalized, cursor)
      }
      if (close === -1) {
        throw errAt(
          "unmatched_opening_delimiter",
          "Unmatched '{{' in prompt template",
          normalized,
          cursor
        )
      }
      const declaration = normalized.slice(declStart, close)
      const name = declaration.trim()
      if (name.length === 0) {
        throw errAt("empty_slot", "Prompt template slots must have a name", normalized, cursor)
      }
      if (!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(name)) {
        throw errAt(
          "malformed_slot",
          `Invalid prompt template slot '${declaration}'`,
          normalized,
          cursor
        )
      }
      if (!seen.has(name)) {
        seen.add(name)
        slots.push(name)
      }
      tokens.push(Object.freeze({ kind: "slot", name }))
      cursor = close + 2
      litStart = cursor
    } else if (normalized.startsWith("}}", cursor)) {
      throw errAt(
        "unmatched_closing_delimiter",
        "Unmatched '}}' in prompt template",
        normalized,
        cursor
      )
    } else {
      cursor += (normalized.codePointAt(cursor) ?? 0) > 0xffff ? 2 : 1
    }
  }
  pushText(normalized.slice(litStart))
  const template = Object.freeze({ source: normalized, slots: Object.freeze(slots) })
  compiled.set(template, Object.freeze({ tokens: Object.freeze(tokens), slotSet: new Set(slots) }))
  return template
}

export const renderPromptTemplate = ({ template, values }: RenderPromptTemplateOptions): string =>
  renderPromptTemplateEntries({ template, values: Object.entries(values) })

export const renderPromptTemplateEntries = ({
  template,
  values
}: RenderPromptTemplateEntriesOptions): string => {
  const entry = compiled.get(template)
  if (entry === undefined)
    throw new PromptTemplateError({
      reason: "invalid_template",
      message: "Prompt template was not created by compilePromptTemplate."
    })
  const resolved = new Map<string, string>()
  for (const [name, value] of values) {
    if (resolved.has(name))
      throw new PromptTemplateError({
        reason: "duplicate_value",
        message: `Prompt template received '${name}' more than once.`
      })
    if (value === undefined)
      throw new PromptTemplateError({
        reason: "unresolved_value",
        message: `Prompt template value '${name}' is unresolved.`
      })
    if (typeof value !== "string")
      throw new PromptTemplateError({
        reason: "invalid_value",
        message: `Prompt template value '${name}' must be a string.`
      })
    resolved.set(name, value)
  }
  for (const name of template.slots) {
    if (!resolved.has(name))
      throw new PromptTemplateError({
        reason: "missing_value",
        message: `Prompt template is missing a value for '${name}'.`
      })
  }
  for (const name of resolved.keys()) {
    if (!entry.slotSet.has(name))
      throw new PromptTemplateError({
        reason: "extra_value",
        message: `Prompt template received no slot named '${name}'.`
      })
  }
  return entry.tokens
    .map((token) => (token.kind === "text" ? token.value : (resolved.get(token.name) ?? "")))
    .join("")
}
