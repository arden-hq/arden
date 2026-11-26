import {
  APPROVAL_ACTION_DECISION,
  APPROVAL_ACTION_KIND,
  APPROVAL_ALTERNATIVE,
  APPROVAL_CARD_DETAIL,
  APPROVAL_FIELD_LABEL,
  APPROVAL_VAULT_KEY_MODE,
  DECISION_ROUTE_SOURCE,
  EDITABLE_KIND,
  VERIFY_OUTCOME_ACTION,
  type ApprovalActionOption,
  type ApprovalActionsDescriptor,
  type ApprovalAlternative,
  type ApprovalPresentation,
  type ApprovalStandingDecision,
  type DecisionRouteSource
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
import {
  computeApprovalDetail,
  fieldValue,
  parseFileChange,
  presentationText
} from "./approval-detail.js"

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

const fallbackToolLabel = (toolName: string): string =>
  namedTool({ name: toolName.replace(/^mcp__[^_]+__/u, ""), displayName: null })

const computeHeadline = ({
  verifiesOutcome,
  fileHeadline,
  presentation,
  toolName
}: {
  readonly verifiesOutcome: boolean
  readonly fileHeadline: string | undefined
  readonly presentation: ApprovalPresentation | undefined
  readonly toolName: string
}): string => {
  if (verifiesOutcome) return "Did this tool complete?"
  if (fileHeadline !== undefined) return fileHeadline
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
  const fileChange = parseFileChange(card, input.preview, input.diff)
  const detail = computeApprovalDetail({
    verifiesOutcome,
    mail,
    card,
    presentation: input.presentation,
    fileChange: fileChange?.detail
  })
  const siteSecret = detail.kind === APPROVAL_CARD_DETAIL.siteSecret
  const vaultKeyAsk =
    detail.kind === APPROVAL_CARD_DETAIL.vaultKey && detail.mode === APPROVAL_VAULT_KEY_MODE.ask
  const vaultCard =
    detail.kind === APPROVAL_CARD_DETAIL.vaultCardPay ||
    detail.kind === APPROVAL_CARD_DETAIL.vaultCardFrame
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
      fileHeadline: fileChange?.headline,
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
      input.presentation.editable.kind !== EDITABLE_KIND.fixed,
    allows_shortcut: !verifiesOutcome && !siteSecret && !vaultKeyAsk && !vaultCard,
    detail
  }
}
