import { countOf, groupedCount } from "@arden-hq/std/count"
import { sameJson } from "@arden-hq/std/json"
import type { ToolApprovalContext, ToolContext } from "@arden-hq/loop"
import {
  APP_EVENT,
  AUTOMATION_HISTORY,
  TRIGGER_TYPE,
  automationEnabledWord,
  freshTriggerIds,
  type Automation,
  type AutomationHistory,
  type McpEventSelector
} from "@arden-hq/protocol/automations"
import { EDITABLE_KIND } from "@arden-hq/protocol/chat"
import { DEFAULT_APPROVAL_MODE } from "@arden-hq/protocol/permissions"
import { personalAutomationTriggers } from "../automations/schedule.js"
import type { PromptWriter } from "../persistence/automations/catalog.js"
import { InvalidAutomationScheduleError } from "../persistence/automations/model.js"
import type { ModelStore } from "../persistence/models/store.js"
import type { ApprovalPresentationDraft } from "../persistence/tools/approval-draft.js"
import type { ServerApprovalEdits } from "./approval-edits.js"
import { cooldownMinutes, descriptionText, historyOf, modelId } from "./automation-tool-data.js"
import {
  CREATE_CHAT,
  type CreateChat,
  type CreateParametersSchema,
  type UpdateParametersSchema
} from "./automation-tool-schema.js"
import { cardTriggerWords, storedTriggerWords } from "./automation-tool-text.js"
import {
  CONVERSION,
  cardTriggers,
  newTriggerInput,
  toolTriggerInput,
  toolTriggerSpecs
} from "./automation-tool-triggers.js"
import type { ServerApprovalPrompt } from "./define.js"
import { APPROVAL_MODE_LABEL } from "./onboarding.js"
import type { ServerRunContext } from "./run-context.js"
import {
  approvalCard,
  approvalPresentation,
  changeField,
  jsonArguments,
  runTool
} from "./tool-kit.js"

type CreateInput = typeof CreateParametersSchema.Type
type UpdateChanges = (typeof UpdateParametersSchema.Type)["changes"]

const CREATE_EDITABLE_FIELDS = [
  "name",
  "triggers",
  "chat",
  "chat_ref",
  "approval_mode",
  "model",
  "prompt"
] as const

export const createChatWhere = (
  where: CreateChat | undefined,
  chatRef: string | undefined
): CreateChat | undefined => where ?? (chatRef === undefined ? CREATE_CHAT.own : undefined)

const isOwnChat = (input: Pick<CreateInput, "chat" | "chat_ref">): boolean =>
  createChatWhere(input.chat, input.chat_ref) === CREATE_CHAT.own

const destinationLabel = (where: CreateChat | undefined, chatRef: string | undefined): string => {
  if (chatRef !== undefined) return chatRef
  return createChatWhere(where, chatRef) === CREATE_CHAT.current ? "This chat" : "Its own chat"
}

const createWords = (triggers: CreateInput["triggers"]): string =>
  cardTriggerWords(
    [],
    cardTriggers(triggers, newTriggerInput, () => undefined)
  )

export const createConflict = (input: CreateInput): string | undefined => {
  const specs = toolTriggerSpecs(input.triggers)
  if (specs.kind === CONVERSION.refused) return specs.message
  try {
    personalAutomationTriggers(freshTriggerIds(specs.triggers).triggers)
  } catch (error) {
    if (error instanceof InvalidAutomationScheduleError) return error.message
    throw error
  }
  if (input.chat === CREATE_CHAT.own && input.chat_ref !== undefined)
    return "Choose chat=own or a chat_ref, not both"
  if (input.approval_mode !== undefined && !isOwnChat(input))
    return "An Automation in one of the user's chats uses that chat's action mode: omit approval_mode, or give it a chat of its own (omit chat)"
  return undefined
}

const createModelLabel = async (
  input: CreateInput,
  models: ModelStore["Service"],
  signal: AbortSignal
): Promise<string> => {
  if (input.model != null) return input.model
  if (input.history === AUTOMATION_HISTORY.chat && !isOwnChat(input)) return "The chat's own model"
  const settings = await runTool(models.snapshot(), signal, "Model unavailable")
  return `${settings.roleOverrides.background.modelId}, Background`
}

const modeWords = (input: CreateInput): string =>
  isOwnChat(input)
    ? APPROVAL_MODE_LABEL[input.approval_mode ?? DEFAULT_APPROVAL_MODE]
    : "the chat's own"

export const CREATE_APPROVAL_EDITS: ServerApprovalEdits<CreateInput> = {
  fields: CREATE_EDITABLE_FIELDS,
  check: createConflict,
  describe: (requested, edited) => {
    const diff = (field: keyof CreateInput) => !sameJson(requested[field], edited[field])
    const rows: ReadonlyArray<readonly [boolean, string, string, string, string]> = [
      [diff("name"), "name", "Name", `"${requested.name}"`, `"${edited.name}"`],
      [
        diff("triggers"),
        "triggers",
        "When",
        createWords(requested.triggers),
        createWords(edited.triggers)
      ],
      [
        diff("chat") || diff("chat_ref"),
        "chat",
        "Reports to",
        destinationLabel(requested.chat, requested.chat_ref),
        destinationLabel(edited.chat, edited.chat_ref)
      ],
      [
        modeWords(requested) !== modeWords(edited),
        "approval_mode",
        "Action mode",
        modeWords(requested),
        modeWords(edited)
      ],
      [
        diff("model"),
        "model",
        "Model",
        requested.model ?? "the Background model",
        edited.model ?? "the Background model"
      ],
      [
        diff("prompt"),
        "prompt",
        "Instructions",
        `your ${countOf(requested.prompt.length, "character")}`,
        `the user's ${countOf(edited.prompt.length, "character")}, saved as written (read them with automation_list)`
      ]
    ]
    return rows.flatMap(([changed, field, label, from, to]) =>
      changed ? [{ field, label, from, to }] : []
    )
  }
}

export const promptWriterOf = (approval: ToolApprovalContext | undefined): PromptWriter =>
  approval === undefined || approval.reviewer === true ? "agent" : "owner"

export const createCardOf =
  (services: {
    readonly models: ModelStore["Service"]
  }): ((input: CreateInput, ctx: ToolContext<ServerRunContext>) => Promise<ServerApprovalPrompt>) =>
  async (input, ctx) => {
    let actionMode = "Same as that chat"
    if (isOwnChat(input))
      actionMode = APPROVAL_MODE_LABEL[input.approval_mode ?? DEFAULT_APPROVAL_MODE]
    else if (input.chat_ref === undefined)
      actionMode = `${APPROVAL_MODE_LABEL[ctx.run.approvalMode]}, same as this chat`
    return approvalCard({
      preview: "Create this Automation.",
      title: "Create an automation?",
      subject: input.name,
      fields: [
        ["About", input.description],
        ["When", createWords(input.triggers)],
        ["Reports to", destinationLabel(input.chat, input.chat_ref)],
        ["History", input.history === AUTOMATION_HISTORY.chat ? "Reads the chat" : "Starts fresh"],
        ["Reads", input.reads],
        ["Won’t", input.will_not],
        ["Action mode", actionMode],
        ["Model", await createModelLabel(input, services.models, ctx.signal)]
      ],
      body: { label: "Instructions", text: input.prompt },
      approve_label: "Create",
      editable: {
        kind: EDITABLE_KIND.arguments,
        fields: CREATE_EDITABLE_FIELDS,
        arguments: jsonArguments(input)
      }
    })
  }

const HISTORY_WORDS: Record<AutomationHistory, string> = {
  chat: "Reads the chat",
  fresh: "Starts fresh"
}
const historyWords = (history: AutomationHistory | null): string =>
  history === null ? "Set by the system" : HISTORY_WORDS[history]
const cooldownWords = (minutes: number | null): string =>
  minutes === null ? "None" : `${minutes} min`

const storedApp =
  (current: Automation) =>
  (id: string): McpEventSelector | undefined => {
    const trigger = current.triggers.find((candidate) => candidate.id === id)
    return trigger?.type === TRIGGER_TYPE.event && trigger.event_type === APP_EVENT
      ? trigger.mcp_event
      : undefined
  }

const updateBody = (current: Automation, changes: UpdateChanges) => {
  if (changes.event_handler != null) return { label: "Event handler", text: changes.event_handler }
  if (changes.prompt === undefined) return undefined
  return {
    label: "Instructions",
    text: changes.prompt,
    ...(current.prompt === changes.prompt ? {} : { before: current.prompt })
  }
}

export const updateCard = (
  current: Automation,
  changes: UpdateChanges
): ApprovalPresentationDraft =>
  approvalPresentation({
    title: "Change an automation?",
    subject: current.name,
    fields: [
      changes.reset_to_default !== undefined && [
        "Reset",
        `${changes.reset_to_default} to its default`
      ],
      changes.enabled !== undefined &&
        changeField(
          "Status",
          automationEnabledWord(current.enabled),
          automationEnabledWord(changes.enabled)
        ),
      changes.name !== undefined && changeField("Name", current.name, changes.name),
      changes.description !== undefined &&
        changeField("About", descriptionText(current) ?? "None", changes.description ?? "None"),
      changes.triggers !== undefined &&
        changeField(
          "When",
          storedTriggerWords(current.triggers),
          cardTriggerWords(
            current.triggers,
            cardTriggers(changes.triggers, toolTriggerInput, storedApp(current))
          )
        ),
      (changes.chat !== undefined || changes.chat_ref !== undefined) && [
        "Reports to",
        destinationLabel(changes.chat, changes.chat_ref)
      ],
      changes.history !== undefined &&
        changeField("History", historyWords(historyOf(current)), historyWords(changes.history)),
      changes.model !== undefined &&
        changeField(
          "Model",
          modelId(current) ?? "Background model",
          changes.model ?? "Background model"
        ),
      changes.action_mode !== undefined && [
        "Action mode",
        APPROVAL_MODE_LABEL[changes.action_mode]
      ],
      changes.cooldown_minutes !== undefined &&
        changeField(
          "Cooldown",
          cooldownWords(cooldownMinutes(current)),
          cooldownWords(changes.cooldown_minutes)
        ),
      changes.pause_at_percent !== undefined && [
        "Pause at",
        changes.pause_at_percent === null ? "No limit" : `${changes.pause_at_percent}% of plan`
      ],
      changes.max_tokens_per_run !== undefined && [
        "Tokens per run",
        changes.max_tokens_per_run === null ? "No limit" : groupedCount(changes.max_tokens_per_run)
      ],
      changes.event_handler === null && ["Event handler", "Remove"]
    ],
    body: updateBody(current, changes),
    approve_label: "Save"
  })
