import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

import { AGENT_MODE } from "@arden-hq/protocol/chat"
import { compilePromptTemplate, renderPromptTemplate } from "@arden-hq/prompt-template"

import { joinPromptSections, renderPromptSection } from "./format.js"
import { MONITOR_VERDICT_RULE } from "./run-verdicts.js"

export const readAuthoredFile = (sourcePath: string): string => {
  const source = readFileSync(new URL(`./authored/${sourcePath}`, import.meta.url), "utf8").replace(
    /\r\n?/g,
    "\n"
  )
  if (!source.endsWith("\n") || source.endsWith("\n\n")) {
    throw new Error(`Authored prompt '${sourcePath}' must end with exactly one newline.`)
  }
  return source
}

export const authoredSkillDirectory = (name: string): string =>
  fileURLToPath(new URL(`./authored/skills/${name}/`, import.meta.url))

const templatePrompt = <const Slot extends string>(
  sourcePath: string,
  slots: readonly Slot[]
): ((values: Readonly<Record<Slot, string>>) => string) => {
  const source = readAuthoredFile(sourcePath).slice(0, -1)
  if (source.trim().length === 0)
    throw new Error(`Authored prompt '${sourcePath}' must not be empty.`)
  const template = compilePromptTemplate({ source })
  if (
    template.slots.length !== slots.length ||
    !template.slots.every((slot, index) => slot === slots[index])
  ) {
    throw new Error(
      `Authored prompt '${sourcePath}' slots [${template.slots.join(", ")}] do not match its catalog declaration [${slots.join(", ")}].`
    )
  }
  return (values) => renderPromptTemplate({ template, values })
}

const fixedPrompt = <const Values extends Readonly<Record<string, string>> = Record<never, string>>(
  sourcePath: string,
  values?: Values
): string => {
  const resolved = (values ?? {}) as Readonly<Record<keyof Values & string, string>>
  return templatePrompt(
    sourcePath,
    Object.keys(resolved) as readonly (keyof Values & string)[]
  )(resolved)
}

const untrustedDataRule = fixedPrompt("guidelines/untrusted-data.md")
const memoryFilingRule = fixedPrompt("memory/filing.md")
const renderChatBase = templatePrompt("chat/base.md", [
  "assistant_name",
  "surface",
  "desktop_voice",
  "access",
  "work",
  "guidance",
  "untrusted_data_rule"
])
const withUntrusted = { untrusted_data_rule: untrustedDataRule } as const
const withMonitorVerdict = { monitor_verdict_rule: MONITOR_VERDICT_RULE } as const

export const PROMPTS = Object.freeze({
  untrustedDataRule,
  memoryFilingRule,
  chatBase: renderChatBase,
  desktopVoice: fixedPrompt("chat/desktop-voice.md"),
  structuredReply: fixedPrompt("chat/structured-reply.md"),
  bubbleBreak: fixedPrompt("chat/bubble-break.md"),
  chatReactions: fixedPrompt("chat/reactions.md"),
  chatTasks: fixedPrompt("chat/tasks.md"),
  chatSkills: fixedPrompt("chat/skills.md"),
  chatReferences: fixedPrompt("chat/references.md"),
  chatVault: fixedPrompt("chat/vault.md"),
  chatPayments: fixedPrompt("chat/payments.md"),
  chatMemory: templatePrompt("chat/memory.md", ["lookup"]),
  chatPermissions: fixedPrompt("chat/permissions-read.md"),
  chatPermissionOffer: fixedPrompt("chat/permission-offer.md"),
  chatSecret: fixedPrompt("chat/secret.md"),
  chatSaveScript: fixedPrompt("chat/save-script.md"),
  chatSaveArtifact: fixedPrompt("chat/save-artifact.md"),
  chatScratch: fixedPrompt("chat/scratch.md"),
  chatWikiSearch: fixedPrompt("chat/wiki-search.md"),
  chatWikiRead: fixedPrompt("chat/wiki-read.md"),
  chatTranscripts: fixedPrompt("chat/transcripts.md"),
  automationRun: fixedPrompt("surfaces/automation.md", withMonitorVerdict),
  workerRun: fixedPrompt("surfaces/worker.md"),
  compaction: fixedPrompt("auxiliary/compaction.md"),
  ruleCompiler: templatePrompt("auxiliary/rule-compiler.md", ["tools", "connectors", "home"]),
  runPurpose: fixedPrompt("auxiliary/run-purpose.md", withUntrusted),
  sessionNaming: fixedPrompt("auxiliary/session-naming.md", withUntrusted),
  sessionTriage: fixedPrompt("auxiliary/session-triage.md"),
  automationDescription: fixedPrompt("auxiliary/automation-description.md", withUntrusted),
  spaceInstructions: fixedPrompt("auxiliary/space-instructions.md", withUntrusted),
  memoryCapture: fixedPrompt("memory/capture.md", { memory_filing_rule: memoryFilingRule }),
  memoryDream: fixedPrompt("memory/dream.md", { memory_filing_rule: memoryFilingRule }),
  chatSummary: fixedPrompt("memory/chat-summary.md"),
  dailySummary: fixedPrompt("memory/daily-summary.md"),
  events: fixedPrompt("memory/events.md"),
  checkIn: fixedPrompt("memory/check-in.md"),
  wikiMaintenance: fixedPrompt("memory/wiki-maintenance.md"),
  taskContinuation: templatePrompt("chat/task-continuation.md", ["task_link"]),
  reactionWake: templatePrompt("chat/reaction-wake.md", ["emoji", "message_excerpt"]),
  communication: fixedPrompt("context/communication.md"),
  agentMessage: fixedPrompt("context/agent-message.md"),
  inspectChild: fixedPrompt("context/inspect-child.md"),
  tell: fixedPrompt("context/tell.md"),
  conversationCommunication: fixedPrompt("context/conversation-communication.md"),
  executorCommunication: fixedPrompt("context/executor-communication.md"),
  agentFamily: fixedPrompt("context/agent-family.md"),
  researchEvidence: fixedPrompt("context/research-evidence.md"),
  chatTask: templatePrompt("context/chat-task.md", ["task_state"]),
  taskState: templatePrompt("context/task-state.md", ["record"]),
  chatTaskOpen: fixedPrompt("context/chat-task-open.md"),
  taskContract: fixedPrompt("context/task-contract.md"),
  taskAudit: fixedPrompt("context/task-audit.md"),
  todoOverride: templatePrompt("context/todo-override.md", ["todo_state"]),
  globalInstructions: templatePrompt("context/global-instructions.md", ["assistant_name"]),
  effectiveAccess: templatePrompt("context/effective-access.md", [
    "folders",
    "permissions",
    "memory"
  ]),
  spaceAuthority: fixedPrompt("context/space-authority.md"),
  spaceThreads: fixedPrompt("context/space-threads.md"),
  spaceNavigation: fixedPrompt("context/space-navigation.md"),
  capture: fixedPrompt("context/capture.md"),
  aside: fixedPrompt("context/aside.md"),
  onboarding: fixedPrompt("context/onboarding.md"),
  onboardingKickoff: fixedPrompt("chat/onboarding-kickoff.md"),
  automationFork: fixedPrompt("context/automation-fork.md"),
  automationReportElsewhere: fixedPrompt(
    "context/automation-report-elsewhere.md",
    withMonitorVerdict
  ),
  threadStatus: fixedPrompt("context/thread-status.md"),
  localInstructions: templatePrompt("context/local-instructions.md", ["root"]),
  localInstructionsTruncated: fixedPrompt("context/local-instructions-truncated.md")
})

export const renderAgentRolePrompt = (
  agent:
    | { readonly mode: "research" }
    | { readonly mode: "work" }
    | {
        readonly mode: "code"
        readonly workspace: { readonly root: string; readonly cwd: string }
      },
  task: string
): string => {
  let heading = "Agent role"
  let taskHeading = "Task"
  let body: string
  if (agent.mode === AGENT_MODE.work) {
    heading = "Worker role"
    taskHeading = "Request"
    body =
      "Carry out the authorized request within inherited permissions. You cannot start Tasks; say in your result when the work needs one. Read current state before changing it. A tool that needs approval raises the card when you call it; do not alter standing settings or create automations to expand your authority."
  } else if (agent.mode === AGENT_MODE.research) {
    body = [
      "You are a research agent.",
      "- Inspect the available evidence and report what it supports.",
      "- Do not modify files or run shell commands.",
      "- Separate verified findings from uncertainty."
    ].join("\n")
  } else {
    body = [
      "You are a code agent: write and test code fast in this project.",
      `Working directory: ${JSON.stringify(agent.workspace.cwd)}`,
      `Sandbox root: ${JSON.stringify(agent.workspace.root)}`,
      "- Your commands write only inside the sandbox root and temp; exec_command says when to rerun one with network or host access. Never work around the sandbox; if access is declined, report what it blocked.",
      "- Inspect the current state before editing.",
      "- Preserve unrelated changes.",
      "- Stay within the files your task names; the checkout may be shared.",
      "- Make and verify the requested change."
    ].join("\n")
  }
  return (
    joinPromptSections([
      renderPromptSection(heading, body),
      renderPromptSection(taskHeading, task)
    ]) ?? task
  )
}
