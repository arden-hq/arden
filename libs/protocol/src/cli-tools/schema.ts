import { Schema } from "effect"
import { IsoDateTimeStringSchema, withExtras } from "../common/schema.js"

export const CLI_TOOL_SIGN_IN = {
  signedIn: "signed_in",
  signedOut: "signed_out",
  unknown: "unknown"
} as const

export const CLI_TOOL_SKILL = { builtIn: "built_in", installed: "installed", none: "none" } as const
export const CLI_TOOL_VERSION = { reported: "reported", unreported: "unreported" } as const
export const CLI_TOOL_LOGIN = { command: "command", none: "none" } as const
export const CLI_TOOLS_PATH_SOURCE = { loginShell: "login_shell", process: "process" } as const

const boundedNonEmpty = (maximum: number) =>
  Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(maximum))

const CliToolSkillSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(CLI_TOOL_SKILL.builtIn), name: boundedNonEmpty(128) }),
  Schema.Struct({
    kind: Schema.Literal(CLI_TOOL_SKILL.installed),
    name: boundedNonEmpty(128),
    enabled: Schema.Boolean
  }),
  Schema.Struct({ kind: Schema.Literal(CLI_TOOL_SKILL.none) })
])

const CliToolVersionSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(CLI_TOOL_VERSION.reported), text: boundedNonEmpty(64) }),
  Schema.Struct({ kind: Schema.Literal(CLI_TOOL_VERSION.unreported) })
])

const CliToolLoginSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(CLI_TOOL_LOGIN.command), command: boundedNonEmpty(256) }),
  Schema.Struct({ kind: Schema.Literal(CLI_TOOL_LOGIN.none) })
])

const CliToolSchema = withExtras({
  id: boundedNonEmpty(64),
  name: boundedNonEmpty(128),
  description: Schema.String.check(Schema.isMaxLength(512)),
  command: boundedNonEmpty(64),
  path: boundedNonEmpty(4096),
  version: CliToolVersionSchema,
  sign_in: Schema.Literals(Object.values(CLI_TOOL_SIGN_IN)),
  login: CliToolLoginSchema,
  skill: CliToolSkillSchema
})

export const CliToolsReportSchema = withExtras({
  tools: Schema.Array(CliToolSchema),
  path_source: Schema.Literals(Object.values(CLI_TOOLS_PATH_SOURCE)),
  checked_at: IsoDateTimeStringSchema
})

export type CliToolSignIn = (typeof CLI_TOOL_SIGN_IN)[keyof typeof CLI_TOOL_SIGN_IN]
export type CliToolSkill = typeof CliToolSkillSchema.Type
export type CliToolVersion = typeof CliToolVersionSchema.Type
export type CliToolLogin = typeof CliToolLoginSchema.Type
export type CliTool = typeof CliToolSchema.Type
export type CliToolsPathSource = (typeof CLI_TOOLS_PATH_SOURCE)[keyof typeof CLI_TOOLS_PATH_SOURCE]
export type CliToolsReport = typeof CliToolsReportSchema.Type
