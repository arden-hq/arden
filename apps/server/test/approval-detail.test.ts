import {
  APPROVAL_ACTION_DECISION,
  APPROVAL_ACTION_KIND,
  APPROVAL_ALTERNATIVE,
  APPROVAL_CARD_DETAIL,
  APPROVAL_FIELD_LABEL,
  APPROVAL_VAULT_KEY_MODE,
  DECISION_ROUTE_SOURCE,
  EDITABLE_KIND,
  VERIFY_OUTCOME_ACTION
} from "@arden-hq/protocol/chat"
import { ApprovalActionsDescriptorSchema } from "@arden-hq/protocol/effect/chat"
import { DECISION_WORD } from "@arden-hq/protocol/permissions"
import { RULE_SAVED_IN } from "@arden-hq/protocol/runs"
import { Schema } from "effect"
import { describe, expect, it } from "vitest"
import { buildApprovalActions } from "../src/persistence/tools/approval-actions.js"
import {
  wireApprovalPresentation,
  type ApprovalPresentationDraft
} from "../src/persistence/tools/approval-draft.js"

const baseInput = {
  toolName: "exec_command",
  action: "execute",
  source: DECISION_ROUTE_SOURCE.run,
  preview: null,
  diff: null,
  presentation: undefined,
  rulePlaces: [],
  canAttachFolderToSpace: false
} as const

const present = (draft: ApprovalPresentationDraft) => wireApprovalPresentation(draft)
const decodeActions = Schema.decodeUnknownSync(ApprovalActionsDescriptorSchema)

describe("buildApprovalActions detail & shortcut blocking", () => {
  it("builds site secret detail, blocks shortcut, excludes standing choices, and falls back when invalid", () => {
    const actions = buildApprovalActions({
      ...baseInput,
      toolName: "browser_ask_secret",
      action: "read",
      presentation: present({
        title: "Sign in to github.com",
        fields: [
          { label: APPROVAL_FIELD_LABEL.site, value: "https://github.com" },
          { label: APPROVAL_FIELD_LABEL.secret, value: "password" },
          { label: APPROVAL_FIELD_LABEL.reason, value: "Log in to check PRs" }
        ],
        approve_label: "Save password",
        reject_label: "Not now"
      }),
      rulePlaces: [{ kind: RULE_SAVED_IN.everywhere }],
      canAttachFolderToSpace: true
    })

    expect(actions).toEqual({
      kind: APPROVAL_ACTION_KIND.permission,
      headline: "Sign in to github.com",
      primary: { label: "Save password", decision: APPROVAL_ACTION_DECISION.approve },
      reject: { label: "Not now", decision: APPROVAL_ACTION_DECISION.reject },
      standing: [],
      alternative: { kind: APPROVAL_ALTERNATIVE.none },
      editable: false,
      allows_shortcut: false,
      detail: {
        kind: APPROVAL_CARD_DETAIL.siteSecret,
        origin: "https://github.com",
        host: "github.com",
        name: "password",
        purpose: "Log in to check PRs"
      }
    })
    expect(decodeActions(actions)).toEqual(actions)

    const fallbackLabels = buildApprovalActions({
      ...baseInput,
      toolName: "browser_ask_secret",
      action: "read",
      presentation: present({
        title: "Sign in to github.com",
        fields: [
          { label: APPROVAL_FIELD_LABEL.site, value: "https://github.com" },
          { label: APPROVAL_FIELD_LABEL.secret, value: "password" }
        ]
      })
    })
    expect(fallbackLabels.primary.label).toBe(DECISION_WORD.allowOnce)
    expect(fallbackLabels.reject.label).toBe(DECISION_WORD.deny)
    expect(fallbackLabels.allows_shortcut).toBe(false)

    const invalidOrigin = buildApprovalActions({
      ...baseInput,
      toolName: "browser_ask_secret",
      action: "read",
      presentation: present({
        title: "Sign in",
        fields: [
          { label: APPROVAL_FIELD_LABEL.site, value: "ftp://github.com" },
          { label: APPROVAL_FIELD_LABEL.secret, value: "password" }
        ]
      })
    })
    expect(invalidOrigin.detail).toEqual({ kind: APPROVAL_CARD_DETAIL.none })
    expect(invalidOrigin.allows_shortcut).toBe(true)
  })

  it("handles vault key use/ask and vault card pay/frame details, shortcut blocking, and invalid fallbacks", () => {
    const keyUse = buildApprovalActions({
      ...baseInput,
      toolName: "vault_use_key",
      action: "read",
      presentation: present({
        title: "Use your todoist key?",
        fields: [
          { label: APPROVAL_FIELD_LABEL.key, value: "todoist" },
          { label: APPROVAL_FIELD_LABEL.sendTo, value: "api.todoist.com, todoist.com" }
        ]
      }),
      rulePlaces: [{ kind: RULE_SAVED_IN.space, name: "Work" }]
    })
    expect(keyUse.primary.label).toBe(DECISION_WORD.allowOnce)
    expect(keyUse.standing).toEqual([
      { label: "In Work", decision: APPROVAL_ACTION_DECISION.alwaysAllow }
    ])
    expect(keyUse.allows_shortcut).toBe(true)
    expect(keyUse.detail).toEqual({
      kind: APPROVAL_CARD_DETAIL.vaultKey,
      mode: APPROVAL_VAULT_KEY_MODE.use,
      name: "todoist",
      addresses: ["api.todoist.com", "todoist.com"],
      reason: null
    })
    expect(decodeActions(keyUse)).toEqual(keyUse)

    const keyAsk = buildApprovalActions({
      ...baseInput,
      toolName: "vault_ask_key",
      action: "read",
      presentation: present({
        title: "Add a todoist key",
        fields: [
          { label: APPROVAL_FIELD_LABEL.key, value: "todoist" },
          { label: APPROVAL_FIELD_LABEL.sendTo, value: "api.todoist.com" },
          { label: APPROVAL_FIELD_LABEL.reason, value: "Manage tasks" }
        ],
        approve_label: "Save key",
        reject_label: "Not now"
      })
    })
    expect(keyAsk.primary.label).toBe("Save key")
    expect(keyAsk.reject.label).toBe("Not now")
    expect(keyAsk.allows_shortcut).toBe(false)
    expect(keyAsk.detail).toEqual({
      kind: APPROVAL_CARD_DETAIL.vaultKey,
      mode: APPROVAL_VAULT_KEY_MODE.ask,
      name: "todoist",
      addresses: ["api.todoist.com"],
      reason: "Manage tasks"
    })
    expect(decodeActions(keyAsk)).toEqual(keyAsk)

    const cardPay = buildApprovalActions({
      ...baseInput,
      toolName: "vault_pay",
      action: "read",
      presentation: present({
        title: "Pay $84.20 at shop.example.com?",
        fields: [
          { label: APPROVAL_FIELD_LABEL.card, value: "Visa 4242" },
          { label: APPROVAL_FIELD_LABEL.cardId, value: "card-1" },
          { label: APPROVAL_FIELD_LABEL.shop, value: "https://shop.example.com" },
          { label: APPROVAL_FIELD_LABEL.tab, value: "tab-1" },
          { label: APPROVAL_FIELD_LABEL.amount, value: "84.20 USD" },
          { label: APPROVAL_FIELD_LABEL.reason, value: "Hotel booking" }
        ],
        approve_label: "Pay with Touch ID",
        reject_label: DECISION_WORD.deny
      }),
      rulePlaces: [{ kind: RULE_SAVED_IN.everywhere }]
    })
    expect(cardPay.primary.label).toBe("Pay with Touch ID")
    expect(cardPay.reject.label).toBe(DECISION_WORD.deny)
    expect(cardPay.standing).toEqual([])
    expect(cardPay.allows_shortcut).toBe(false)
    expect(cardPay.detail).toEqual({
      kind: APPROVAL_CARD_DETAIL.vaultCardPay,
      card: "Visa 4242",
      card_id: "card-1",
      shop: "https://shop.example.com",
      shop_host: "shop.example.com",
      tab_ref: "tab-1",
      amount: "84.20",
      currency: "USD",
      reason: "Hotel booking"
    })
    expect(decodeActions(cardPay)).toEqual(cardPay)

    const cardFrame = buildApprovalActions({
      ...baseInput,
      toolName: "vault_allow_payment_frame",
      action: "read",
      presentation: present({
        title: "Give your card to js.stripe.com?",
        fields: [
          { label: APPROVAL_FIELD_LABEL.card, value: "Visa 4242" },
          { label: APPROVAL_FIELD_LABEL.cardId, value: "card-1" },
          { label: APPROVAL_FIELD_LABEL.shop, value: "https://shop.example.com" },
          { label: APPROVAL_FIELD_LABEL.tab, value: "tab-1" },
          { label: APPROVAL_FIELD_LABEL.frame, value: "https://js.stripe.com" }
        ],
        approve_label: "Allow frame",
        reject_label: DECISION_WORD.deny
      })
    })
    expect(cardFrame.allows_shortcut).toBe(false)
    expect(cardFrame.standing).toEqual([])
    expect(cardFrame.detail).toEqual({
      kind: APPROVAL_CARD_DETAIL.vaultCardFrame,
      card: "Visa 4242",
      card_id: "card-1",
      shop: "https://shop.example.com",
      shop_host: "shop.example.com",
      tab_ref: "tab-1",
      frame: "https://js.stripe.com",
      frame_host: "js.stripe.com"
    })
    expect(decodeActions(cardFrame)).toEqual(cardFrame)

    const invalidCard = buildApprovalActions({
      ...baseInput,
      toolName: "vault_pay",
      action: "read",
      presentation: present({
        title: "Pay?",
        fields: [{ label: APPROVAL_FIELD_LABEL.card, value: "Visa 4242" }]
      })
    })
    expect(invalidCard.detail).toEqual({ kind: APPROVAL_CARD_DETAIL.none })
    expect(invalidCard.allows_shortcut).toBe(true)
  })

  it("builds automation detail only when editable", () => {
    const editableAutomation = buildApprovalActions({
      ...baseInput,
      toolName: "automation_create",
      action: "write",
      presentation: present({
        title: "Create an automation?",
        fields: [],
        editable: {
          kind: EDITABLE_KIND.arguments,
          fields: ["name", "prompt"],
          arguments: { name: "Daily brief", prompt: "Summarize" }
        }
      })
    })
    expect(editableAutomation.editable).toBe(true)
    expect(editableAutomation.allows_shortcut).toBe(true)
    expect(editableAutomation.detail).toEqual({ kind: APPROVAL_CARD_DETAIL.automation })
    expect(decodeActions(editableAutomation)).toEqual(editableAutomation)

    const fixedAutomation = buildApprovalActions({
      ...baseInput,
      toolName: "automation_create",
      action: "write",
      presentation: present({ title: "Create an automation?", fields: [] })
    })
    expect(fixedAutomation.detail).toEqual({ kind: APPROVAL_CARD_DETAIL.none })
  })

  it("builds outcome verification descriptor with zero standing choices, shortcut blocked, and none detail", () => {
    const actions = buildApprovalActions({
      ...baseInput,
      toolName: "email_send",
      action: VERIFY_OUTCOME_ACTION,
      kind: "tool_outcome",
      rulePlaces: [{ kind: RULE_SAVED_IN.everywhere }],
      canAttachFolderToSpace: true
    })

    expect(actions).toEqual({
      kind: APPROVAL_ACTION_KIND.outcome,
      headline: "Did this tool complete?",
      primary: { label: "It completed", decision: APPROVAL_ACTION_DECISION.approve },
      reject: { label: "It did not complete", decision: APPROVAL_ACTION_DECISION.reject },
      standing: [],
      alternative: { kind: APPROVAL_ALTERNATIVE.none },
      editable: false,
      allows_shortcut: false,
      detail: { kind: APPROVAL_CARD_DETAIL.none }
    })
    expect(decodeActions(actions)).toEqual(actions)
  })
})
