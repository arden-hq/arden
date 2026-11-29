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
  type ApprovalPresentation,
  type ApprovalStandingDecision,
  type DecisionRouteSource
} from "@arden-hq/protocol/chat"
import { DECISION_WORD } from "@arden-hq/protocol/permissions"
import { RULE_SAVED_IN, type RuleSavedIn } from "@arden-hq/protocol/runs"
import {
  TOOL_DISPLAY_BY_NAME,
  TOOL_DISPLAY_CARD,
  TOOL_DISPLAY_MAIL,
  toolDisplayFact,
  type ToolDisplay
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

const CAL_CARD: ToolDisplay = [{ fact: "card", value: TOOL_DISPLAY_CARD.calendar }]
const CAL_TOOLS =
  "calendar_create_event calendar_edit_event calendar_delete_event calendar_respond mac_calendar_create_event mac_calendar_edit_event mac_calendar_delete_event mac_reminders_create mac_reminders_edit mac_reminders_complete mac_reminders_delete"

export const SERVER_TOOL_DISPLAY: Readonly<Record<string, ToolDisplay>> = {
  ...TOOL_DISPLAY_BY_NAME,
  ...Object.fromEntries(CAL_TOOLS.split(" ").map((t) => [t, CAL_CARD])),
  email_draft: [{ fact: "mail", value: TOOL_DISPLAY_MAIL.draft }],
  vault_use_key: [{ fact: "card", value: TOOL_DISPLAY_CARD.vaultKeyUse }],
  vault_ask_key: [{ fact: "card", value: TOOL_DISPLAY_CARD.vaultKeyAsk }],
  vault_pay: [{ fact: "card", value: TOOL_DISPLAY_CARD.vaultCardPay }],
  vault_allow_payment_frame: [{ fact: "card", value: TOOL_DISPLAY_CARD.vaultCardFrame }]
}

const savedPlace = (s: RuleSavedIn): string => {
  switch (s.kind) {
    case RULE_SAVED_IN.space:
      return `in ${s.name}`
    case RULE_SAVED_IN.system:
      return "in Arden's own jobs"
    case RULE_SAVED_IN.everywhere:
      return "everywhere"
  }
}

export const buildApprovalActions = (input: ApprovalActionsInput): ApprovalActionsDescriptor => {
  const { presentation: p } = input
  const display = SERVER_TOOL_DISPLAY[input.toolName]
  const mail = toolDisplayFact(display, "mail")
  const card = toolDisplayFact(display, "card")
  const verifiesOutcome = input.action === VERIFY_OUTCOME_ACTION || input.kind === "tool_outcome"
  const fileChange = parseFileChange(card, input.preview, input.diff)
  const detail = computeApprovalDetail({
    verifiesOutcome,
    mail,
    card,
    presentation: p,
    fileChange: fileChange?.detail
  })
  const siteSecret = detail.kind === APPROVAL_CARD_DETAIL.siteSecret
  const vaultKeyAsk =
    detail.kind === APPROVAL_CARD_DETAIL.vaultKey && detail.mode === APPROVAL_VAULT_KEY_MODE.ask
  const vaultCard =
    detail.kind === APPROVAL_CARD_DETAIL.vaultCardPay ||
    detail.kind === APPROVAL_CARD_DETAIL.vaultCardFrame

  let approve: string = DECISION_WORD.allowOnce
  let reject: string = DECISION_WORD.deny
  if (verifiesOutcome) {
    approve = "It completed"
    reject = "It did not complete"
  } else if (mail !== undefined) {
    approve = presentationText(p?.approve_label) ?? "Send"
    reject = presentationText(p?.reject_label) ?? "Discard"
  } else if (card === TOOL_DISPLAY_CARD.calendar) {
    approve = presentationText(p?.approve_label) ?? "Create"
    reject = presentationText(p?.reject_label) ?? "Cancel"
  } else if (siteSecret || vaultKeyAsk || vaultCard) {
    approve = presentationText(p?.approve_label) ?? DECISION_WORD.allowOnce
    reject = presentationText(p?.reject_label) ?? DECISION_WORD.deny
  }

  let headline: string
  if (verifiesOutcome) headline = "Did this tool complete?"
  else if (fileChange !== undefined) headline = fileChange.headline
  else if (p !== undefined && p.title.length > 0) headline = p.title
  else
    headline = `${DECISION_WORD.allow} ${quoted(namedTool({ name: input.toolName.replace(/^mcp__[^_]+__/u, ""), displayName: null }))}?`

  let standing: ReadonlyArray<ApprovalActionOption<ApprovalStandingDecision>> = []
  if (!verifiesOutcome && !siteSecret && !vaultCard) {
    const blocking = input.source !== DECISION_ROUTE_SOURCE.deferred
    if (blocking && input.canAttachFolderToSpace) {
      standing = [{ label: "In this Space", decision: APPROVAL_ACTION_DECISION.allowForSpace }]
    } else if (input.rulePlaces.length > 0) {
      const covers = presentationText(p?.grant_rule)
      standing = input.rulePlaces.map((place) => {
        const w = savedPlace(place)
        return {
          label:
            covers === undefined ? `${w.charAt(0).toUpperCase()}${w.slice(1)}` : `${covers} ${w}`,
          decision:
            place.kind === RULE_SAVED_IN.everywhere
              ? APPROVAL_ACTION_DECISION.alwaysAllowEverywhere
              : APPROVAL_ACTION_DECISION.alwaysAllow
        }
      })
    } else if (blocking && card === TOOL_DISPLAY_CARD.siteGrant && p !== undefined) {
      const site = fieldValue(p, APPROVAL_FIELD_LABEL.site)
      if (site !== undefined)
        standing = [{ label: site, decision: APPROVAL_ACTION_DECISION.alwaysAllow }]
    }
  }

  return {
    kind: verifiesOutcome ? APPROVAL_ACTION_KIND.outcome : APPROVAL_ACTION_KIND.permission,
    headline,
    primary: { label: approve, decision: APPROVAL_ACTION_DECISION.approve },
    reject: { label: reject, decision: APPROVAL_ACTION_DECISION.reject },
    standing,
    alternative:
      !verifiesOutcome && mail !== undefined && p?.editable.kind === EDITABLE_KIND.mailDraft
        ? {
            kind: APPROVAL_ALTERNATIVE.offered,
            label: "Save draft",
            decision: APPROVAL_ACTION_DECISION.saveDraft
          }
        : { kind: APPROVAL_ALTERNATIVE.none },
    editable: !verifiesOutcome && p !== undefined && p.editable.kind !== EDITABLE_KIND.fixed,
    allows_shortcut: !verifiesOutcome && !siteSecret && !vaultKeyAsk && !vaultCard,
    detail
  }
}
