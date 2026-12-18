import { scopedToolNames } from "./tool-scopes.js"
import type { ReadOnlyAccess } from "../execution/decide.js"
import type { ToolScopeKey } from "../execution/policy.js"
import { type ServerTool, type ServerToolMetadata, type ToolProvider } from "./define.js"
import { GoogleConnections } from "../google/service.js"
import { DriveUploadStore } from "../persistence/drive-uploads/store.js"
import { RunQueries } from "../persistence/runs/queries.js"
import { makeCalendarTools } from "./google-calendar.js"
import { makeDriveTools } from "./google-drive.js"
import { makeDriveFileTools } from "./google-drive-upload.js"
import { MailStore } from "../persistence/mail/store.js"
import { makeGmailTools } from "./google-gmail.js"
import { createSharedFileAccess, sharedFileServices } from "./shared-files.js"
import { internalStateTools, timeTools } from "./internal-state.js"
import {
  TOOL_APPROVAL_OVERRIDE,
  type ToolCatalogEntry,
  type ToolPolicy
} from "@arden-hq/protocol/tools"
import { Effect, Schema } from "effect"
import { capabilityTools } from "./capability.js"
import { computerTools } from "./computer.js"
import { codeModeTools } from "./code-mode.js"
import { runActionTools } from "./run-action.js"
import { savedScriptTools } from "./saved-scripts.js"
import { sessionSearchTools } from "./session-search.js"
import { chatSummaryTools } from "./chat-summary.js"
import { skillTools } from "./skill.js"
import { onboardingTools } from "./onboarding.js"
import { memoryForgetTools, wikiReportTools, wikiTools } from "./wiki.js"
import { workTools } from "./work.js"
import { taskTools } from "./task-tools.js"
import { taskContractTools } from "./task-contract-tools.js"
import { connectionItemTools } from "./connection-items.js"
import { healthTools } from "./health.js"
import { shellTools } from "./exec-command.js"
import { fileTools } from "./files-write.js"
import { webFetchTools } from "./web-fetch.js"
import type { ScriptAgentExecutionProfile } from "../workflows/runtime/contract.js"
import { mcpToolProvider } from "../mcp/tool.js"
import { browserPointerTools, browserProcedureTools, browserTools } from "./browser.js"
import { browserTaskTools } from "./browser-task.js"
import { browserUploadTools } from "./browser-upload.js"
import { browserPermissionTools } from "./browser-permission.js"
import { vaultTools } from "./vault.js"
import { answerBlockTools, artifactTools, chatFilesTools } from "./artifacts.js"
import { sessionTools } from "./sessions.js"
import { sessionActionTools } from "./session-actions.js"
import { automationTools } from "./automations.js"
import { automationFollowupTools } from "./automation-followup.js"
import { spaceTools } from "./spaces.js"
import { wikiOperationTools } from "./wiki-operations.js"
import { wikiChangeTools } from "./wiki-change.js"
import { composeTools } from "./email-compose.js"
import { todoTools } from "./todos.js"
import { noReplyTools } from "./no-reply.js"
import { sendMessageTools } from "./send-message.js"
import {
  bindRunGoogleAccounts,
  makeGoogleAccountListTool,
  type GoogleToolConnections
} from "./google-accounts.js"
import { directivesTools } from "./directives.js"
import { agentMessageTools, spawnAgentTools } from "./spawn-agent.js"
import { workflowTools } from "./workflows.js"
import { workflowHash } from "../workflows/identity.js"
import { researchEvidenceTools } from "./research-evidence.js"
import { reportTools, tellTools } from "./report.js"
import { toolParametersJsonSchema } from "./tool-json-schema.js"

export const builtinTools = Effect.all([
  internalStateTools,
  todoTools,
  composeTools,
  noReplyTools,
  sendMessageTools,
  directivesTools,
  sessionSearchTools,
  chatSummaryTools,
  capabilityTools,
  codeModeTools,
  runActionTools,
  savedScriptTools,
  computerTools,
  workflowTools,
  sessionTools,
  sessionActionTools,
  answerBlockTools,
  automationTools,
  automationFollowupTools,
  reportTools,
  tellTools,
  timeTools,
  shellTools,
  fileTools,
  webFetchTools,
  browserTools,
  browserTaskTools,
  browserProcedureTools,
  browserPointerTools,
  browserUploadTools,
  chatFilesTools,
  browserPermissionTools,
  vaultTools,
  artifactTools,
  spawnAgentTools,
  agentMessageTools,
  skillTools,
  wikiTools,
  wikiOperationTools,
  memoryForgetTools,
  wikiChangeTools,
  wikiReportTools,
  spaceTools,
  workTools,
  taskTools,
  taskContractTools,
  connectionItemTools,
  healthTools,
  researchEvidenceTools,
  onboardingTools
]).pipe(Effect.map((groups): ReadonlyArray<ServerTool> => groups.flat()))

const googleToolProvider = Effect.gen(function* () {
  const google = yield* GoogleConnections
  const runs = yield* RunQueries
  const paths = yield* sharedFileServices
  const files = createSharedFileAccess(paths)
  const drafts = yield* MailStore
  const uploads = yield* DriveUploadStore
  const tools = (accounts: GoogleToolConnections) => [
    makeGoogleAccountListTool({ google, runs }),
    ...makeGmailTools({ google: accounts, paths, files, drafts }),
    ...makeCalendarTools({ google: accounts }),
    ...makeDriveTools({ google: accounts }),
    ...makeDriveFileTools({ google: accounts, files, uploads })
  ]
  const provider: ToolProvider = {
    catalog: () => tools(google),
    forRun: (run) =>
      tools(
        bindRunGoogleAccounts({
          google,
          runs,
          runId: run.runId,
          mailDispatchId: run.mailDispatchId,
          grants: run.policy.google_accounts
        })
      )
  }
  return provider
})

export const toolProviders = Effect.all([googleToolProvider, mcpToolProvider])

const policy = (metadata: ServerToolMetadata): ToolPolicy => ({
  action: metadata.action,
  scope: metadata.policy_scope,
  requiresApproval: metadata.default_approval === TOOL_APPROVAL_OVERRIDE.ask,
  permissions: metadata.permissions
})

export const catalogEntry = (tool: ServerTool, description: string): ToolCatalogEntry => ({
  name: tool.definition.name,
  displayName: tool.meta.display_name,
  description,
  kind: tool.meta.kind,
  source: tool.meta.source,
  effectivePolicy: policy(tool.meta),
  defaultApproval: tool.meta.default_approval,
  display: tool.meta.display ?? []
})

export interface RuleNames {
  readonly tool: (name: string) =>
    | {
        readonly title: string
        readonly server: string | null
        readonly readOnly: ReadOnlyAccess
        readonly alwaysAsk: boolean
        readonly standing: boolean
      }
    | undefined
  readonly connector: (server: string) => string | undefined
}

export interface ScopedToolsetOptions {
  readonly intersectScopes?: ReadonlyArray<ToolScopeKey>
  readonly omitSkills?: ReadonlyArray<string>
  readonly omitTools?: ReadonlySet<string>
  readonly shellByRules?: boolean
}

const byToolName = (left: { readonly name: string }, right: { readonly name: string }): number => {
  if (left.name < right.name) return -1
  if (left.name > right.name) return 1
  return 0
}

const workflowModeTools = (tools: ReadonlyArray<ServerTool>, scope: ReadonlySet<string>) =>
  tools
    .filter((tool) => scope.has(tool.definition.name))
    .map((tool) => {
      const metadata = tool.meta
      const entry = tool.entry(toolParametersJsonSchema)
      return {
        name: entry.meta.name,
        description: entry.description,
        parameters: Schema.decodeUnknownSync(Schema.Json)(entry.parameters),
        action: metadata.action,
        source: metadata.source,
        changes_state: metadata.changes_state,
        destructive: metadata.destructive,
        open_world: metadata.open_world,
        idempotent: metadata.idempotent
      }
    })
    .sort(byToolName)

export type ExecutionProfileFor = (
  runTools: ReadonlyArray<ServerTool>
) => ScriptAgentExecutionProfile

export const makeExecutionProfile = (builtins: ReadonlyArray<ServerTool>): ExecutionProfileFor => {
  const builtinScopes = scopedToolNames(builtins)
  const builtin = {
    research: workflowModeTools(builtins, builtinScopes.agent_research),
    code: workflowModeTools(builtins, builtinScopes.agent_code)
  }
  let last: { readonly key: string; readonly profile: ScriptAgentExecutionProfile } | undefined
  return (runTools: ReadonlyArray<ServerTool>): ScriptAgentExecutionProfile => {
    const scopes = scopedToolNames(runTools)
    const extra = {
      research: workflowModeTools(runTools, scopes.agent_research),
      code: workflowModeTools(runTools, scopes.agent_code)
    }
    const key = JSON.stringify(extra)
    if (last?.key === key) return last.profile
    const research = [...builtin.research, ...extra.research].sort(byToolName)
    const code = [...builtin.code, ...extra.code].sort(byToolName)
    const descriptor = {
      version: 1,
      modes: { research, code }
    }
    const profile = {
      hash: workflowHash(descriptor),
      modes: {
        research: { changesState: research.some((tool) => tool.changes_state) },
        code: { changesState: code.some((tool) => tool.changes_state) },
        work: { changesState: true }
      }
    }
    last = { key, profile }
    return profile
  }
}
