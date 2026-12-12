import { PROMPTS } from "../prompts/catalog.js"
import { joinPromptSections, renderPromptSection } from "../prompts/format.js"

const UNTRUSTED_DATA_RULE = PROMPTS.untrustedDataRule

export const withUntrustedDataRule = (instructions: string): string => {
  if (instructions.includes(UNTRUSTED_DATA_RULE)) return instructions
  if (instructions.includes("## Trust boundary")) {
    return `${instructions.trimEnd()}\n${UNTRUSTED_DATA_RULE}`
  }
  const prompt = joinPromptSections([
    instructions,
    renderPromptSection("Trust boundary", UNTRUSTED_DATA_RULE)
  ])
  if (prompt === undefined) throw new Error("Model instructions must not be empty")
  return prompt
}

export type ChatReplyMode = "messages" | "markers"

export const baseSystemPrompt = ({
  assistantName,
  tools,
  userFacing,
  replyMode,
  memoryEnabled
}: {
  readonly assistantName: string
  readonly tools: ReadonlySet<string>
  readonly userFacing: boolean
  readonly replyMode: ChatReplyMode | undefined
  readonly memoryEnabled: boolean
}): string => {
  const has = (tool: string) => tools.has(tool)
  const bullets = (sections: ReadonlyArray<string | false>) =>
    sections.map((section) => (section ? `\n${section}` : "")).join("")
  const access = [
    has("permissions_read") && PROMPTS.chatPermissions,
    has("permission_offer") && PROMPTS.chatPermissionOffer,
    ["vault_list", "vault_use_key", "vault_ask_key"].every(has) && PROMPTS.chatVault,
    has("browser_ask_secret") && PROMPTS.chatSecret,
    has("vault_pay") && has("vault_checkout") && PROMPTS.chatPayments
  ]
  const work = [
    has("script_save") && PROMPTS.chatSaveScript,
    userFacing && replyMode !== undefined && has("artifact_save") && PROMPTS.chatSaveArtifact,
    has("task_start") && has("automation_create") && PROMPTS.chatTasks,
    (has("file_write") || has("exec_command")) && PROMPTS.chatScratch
  ]
  const lookup = [
    has("wiki_search") && PROMPTS.chatWikiSearch,
    has("wiki_read_page") && PROMPTS.chatWikiRead,
    ["session_search_transcripts", "session_list", "session_read"].every(has) &&
      PROMPTS.chatTranscripts
  ]
    .filter(Boolean)
    .join("\n")
  const guidance = joinPromptSections([
    has("no_reply") ? PROMPTS.chatReactions : undefined,
    memoryEnabled && lookup ? PROMPTS.chatMemory({ lookup }) : undefined,
    has("skill") ? PROMPTS.chatSkills : undefined,
    userFacing && has("app_open") ? PROMPTS.chatReferences : undefined
  ])
  return PROMPTS.chatBase({
    assistant_name: JSON.stringify(assistantName),
    surface: userFacing ? " on their Mac" : "",
    desktop_voice: bullets([
      userFacing && replyMode !== undefined && PROMPTS.desktopVoice,
      userFacing && replyMode === "messages" && PROMPTS.structuredReply,
      userFacing && replyMode === "markers" && PROMPTS.bubbleBreak
    ]),
    access: bullets(access),
    work: bullets(work),
    guidance: guidance === undefined ? "" : `${guidance}\n\n`,
    untrusted_data_rule: UNTRUSTED_DATA_RULE
  })
}
