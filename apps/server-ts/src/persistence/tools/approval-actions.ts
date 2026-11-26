import {
  APPROVAL_ACTION_DECISION,
  APPROVAL_ACTION_KIND,
  APPROVAL_ALTERNATIVE,
  APPROVAL_FIELD_LABEL,
  DECISION_ROUTE_SOURCE,
  EDITABLE_KIND,
  PRESENTATION_TEXT,
  VERIFY_OUTCOME_ACTION,
  type ApprovalActionOption,
  type ApprovalActionsDescriptor,
  type ApprovalAlternative,
  type ApprovalPresentation,
  type ApprovalStandingDecision,
  type DecisionRouteSource,
  type PresentationText
} from "@arden-hq/protocol/chat"
import { DECISION_WORD } from "@arden-hq/protocol/permissions"
import { RULE_SAVED_IN, type RuleSavedIn } from "@arden-hq/protocol/runs"
import {
  LEGACY_TOOL_DISPLAY,
  TOOL_DISPLAY_CARD,
  TOOL_DISPLAY_MAIL,
  toolDisplayFact,
  type ToolDisplay,
  type ToolDisplayCard,
  type ToolDisplayMail
} from "@arden-hq/protocol/tools"
import { namedTool } from "@arden-hq/protocol/views"
import { quoted } from "@arden-hq/std/count"
import { WEB_PROTOCOL } from "@arden-hq/std/url"
import { fitsCard } from "@arden-hq/std/vault-key"

export interface ApprovalActionsInput {
  readonly toolName: string
  readonly action: string
  readonly kind?: string
  readonly source: DecisionRouteSource
  readonly preview: string | null
  readonly diff: string | null
  readonly presentation: ApprovalPresentation | undefined
  readonly rulePlaces: ReadonlyArray<RuleSavedIn>
  readonly canAttachFolderToSpace: boolean
}

const TOOL_OUTCOME_KIND = "tool_outcome"

const FILE_CHANGE_VERB = {
  create: "Create",
  replace: "Replace",
  edit: "Edit"
} as const

type FileChangeVerb = (typeof FILE_CHANGE_VERB)[keyof typeof FILE_CHANGE_VERB]

const FILE_CHANGE_PREVIEW = /^(Create|Replace|Edit) (\S.*)$/

const SERVER_TOOL_DISPLAY: Readonly<Record<string, ToolDisplay>> = {
  ...LEGACY_TOOL_DISPLAY,
  email_draft: [{ fact: "mail", value: TOOL_DISPLAY_MAIL.draft }],
  calendar_create_event: [{ fact: "card", value: TOOL_DISPLAY_CARD.calendar }],
  calendar_edit_event: [{ fact: "card", value: TOOL_DISPLAY_CARD.calendar }],
  calendar_delete_event: [{ fact: "card", value: TOOL_DISPLAY_CARD.calendar }],
  calendar_respond: [{ fact: "card", value: TOOL_DISPLAY_CARD.calendar }],
  mac_calendar_create_event: [{ fact: "card", value: TOOL_DISPLAY_CARD.calendar }],
  mac_calendar_edit_event: [{ fact: "card", value: TOOL_DISPLAY_CARD.calendar }],
  mac_calendar_delete_event: [{ fact: "card", value: TOOL_DISPLAY_CARD.calendar }],
  mac_reminders_create: [{ fact: "card", value: TOOL_DISPLAY_CARD.calendar }],
  mac_reminders_edit: [{ fact: "card", value: TOOL_DISPLAY_CARD.calendar }],
  mac_reminders_complete: [{ fact: "card", value: TOOL_DISPLAY_CARD.calendar }],
  mac_reminders_delete: [{ fact: "card", value: TOOL_DISPLAY_CARD.calendar }],
  vault_use_key: [{ fact: "card", value: TOOL_DISPLAY_CARD.vaultKeyUse }],
  vault_ask_key: [{ fact: "card", value: TOOL_DISPLAY_CARD.vaultKeyAsk }],
  vault_pay: [{ fact: "card", value: TOOL_DISPLAY_CARD.vaultCardPay }],
  vault_allow_payment_frame: [{ fact: "card", value: TOOL_DISPLAY_CARD.vaultCardFrame }]
}

const presentationText = (text: PresentationText | undefined): string | undefined =>
  text?.kind === PRESENTATION_TEXT.text ? text.text : undefined

const fieldValue = (presentation: ApprovalPresentation, label: string): string | undefined =>
  presentation.fields.find((field) => field.label === label)?.value

const originHost = (value: string | undefined): string | undefined => {
  if (value === undefined || !URL.canParse(value)) return undefined
  const url = new URL(value)
  return url.origin === value ? url.host : undefined
}

const isValidSiteSecret = (
  card: ToolDisplayCard | undefined,
  presentation: ApprovalPresentation | undefined
): boolean => {
  if (card !== TOOL_DISPLAY_CARD.siteSecret || presentation === undefined) return false
  const origin = fieldValue(presentation, APPROVAL_FIELD_LABEL.site)
  const name = fieldValue(presentation, APPROVAL_FIELD_LABEL.secret)
  if (origin === undefined || name === undefined || !URL.canParse(origin)) return false
  const url = new URL(origin)
  const web = url.protocol === WEB_PROTOCOL.https || url.protocol === WEB_PROTOCOL.http
  return web && url.origin === origin
}

const isValidVaultKeyAsk = (
  card: ToolDisplayCard | undefined,
  presentation: ApprovalPresentation | undefined
): boolean => {
  if (card !== TOOL_DISPLAY_CARD.vaultKeyAsk || presentation === undefined) return false
  const name = fieldValue(presentation, APPROVAL_FIELD_LABEL.key)
  const sendTo = fieldValue(presentation, APPROVAL_FIELD_LABEL.sendTo)
  if (name === undefined || sendTo === undefined) return false
  const addresses = sendTo
    .split(",")
    .map((address) => address.trim())
    .filter((address) => address.length > 0)
  return addresses.length > 0 && fitsCard(addresses)
}

const isValidVaultCard = (
  card: ToolDisplayCard | undefined,
  presentation: ApprovalPresentation | undefined
): boolean => {
  if (
    (card !== TOOL_DISPLAY_CARD.vaultCardPay && card !== TOOL_DISPLAY_CARD.vaultCardFrame) ||
    presentation === undefined
  )
    return false
  const cardLabel = fieldValue(presentation, APPROVAL_FIELD_LABEL.card)
  const cardId = fieldValue(presentation, APPROVAL_FIELD_LABEL.cardId)
  const shop = fieldValue(presentation, APPROVAL_FIELD_LABEL.shop)
  const tabRef = fieldValue(presentation, APPROVAL_FIELD_LABEL.tab)
  if (
    cardLabel === undefined ||
    cardId === undefined ||
    originHost(shop) === undefined ||
    tabRef === undefined
  )
    return false
  if (card === TOOL_DISPLAY_CARD.vaultCardFrame) {
    return originHost(fieldValue(presentation, APPROVAL_FIELD_LABEL.frame)) !== undefined
  }
  const [amount, currency, ...rest] = (
    fieldValue(presentation, APPROVAL_FIELD_LABEL.amount) ?? ""
  ).split(" ")
  return amount !== undefined && currency !== undefined && amount !== "" && rest.length === 0
}

const siteGrantScope = (
  card: ToolDisplayCard | undefined,
  presentation: ApprovalPresentation | undefined
): string | undefined =>
  card === TOOL_DISPLAY_CARD.siteGrant && presentation !== undefined
    ? fieldValue(presentation, APPROVAL_FIELD_LABEL.site)
    : undefined

const savedPlace = (savedIn: RuleSavedIn): string => {
  switch (savedIn.kind) {
    case RULE_SAVED_IN.space:
      return `in ${savedIn.name}`
    case RULE_SAVED_IN.system:
      return "in Arden's own jobs"
    case RULE_SAVED_IN.everywhere:
      return "everywhere"
  }
}

const savedPlaceLabel = (savedIn: RuleSavedIn): string => {
  const words = savedPlace(savedIn)
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}`
}

const patchHasContent = (diff: string, created: boolean): boolean => {
  let inHunk = false
  let hasChanged = false
  let addedContent = ""
  for (const line of diff.split(/\r?\n/u)) {
    if (line.startsWith("@@")) {
      inHunk = true
      continue
    }
    if (line.startsWith("diff --git ") || line.startsWith("--- ") || line.startsWith("+++ ")) {
      inHunk = false
      continue
    }
    if (!inHunk) continue
    if (line.startsWith("+")) {
      hasChanged = true
      addedContent += line.slice(1)
    } else if (line.startsWith("-")) {
      hasChanged = true
    } else if (line.startsWith(" ")) {
      addedContent += line.slice(1)
    }
  }
  return created ? addedContent !== "" : hasChanged
}

const fileChangeVerb = (word: string | undefined): FileChangeVerb | undefined =>
  Object.values(FILE_CHANGE_VERB).find((verb) => verb === word)

const fileChangeHeadline = (
  card: ToolDisplayCard | undefined,
  preview: string | null,
  diff: string | null
): string | undefined => {
  if (card !== TOOL_DISPLAY_CARD.fileChange || preview === null || diff === null) return undefined
  const match = FILE_CHANGE_PREVIEW.exec(preview.trim())
  const verb = fileChangeVerb(match?.[1])
  const displayPath = match?.[2]
  if (verb === undefined || displayPath === undefined) return undefined
  if (!patchHasContent(diff, verb === FILE_CHANGE_VERB.create)) return undefined
  const name = displayPath.split(/[\\/]/u).findLast((part) => part.length > 0) ?? displayPath
  return `${verb} ${name}?`
}

const fallbackToolLabel = (toolName: string): string =>
  namedTool({ name: toolName.replace(/^mcp__[^_]+__/u, ""), displayName: null })

const computeHeadline = ({
  verifiesOutcome,
  card,
  preview,
  diff,
  presentation,
  toolName
}: {
  readonly verifiesOutcome: boolean
  readonly card: ToolDisplayCard | undefined
  readonly preview: string | null
  readonly diff: string | null
  readonly presentation: ApprovalPresentation | undefined
  readonly toolName: string
}): string => {
  if (verifiesOutcome) return "Did this tool complete?"
  const fileLine = fileChangeHeadline(card, preview, diff)
  if (fileLine !== undefined) return fileLine
  if (presentation !== undefined && presentation.title.length > 0) return presentation.title
  return `${DECISION_WORD.allow} ${quoted(fallbackToolLabel(toolName))}?`
}

const computeLabels = ({
  verifiesOutcome,
  mail,
  card,
  presentation,
  siteSecret,
  vaultKeyAsk,
  vaultCard
}: {
  readonly verifiesOutcome: boolean
  readonly mail: ToolDisplayMail | undefined
  readonly card: ToolDisplayCard | undefined
  readonly presentation: ApprovalPresentation | undefined
  readonly siteSecret: boolean
  readonly vaultKeyAsk: boolean
  readonly vaultCard: boolean
}): { readonly approve: string; readonly reject: string } => {
  if (verifiesOutcome) return { approve: "It completed", reject: "It did not complete" }
  if (mail !== undefined) {
    return {
      approve: presentationText(presentation?.approve_label) ?? "Send",
      reject: presentationText(presentation?.reject_label) ?? "Discard"
    }
  }
  if (card === TOOL_DISPLAY_CARD.calendar) {
    return {
      approve: presentationText(presentation?.approve_label) ?? "Create",
      reject: presentationText(presentation?.reject_label) ?? "Cancel"
    }
  }
  if (siteSecret || vaultKeyAsk || vaultCard) {
    return {
      approve: presentationText(presentation?.approve_label) ?? DECISION_WORD.allowOnce,
      reject: presentationText(presentation?.reject_label) ?? DECISION_WORD.deny
    }
  }
  return { approve: DECISION_WORD.allowOnce, reject: DECISION_WORD.deny }
}

const computeStanding = ({
  verifiesOutcome,
  source,
  card,
  presentation,
  siteSecret,
  vaultCard,
  canAttachFolderToSpace,
  rulePlaces
}: {
  readonly verifiesOutcome: boolean
  readonly source: DecisionRouteSource
  readonly card: ToolDisplayCard | undefined
  readonly presentation: ApprovalPresentation | undefined
  readonly siteSecret: boolean
  readonly vaultCard: boolean
  readonly canAttachFolderToSpace: boolean
  readonly rulePlaces: ReadonlyArray<RuleSavedIn>
}): ReadonlyArray<ApprovalActionOption<ApprovalStandingDecision>> => {
  if (verifiesOutcome || siteSecret || vaultCard) return []
  const blocking = source !== DECISION_ROUTE_SOURCE.deferred
  if (blocking && canAttachFolderToSpace) {
    return [{ label: "In this Space", decision: APPROVAL_ACTION_DECISION.allowForSpace }]
  }
  if (rulePlaces.length > 0) {
    const covers = presentationText(presentation?.grant_rule)
    return rulePlaces.map((place) => ({
      label: covers === undefined ? savedPlaceLabel(place) : `${covers} ${savedPlace(place)}`,
      decision:
        place.kind === RULE_SAVED_IN.everywhere
          ? APPROVAL_ACTION_DECISION.alwaysAllowEverywhere
          : APPROVAL_ACTION_DECISION.alwaysAllow
    }))
  }
  if (blocking) {
    const site = siteGrantScope(card, presentation)
    if (site !== undefined) {
      return [{ label: site, decision: APPROVAL_ACTION_DECISION.alwaysAllow }]
    }
  }
  return []
}

const computeAlternative = ({
  verifiesOutcome,
  mail,
  presentation
}: {
  readonly verifiesOutcome: boolean
  readonly mail: ToolDisplayMail | undefined
  readonly presentation: ApprovalPresentation | undefined
}): ApprovalAlternative =>
  !verifiesOutcome && mail !== undefined && presentation?.editable.kind === EDITABLE_KIND.mailDraft
    ? {
        kind: APPROVAL_ALTERNATIVE.offered,
        label: "Save draft",
        decision: APPROVAL_ACTION_DECISION.saveDraft
      }
    : { kind: APPROVAL_ALTERNATIVE.none }

export const buildApprovalActions = (input: ApprovalActionsInput): ApprovalActionsDescriptor => {
  const display = SERVER_TOOL_DISPLAY[input.toolName]
  const mail = toolDisplayFact(display, "mail")
  const card = toolDisplayFact(display, "card")
  const verifiesOutcome = input.action === VERIFY_OUTCOME_ACTION || input.kind === TOOL_OUTCOME_KIND
  const siteSecret = isValidSiteSecret(card, input.presentation)
  const vaultKeyAsk = isValidVaultKeyAsk(card, input.presentation)
  const vaultCard = isValidVaultCard(card, input.presentation)
  const labels = computeLabels({
    verifiesOutcome,
    mail,
    card,
    presentation: input.presentation,
    siteSecret,
    vaultKeyAsk,
    vaultCard
  })
  return {
    kind: verifiesOutcome ? APPROVAL_ACTION_KIND.outcome : APPROVAL_ACTION_KIND.permission,
    headline: computeHeadline({
      verifiesOutcome,
      card,
      preview: input.preview,
      diff: input.diff,
      presentation: input.presentation,
      toolName: input.toolName
    }),
    primary: { label: labels.approve, decision: APPROVAL_ACTION_DECISION.approve },
    reject: { label: labels.reject, decision: APPROVAL_ACTION_DECISION.reject },
    standing: computeStanding({
      verifiesOutcome,
      source: input.source,
      card,
      presentation: input.presentation,
      siteSecret,
      vaultCard,
      canAttachFolderToSpace: input.canAttachFolderToSpace,
      rulePlaces: input.rulePlaces
    }),
    alternative: computeAlternative({
      verifiesOutcome,
      mail,
      presentation: input.presentation
    }),
    editable:
      !verifiesOutcome &&
      input.presentation !== undefined &&
      input.presentation.editable.kind !== EDITABLE_KIND.fixed
  }
}
