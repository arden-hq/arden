import { Schema } from "effect"

export const CLI_TOOL_SIGN_IN = {
  signedIn: "signed_in",
  signedOut: "signed_out",
  unknown: "unknown"
} as const

export const CLI_TOOL_SKILL = { builtIn: "built_in", installed: "installed", none: "none" } as const
export const CLI_TOOL_VERSION = { reported: "reported", unreported: "unreported" } as const
export const CLI_TOOL_LOGIN = { command: "command", none: "none" } as const
export const CLI_TOOLS_PATH_SOURCE = { loginShell: "login_shell", process: "process" } as const

const CliToolSignInSchema = Schema.Literals(Object.values(CLI_TOOL_SIGN_IN))
const CliToolsPathSourceSchema = Schema.Literals(Object.values(CLI_TOOLS_PATH_SOURCE))

const CliToolSkillSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(CLI_TOOL_SKILL.builtIn), name: Schema.String }),
  Schema.Struct({
    kind: Schema.Literal(CLI_TOOL_SKILL.installed),
    name: Schema.String,
    enabled: Schema.Boolean
  }),
  Schema.Struct({ kind: Schema.Literal(CLI_TOOL_SKILL.none) })
])

const CliToolVersionSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(CLI_TOOL_VERSION.reported), text: Schema.String }),
  Schema.Struct({ kind: Schema.Literal(CLI_TOOL_VERSION.unreported) })
])

const CliToolLoginSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(CLI_TOOL_LOGIN.command), command: Schema.String }),
  Schema.Struct({ kind: Schema.Literal(CLI_TOOL_LOGIN.none) })
])

const CliToolSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  description: Schema.String,
  command: Schema.String,
  path: Schema.String,
  version: CliToolVersionSchema,
  sign_in: CliToolSignInSchema,
  login: CliToolLoginSchema,
  skill: CliToolSkillSchema
})

export const CliToolsReportSchema = Schema.Struct({
  tools: Schema.Array(CliToolSchema),
  path_source: CliToolsPathSourceSchema,
  checked_at: Schema.String
})

export type CliToolSignIn = typeof CliToolSignInSchema.Type
export type CliToolsPathSource = typeof CliToolsPathSourceSchema.Type
export type CliToolSkill = typeof CliToolSkillSchema.Type
export type CliToolVersion = typeof CliToolVersionSchema.Type
export type CliToolLogin = typeof CliToolLoginSchema.Type
export type CliTool = typeof CliToolSchema.Type
export type CliToolsReport = typeof CliToolsReportSchema.Type
