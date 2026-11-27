import { decoderFor } from "../common/boundary.js"
import { CliToolsReportSchema } from "./schema.js"

export {
  CLI_TOOL_LOGIN,
  CLI_TOOL_SIGN_IN,
  CLI_TOOL_SKILL,
  CLI_TOOL_VERSION,
  CLI_TOOLS_PATH_SOURCE,
  type CliTool,
  type CliToolLogin,
  type CliToolSignIn,
  type CliToolSkill,
  type CliToolVersion,
  type CliToolsPathSource,
  type CliToolsReport
} from "./schema.js"

export const cliToolDecoders = {
  report: decoderFor(CliToolsReportSchema, "Invalid command-line tools response")
} as const

export const cliToolRoutes = {
  list: "/cli-tools",
  refresh: "/cli-tools/refresh"
}
