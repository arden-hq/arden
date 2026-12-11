import { Schema } from "effect"

export const TOOL_PROFILE = { all: "all", only: "only", without: "without" } as const

const NameSchema = Schema.String.check(Schema.isMinLength(1))
const NamesSchema = Schema.Array(NameSchema)

export const ToolProfileSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(TOOL_PROFILE.all) }),
  Schema.Struct({
    kind: Schema.Literal(TOOL_PROFILE.only),
    tools: NamesSchema,
    sources: NamesSchema
  }),
  Schema.Struct({
    kind: Schema.Literal(TOOL_PROFILE.without),
    tools: NamesSchema,
    sources: NamesSchema
  })
])

export type ToolProfile = typeof ToolProfileSchema.Type

export const ALL_TOOLS_PROFILE: ToolProfile = { kind: TOOL_PROFILE.all }

export class InvalidToolProfileError extends Schema.TaggedError<InvalidToolProfileError>()(
  "InvalidToolProfileError",
  {
    message: Schema.String
  }
) {}

export interface ToolProfileSubject {
  readonly name: string
  readonly source: string | null
  readonly internalCatalog: boolean
}

export const toolAllowedByProfile = (profile: ToolProfile, tool: ToolProfileSubject): boolean => {
  if (tool.internalCatalog) return true
  switch (profile.kind) {
    case TOOL_PROFILE.all:
      return true
    case TOOL_PROFILE.only:
      return (
        profile.tools.includes(tool.name) ||
        (tool.source !== null && profile.sources.includes(tool.source))
      )
    case TOOL_PROFILE.without:
      return (
        !profile.tools.includes(tool.name) &&
        !(tool.source !== null && profile.sources.includes(tool.source))
      )
  }
}

export const isMcpToolName = (name: string): boolean => name.startsWith("mcp__")

export const isMcpSourceName = (source: string): boolean => source.startsWith("mcp:")

export const validateStaticToolProfile = (
  profile: ToolProfile,
  publicCatalog: ReadonlyArray<{ readonly name: string; readonly source: string | null }>
): InvalidToolProfileError | undefined => {
  if (profile.kind === TOOL_PROFILE.all) return undefined
  const names = new Set(publicCatalog.map((tool) => tool.name))
  for (const name of profile.tools) {
    if (!isMcpToolName(name) && !names.has(name)) {
      return new InvalidToolProfileError({ message: `Unknown tool: ${name}` })
    }
  }
  if (profile.kind === TOOL_PROFILE.without) {
    const sources = new Set(
      publicCatalog.flatMap((tool) => (tool.source === null ? [] : [tool.source]))
    )
    for (const source of profile.sources) {
      if (!isMcpSourceName(source) && !sources.has(source)) {
        return new InvalidToolProfileError({ message: `Unknown tool source: ${source}` })
      }
    }
  }
  return undefined
}
