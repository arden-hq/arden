import { ToolExecutionError, type ToolMeta } from "@arden-hq/loop"
import { PERMISSION_RULE_LIST } from "@arden-hq/protocol/permissions"
import { Effect } from "effect"
import { pathToFileURL } from "node:url"
import { ACTOR, type RunAuthority } from "../execution/authority.js"
import { skipsCards } from "../execution/decide.js"
import { PROMPTS } from "../prompts/catalog.js"
import { renderPromptSection } from "../prompts/format.js"
import { LOCAL_SANDBOX, sessionPathPolicy } from "../storage/local-paths.js"
import type { LiveRead } from "../tools/approval-policy.js"
import { APPROVAL_MODE_LABEL } from "../tools/onboarding.js"
import { TOOL_SOURCE } from "../tools/tool-scopes.js"
import { writeIdentity } from "../tools/wiki-identity.js"
import { GLOBAL_WIKI_LOCATION_AUTHORITY, resolveWikiWriteBoundary } from "../wiki/authority.js"
import type { TurnContextServices } from "./turn-context.js"

const permissionsLine = (
  live: LiveRead,
  person: boolean,
  includePermissionsRead: boolean
): string => {
  const mode = skipsCards(live.mode)
    ? `Approval mode: ${APPROVAL_MODE_LABEL[live.mode]}. Optional approval cards are skipped. Required checks still apply.`
    : `Approval mode: ${APPROVAL_MODE_LABEL[live.mode]}.`
  if (!person || !includePermissionsRead) return mode
  const own = live.rules.own
  const global = live.rules.rules.filter(
    (rule) => rule.list.kind === PERMISSION_RULE_LIST.global
  ).length
  const lists =
    own === undefined
      ? `${global} everywhere`
      : `${live.rules.rules.length - global} ${own.kind === PERMISSION_RULE_LIST.space ? "in this Space" : "for Arden's own jobs"} and ${global} everywhere`
  return `${mode} Permission rules available through permissions_read: ${lists}.`
}

const TASK_REPORT_LINE =
  "Save Task reports with task_save_result when available; no Local folder or Memory write access is required."
const BROWSER_ACCESS_LINE =
  "Check browser_tabs before interacting with the integrated browser. If the desktop host is unavailable, explain its repair once. Public pages cannot verify private browser state."

export const effectiveAccessContext = async (
  services: TurnContextServices,
  context: {
    readonly sessionId: string
    readonly runId: string
    readonly signal: AbortSignal
    readonly authority: RunAuthority
    readonly livePermissions: LiveRead | undefined
    readonly tools: ReadonlyArray<ToolMeta>
    readonly hasTool: (name: string) => boolean
  }
): Promise<string> => {
  const { hasTool } = context
  const fileLink = (path: string): string => `[Local folder](${pathToFileURL(path).href})`
  const permissions =
    context.livePermissions === undefined
      ? "The approval mode and rules could not be read. Do not say what they cover."
      : permissionsLine(
          context.livePermissions,
          context.authority.actor.kind === ACTOR.person,
          hasTool("permissions_read")
        )
  const folders = context.tools.some(
    ({ name, host }) =>
      (host?.["source"] === TOOL_SOURCE.filesystem || host?.["source"] === TOOL_SOURCE.shell) &&
      hasTool(name)
  )
    ? await sessionPathPolicy(services, context).then(
        (policy) => {
          if (policy.sandbox === LOCAL_SANDBOX.codeAgent) {
            if (policy.writeRoot === null || policy.cwd === null)
              throw new Error("Code-agent folder is missing")
            return `Code-agent writes stay inside ${fileLink(policy.writeRoot)}. File tools and commands read the whole machine except secret folders; commands have no network until approved. It works in ${fileLink(policy.cwd)}.`
          }
          return [
            hasTool("exec_command") &&
              "Commands start in the home folder. Use absolute or ~ paths.",
            "Local writes follow the rules and approval mode.",
            hasTool("permissions_read") &&
              "Check allowed folders with permissions_read. A write elsewhere can ask on its card."
          ]
            .filter(Boolean)
            .join(" ")
        },
        (cause: unknown) =>
          cause instanceof ToolExecutionError
            ? `Local folder unavailable: ${cause.message}`
            : "Local folder authority could not be inspected. Do not guess a working directory."
      )
    : ""
  const memory = context.tools.some(
    ({ name, host, changes_state }) =>
      host?.["source"] === TOOL_SOURCE.wiki && changes_state === true && hasTool(name)
  )
    ? await writeIdentity(services.runs, context)
        .then(async ({ authority }) => {
          if (authority._tag === GLOBAL_WIKI_LOCATION_AUTHORITY._tag) {
            return "Memory location authority is global; available tools, approvals and Memory directory rules still apply."
          }
          const boundary = await Effect.runPromise(
            Effect.gen(function* () {
              const snapshot = yield* services.wiki.snapshot()
              return yield* resolveWikiWriteBoundary(services.spaces, authority, snapshot, "update")
            }),
            { signal: context.signal }
          )
          if (boundary === undefined) throw new Error("Space Memory boundary was not resolved")
          const href = boundary.pagePath.split("/").map(encodeURIComponent).join("/")
          return `Memory writes belong to [Space Memory](arden:memory/${href}) and its owned namespace only. A README owns its directory; a leaf page owns itself and the matching directory. Other Memory can be read when the tool permits it.`
        })
        .catch((cause: unknown) =>
          cause instanceof ToolExecutionError || cause instanceof Error
            ? `Memory write boundary unavailable: ${cause.message} Repair the attached Memory in this Space; do not write elsewhere to bypass it.`
            : "Memory write boundary could not be inspected. Do not assume write access."
        )
    : ""
  const body = [
    PROMPTS.effectiveAccess({ folders, memory, permissions }),
    ...(hasTool("task_save_result") ? [TASK_REPORT_LINE] : []),
    ...(hasTool("browser_tabs") ? [BROWSER_ACCESS_LINE] : [])
  ].join("\n")
  return renderPromptSection("Effective prerequisites", body)
}
