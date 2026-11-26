import {
  APPROVAL_ACTION_DECISION,
  APPROVAL_ACTION_KIND,
  APPROVAL_ALTERNATIVE,
  APPROVAL_FIELD_LABEL,
  DECISION_ROUTE_SOURCE,
  EDITABLE_KIND,
  VERIFY_OUTCOME_ACTION
} from "@arden-hq/protocol/chat"
import { DECISION_WORD } from "@arden-hq/protocol/permissions"
import { RULE_SAVED_IN } from "@arden-hq/protocol/runs"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { Effect } from "effect"
import { describe, expect, it } from "vitest"
import { ChatWriteStore } from "../src/persistence/chat/store.js"
import { ChatEventStore } from "../src/persistence/events/store.js"
import { InboxStore } from "../src/persistence/inbox/store.js"
import { SessionStore } from "../src/persistence/sessions/store.js"
import { buildApprovalActions } from "../src/persistence/tools/approval-actions.js"
import {
  wireApprovalPresentation,
  type ApprovalPresentationDraft
} from "../src/persistence/tools/approval-draft.js"
import { DeferredToolCalls } from "../src/persistence/tools/deferred.js"
import { ToolHistoryQueries } from "../src/persistence/tools/history-queries.js"
import { ToolExecutionStore } from "../src/persistence/tools/store.js"
import { withTempDatabase } from "./fixtures/temp-database.js"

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

describe("buildApprovalActions", () => {
  it("builds command card with grant_rule standing choices and ignores arbitrary approve_label", () => {
    const actions = buildApprovalActions({
      ...baseInput,
      toolName: "exec_command",
      presentation: present({
        title: "Run git status",
        fields: [],
        approve_label: "Save",
        grant_rule: "git status"
      }),
      rulePlaces: [{ kind: RULE_SAVED_IN.space, name: "Arden" }, { kind: RULE_SAVED_IN.everywhere }]
    })

    expect(actions).toEqual({
      kind: APPROVAL_ACTION_KIND.permission,
      headline: "Run git status",
      primary: { label: DECISION_WORD.allowOnce, decision: APPROVAL_ACTION_DECISION.approve },
      reject: { label: DECISION_WORD.deny, decision: APPROVAL_ACTION_DECISION.reject },
      standing: [
        { label: "git status in Arden", decision: APPROVAL_ACTION_DECISION.alwaysAllow },
        { label: "git status everywhere", decision: APPROVAL_ACTION_DECISION.alwaysAllowEverywhere }
      ],
      alternative: { kind: APPROVAL_ALTERNATIVE.none },
      editable: false
    })
  })

  it("builds file change card headline and folder-attach standing choice for blocking, omits folder-attach for deferred", () => {
    const diff = [
      "--- /dev/null",
      "+++ b/src/notes.md",
      "@@ -0,0 +1,2 @@",
      "+hello",
      "+world"
    ].join("\n")
    const blocking = buildApprovalActions({
      ...baseInput,
      toolName: "file_write",
      action: "write",
      preview: "Create src/notes.md",
      diff,
      canAttachFolderToSpace: true
    })

    expect(blocking).toEqual({
      kind: APPROVAL_ACTION_KIND.permission,
      headline: "Create notes.md?",
      primary: { label: DECISION_WORD.allowOnce, decision: APPROVAL_ACTION_DECISION.approve },
      reject: { label: DECISION_WORD.deny, decision: APPROVAL_ACTION_DECISION.reject },
      standing: [{ label: "In this Space", decision: APPROVAL_ACTION_DECISION.allowForSpace }],
      alternative: { kind: APPROVAL_ALTERNATIVE.none },
      editable: false
    })

    const deferred = buildApprovalActions({
      ...baseInput,
      toolName: "file_write",
      action: "write",
      source: DECISION_ROUTE_SOURCE.deferred,
      preview: "Create src/notes.md",
      diff,
      canAttachFolderToSpace: true
    })
    expect(deferred.standing).toEqual([])
  })

  it("builds mail send card with Send/Discard, Save draft alternative, and editable true for BOTH pause and deferred", () => {
    const mailPresentation = present({
      title: "Send this email?",
      approve_label: "Send",
      fields: [
        { label: "From", value: "me@example.com" },
        { label: "To", value: "tom@example.com" },
        { label: "Subject", value: "Hi" }
      ],
      body: { label: "Message", text: "Hello Tom" },
      editable: {
        kind: EDITABLE_KIND.mailDraft,
        fields: ["subject", "body"],
        arguments: { subject: "Hi", body: "Hello Tom" },
        account: "me@example.com"
      }
    })

    for (const source of [DECISION_ROUTE_SOURCE.run, DECISION_ROUTE_SOURCE.deferred] as const) {
      expect(
        buildApprovalActions({
          ...baseInput,
          toolName: "email_send",
          action: "write",
          source,
          presentation: mailPresentation
        })
      ).toEqual({
        kind: APPROVAL_ACTION_KIND.permission,
        headline: "Send this email?",
        primary: { label: "Send", decision: APPROVAL_ACTION_DECISION.approve },
        reject: { label: "Discard", decision: APPROVAL_ACTION_DECISION.reject },
        standing: [],
        alternative: {
          kind: APPROVAL_ALTERNATIVE.offered,
          label: "Save draft",
          decision: APPROVAL_ACTION_DECISION.saveDraft
        },
        editable: true
      })
    }

    const htmlMail = buildApprovalActions({
      ...baseInput,
      toolName: "email_send",
      action: "write",
      presentation: present({
        title: "Send this email?",
        fields: [{ label: "From", value: "me@example.com" }]
      })
    })
    expect(htmlMail.primary.label).toBe("Send")
    expect(htmlMail.reject.label).toBe("Discard")
    expect(htmlMail.alternative).toEqual({ kind: APPROVAL_ALTERNATIVE.none })
    expect(htmlMail.editable).toBe(false)
  })

  it("builds calendar card with Create/Cancel defaults and honors tool approve_label", () => {
    const withLabel = buildApprovalActions({
      ...baseInput,
      toolName: "calendar_create_event",
      action: "write",
      presentation: present({
        title: "Create this event?",
        approve_label: "Create and invite",
        fields: [{ label: "Title", value: "Sync" }]
      })
    })
    expect(withLabel).toEqual({
      kind: APPROVAL_ACTION_KIND.permission,
      headline: "Create this event?",
      primary: { label: "Create and invite", decision: APPROVAL_ACTION_DECISION.approve },
      reject: { label: "Cancel", decision: APPROVAL_ACTION_DECISION.reject },
      standing: [],
      alternative: { kind: APPROVAL_ALTERNATIVE.none },
      editable: false
    })

    const defaultCalendar = buildApprovalActions({
      ...baseInput,
      toolName: "mac_calendar_create_event",
      action: "write",
      presentation: present({
        title: "Create this event?",
        fields: []
      })
    })
    expect(defaultCalendar.primary.label).toBe("Create")
    expect(defaultCalendar.reject.label).toBe("Cancel")
  })

  it("builds browser site grant standing choice for blocking and omits it for deferred", () => {
    const presentation = present({
      title: "Let maps.example.com use your location?",
      fields: [{ label: APPROVAL_FIELD_LABEL.site, value: "https://maps.example.com" }],
      approve_label: DECISION_WORD.allowOnce,
      reject_label: DECISION_WORD.deny
    })

    const blocking = buildApprovalActions({
      ...baseInput,
      toolName: "browser_permission",
      presentation
    })
    expect(blocking.standing).toEqual([
      { label: "https://maps.example.com", decision: APPROVAL_ACTION_DECISION.alwaysAllow }
    ])

    const deferred = buildApprovalActions({
      ...baseInput,
      toolName: "browser_permission",
      source: DECISION_ROUTE_SOURCE.deferred,
      presentation
    })
    expect(deferred.standing).toEqual([])
  })

  it("honors site secret custom labels and excludes standing choices", () => {
    const actions = buildApprovalActions({
      ...baseInput,
      toolName: "browser_ask_secret",
      action: "read",
      presentation: present({
        title: "Sign in to github.com",
        fields: [
          { label: APPROVAL_FIELD_LABEL.site, value: "https://github.com" },
          { label: APPROVAL_FIELD_LABEL.secret, value: "password" }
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
      editable: false
    })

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
  })

  it("handles vault key use/ask and excludes standing choices on vault card pay/frame", () => {
    const keyUse = buildApprovalActions({
      ...baseInput,
      toolName: "vault_use_key",
      action: "read",
      presentation: present({
        title: "Use your todoist key?",
        fields: [
          { label: APPROVAL_FIELD_LABEL.key, value: "todoist" },
          { label: APPROVAL_FIELD_LABEL.sendTo, value: "api.todoist.com" }
        ]
      }),
      rulePlaces: [{ kind: RULE_SAVED_IN.space, name: "Work" }]
    })
    expect(keyUse.primary.label).toBe(DECISION_WORD.allowOnce)
    expect(keyUse.standing).toEqual([
      { label: "In Work", decision: APPROVAL_ACTION_DECISION.alwaysAllow }
    ])

    const keyAsk = buildApprovalActions({
      ...baseInput,
      toolName: "vault_ask_key",
      action: "read",
      presentation: present({
        title: "Add a todoist key",
        fields: [
          { label: APPROVAL_FIELD_LABEL.key, value: "todoist" },
          { label: APPROVAL_FIELD_LABEL.sendTo, value: "api.todoist.com" }
        ],
        approve_label: "Save key",
        reject_label: "Not now"
      })
    })
    expect(keyAsk.primary.label).toBe("Save key")
    expect(keyAsk.reject.label).toBe("Not now")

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
          { label: APPROVAL_FIELD_LABEL.amount, value: "84.20 USD" }
        ],
        approve_label: "Pay with Touch ID",
        reject_label: DECISION_WORD.deny
      }),
      rulePlaces: [{ kind: RULE_SAVED_IN.everywhere }]
    })
    expect(cardPay.primary.label).toBe("Pay with Touch ID")
    expect(cardPay.reject.label).toBe(DECISION_WORD.deny)
    expect(cardPay.standing).toEqual([])
  })

  it("builds outcome verification descriptor with zero standing choices and non-editable", () => {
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
      editable: false
    })
  })

  it("attaches identical actions on ApprovalNeededEvent, RuntimeApprovalSnapshot, and RunApproval for a deferred editable mail card", async () => {
    const AT = "2026-11-26T12:00:00.000Z"
    const result = await withTempDatabase(
      Effect.gen(function* () {
        const sessions = yield* SessionStore
        const chat = yield* ChatWriteStore
        const tools = yield* ToolExecutionStore
        const toolHistory = yield* ToolHistoryQueries
        const deferred = yield* DeferredToolCalls
        const events = yield* ChatEventStore
        const inbox = yield* InboxStore

        const session = yield* sessions.create({ name: "Deferred Mail Actions" })
        const started = yield* chat.start({
          sessionId: session.sessionId,
          clientId: "client-1",
          requestHash: "hash-1",
          assistantMessageId: "assistant-1",
          message: {
            message_id: "client-1",
            client_id: "client-1",
            role: ROLE.user,
            content: "Send an email",
            created_at: AT
          }
        })
        if (started._tag !== "Started") return yield* Effect.die("run did not start")

        const identity = {
          runId: started.runId,
          sessionId: session.sessionId,
          toolCallId: "mail-call-1",
          toolName: "email_send",
          arguments: { recipient: "tom@example.com", subject: "Hi", body: "Hello" },
          changesState: true
        }
        yield* tools.begin(identity)
        yield* deferred.defer({
          call: { ...identity, data: undefined },
          prompt: {
            preview: "Send email to tom@example.com",
            presentation: {
              title: "Send this email?",
              approve_label: "Send",
              fields: [
                { label: "From", value: "me@example.com" },
                { label: "To", value: "tom@example.com" },
                { label: "Subject", value: "Hi" }
              ],
              body: { label: "Message", text: "Hello" },
              editable: {
                kind: EDITABLE_KIND.mailDraft,
                fields: ["subject", "body"],
                arguments: { subject: "Hi", body: "Hello" },
                account: "me@example.com"
              }
            }
          }
        })

        const page = yield* events.readPage({
          sessionId: session.sessionId,
          afterSequence: 0,
          throughSequence: 100,
          limit: 100
        })
        const approvalEvent = page.records.find(
          (record) => record.event.type === "approval_needed"
        )?.event
        const pending = yield* toolHistory.pendingApprovals(session.sessionId)
        const openAsks = yield* inbox.openAsks()
        return { approvalEvent, pending, runApprovals: openAsks.approvals }
      })
    )

    expect(result.approvalEvent?.type).toBe("approval_needed")
    if (result.approvalEvent?.type !== "approval_needed") throw new Error("expected event")
    expect(result.pending).toHaveLength(1)
    const snapshot = result.pending[0]
    if (snapshot === undefined) throw new Error("expected snapshot")
    expect(result.runApprovals).toHaveLength(1)
    const runApproval = result.runApprovals[0]
    if (runApproval === undefined) throw new Error("expected runApproval")

    const expected = {
      kind: APPROVAL_ACTION_KIND.permission,
      headline: "Send this email?",
      primary: { label: "Send", decision: APPROVAL_ACTION_DECISION.approve },
      reject: { label: "Discard", decision: APPROVAL_ACTION_DECISION.reject },
      standing: [],
      alternative: {
        kind: APPROVAL_ALTERNATIVE.offered,
        label: "Save draft",
        decision: APPROVAL_ACTION_DECISION.saveDraft
      },
      editable: true
    }
    expect(result.approvalEvent.actions).toEqual(expected)
    expect(snapshot.actions).toEqual(expected)
    expect(runApproval.actions).toEqual(expected)
    expect(snapshot.card.kind).toBe("presented")
    if (snapshot.card.kind === "presented") {
      expect(snapshot.card.presentation.editable.kind).toBe(EDITABLE_KIND.mailDraft)
    }
  })
})
