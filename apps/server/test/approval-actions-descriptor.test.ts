import {
  APPROVAL_ACTION_DECISION,
  APPROVAL_ACTION_KIND,
  APPROVAL_ALTERNATIVE,
  APPROVAL_CARD_DETAIL,
  APPROVAL_FIELD_LABEL,
  APPROVAL_FILE_CHANGE_MODE,
  DECISION_ROUTE_SOURCE,
  EDITABLE_KIND,
  MAIL_EDIT_BODY_KEY,
  MAIL_EDIT_FIELD,
  PREVIOUS_VALUE
} from "@arden-hq/protocol/chat"
import { ApprovalActionsDescriptorSchema } from "@arden-hq/protocol/effect/chat"
import { DECISION_WORD } from "@arden-hq/protocol/permissions"
import { RULE_SAVED_IN } from "@arden-hq/protocol/runs"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { Effect, Schema } from "effect"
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
const decodeActions = Schema.decodeUnknownSync(ApprovalActionsDescriptorSchema)

describe("buildApprovalActions", () => {
  it("builds command card detail, grant_rule standing choices, and falls back to none when CWD/Access missing", () => {
    const actions = buildApprovalActions({
      ...baseInput,
      toolName: "exec_command",
      presentation: present({
        title: "Run git status",
        fields: [
          { label: "CWD", value: "/Users/me/project" },
          { label: "Access", value: "host" },
          { label: "Warning", value: "Runs outside sandbox" },
          { label: "Warning", value: "Touches git index" }
        ],
        body: { label: "Command", text: "git status" },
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
      editable: false,
      allows_shortcut: true,
      detail: {
        kind: APPROVAL_CARD_DETAIL.command,
        cwd: "/Users/me/project",
        access: "host",
        command: "git status",
        running: null,
        warnings: ["Runs outside sandbox", "Touches git index"]
      }
    })
    expect(decodeActions(actions)).toEqual(actions)

    const incomplete = buildApprovalActions({
      ...baseInput,
      toolName: "exec_command",
      presentation: present({
        title: "Run git status",
        fields: [{ label: "CWD", value: "/Users/me/project" }],
        body: { label: "Command", text: "git status" }
      })
    })
    expect(incomplete.detail).toEqual({ kind: APPROVAL_CARD_DETAIL.none })
    expect(incomplete.allows_shortcut).toBe(true)
  })

  it("builds file change card create/edit details, headline, and folder-attach standing choice", () => {
    const createDiff = [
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
      diff: createDiff,
      canAttachFolderToSpace: true
    })

    expect(blocking).toEqual({
      kind: APPROVAL_ACTION_KIND.permission,
      headline: "Create notes.md?",
      primary: { label: DECISION_WORD.allowOnce, decision: APPROVAL_ACTION_DECISION.approve },
      reject: { label: DECISION_WORD.deny, decision: APPROVAL_ACTION_DECISION.reject },
      standing: [{ label: "In this Space", decision: APPROVAL_ACTION_DECISION.allowForSpace }],
      alternative: { kind: APPROVAL_ALTERNATIVE.none },
      editable: false,
      allows_shortcut: true,
      detail: {
        kind: APPROVAL_CARD_DETAIL.fileChange,
        mode: APPROVAL_FILE_CHANGE_MODE.created,
        name: "notes.md",
        directory: "src/",
        meta: "new file, 2 lines",
        content: "hello\nworld"
      }
    })
    expect(decodeActions(blocking)).toEqual(blocking)

    const editDiff = [
      "--- a/src/notes.md",
      "+++ b/src/notes.md",
      "@@ -1,2 +1,2 @@",
      "-hello",
      "+hi",
      " world"
    ].join("\n")
    const edited = buildApprovalActions({
      ...baseInput,
      toolName: "file_edit",
      action: "write",
      preview: "Edit src/notes.md",
      diff: editDiff
    })
    expect(edited.headline).toBe("Edit notes.md?")
    expect(edited.detail).toEqual({
      kind: APPROVAL_CARD_DETAIL.fileChange,
      mode: APPROVAL_FILE_CHANGE_MODE.changed,
      name: "notes.md",
      directory: "src/",
      meta: "1 line changes"
    })
    expect(decodeActions(edited)).toEqual(edited)

    const emptyDiff = buildApprovalActions({
      ...baseInput,
      toolName: "file_edit",
      action: "write",
      preview: "Edit src/notes.md",
      diff: "@@ -1,1 +1,1 @@\n unchanged"
    })
    expect(emptyDiff.detail).toEqual({ kind: APPROVAL_CARD_DETAIL.none })

    const deferred = buildApprovalActions({
      ...baseInput,
      toolName: "file_write",
      action: "write",
      source: DECISION_ROUTE_SOURCE.deferred,
      preview: "Create src/notes.md",
      diff: createDiff,
      canAttachFolderToSpace: true
    })
    expect(deferred.standing).toEqual([])
  })

  it("builds mail send card with typed mail detail, Send/Discard, Save draft alternative, and editable true for BOTH pause and deferred", () => {
    const mailPresentation = present({
      title: "Send this email?",
      approve_label: "Send",
      fields: [
        { label: "From", value: "me@example.com" },
        { label: "To", value: "tom@example.com, sam@example.com" },
        { label: "To 2", value: "lee@example.com" },
        { label: "Cc", value: "copy@example.com" },
        { label: "Subject", value: "Hi" }
      ],
      body: { label: "Message", text: "Hello Tom" },
      editable: {
        kind: EDITABLE_KIND.mailDraft,
        fields: ["subject", "body", "omit_attachments"],
        arguments: { subject: "Hi", body: "Hello Tom", omit_attachments: [1] },
        account: "me@example.com"
      }
    })

    for (const source of [DECISION_ROUTE_SOURCE.run, DECISION_ROUTE_SOURCE.deferred] as const) {
      const built = buildApprovalActions({
        ...baseInput,
        toolName: "email_send",
        action: "write",
        source,
        presentation: mailPresentation
      })
      expect(built).toEqual({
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
        editable: true,
        allows_shortcut: true,
        detail: {
          kind: APPROVAL_CARD_DETAIL.mail,
          from: "me@example.com",
          to: ["tom@example.com", "sam@example.com", "lee@example.com"],
          cc: ["copy@example.com"],
          subject: "Hi",
          body: "Hello Tom",
          edit: {
            account: "me@example.com",
            fields: [
              MAIL_EDIT_FIELD.subject,
              MAIL_EDIT_FIELD.body,
              MAIL_EDIT_FIELD.omitAttachments
            ],
            body_key: MAIL_EDIT_BODY_KEY.body,
            subject: "Hi",
            body: "Hello Tom",
            omit_attachments: [1]
          }
        }
      })
      expect(decodeActions(built)).toEqual(built)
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
    expect(htmlMail.allows_shortcut).toBe(true)
    expect(htmlMail.detail).toEqual({ kind: APPROVAL_CARD_DETAIL.none })
  })

  it("builds calendar card detail with account extraction, heading precedence, and Create/Cancel defaults", () => {
    const withLabel = buildApprovalActions({
      ...baseInput,
      toolName: "calendar_create_event",
      action: "write",
      presentation: present({
        title: "Create this event?",
        approve_label: "Create and invite",
        fields: [
          { label: "Account", value: "work@example.com" },
          { label: "Title", value: "Sync" },
          { label: "When", value: "Tomorrow 10:00" }
        ]
      })
    })
    expect(withLabel).toEqual({
      kind: APPROVAL_ACTION_KIND.permission,
      headline: "Create this event?",
      primary: { label: "Create and invite", decision: APPROVAL_ACTION_DECISION.approve },
      reject: { label: "Cancel", decision: APPROVAL_ACTION_DECISION.reject },
      standing: [],
      alternative: { kind: APPROVAL_ALTERNATIVE.none },
      editable: false,
      allows_shortcut: true,
      detail: {
        kind: APPROVAL_CARD_DETAIL.calendar,
        account: "work@example.com",
        heading: "Sync",
        fields: [{ label: "When", value: "Tomorrow 10:00", from: { kind: PREVIOUS_VALUE.none } }]
      }
    })
    expect(decodeActions(withLabel)).toEqual(withLabel)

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
    expect(defaultCalendar.detail).toEqual({
      kind: APPROVAL_CARD_DETAIL.calendar,
      account: null,
      heading: "Create this event?",
      fields: []
    })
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
    expect(blocking.allows_shortcut).toBe(true)
    expect(blocking.detail).toEqual({ kind: APPROVAL_CARD_DETAIL.none })

    const deferred = buildApprovalActions({
      ...baseInput,
      toolName: "browser_permission",
      source: DECISION_ROUTE_SOURCE.deferred,
      presentation
    })
    expect(deferred.standing).toEqual([])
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
      editable: true,
      allows_shortcut: true,
      detail: {
        kind: APPROVAL_CARD_DETAIL.mail,
        from: "me@example.com",
        to: ["tom@example.com"],
        cc: [],
        subject: "Hi",
        body: "Hello",
        edit: {
          account: "me@example.com",
          fields: [MAIL_EDIT_FIELD.subject, MAIL_EDIT_FIELD.body],
          body_key: MAIL_EDIT_BODY_KEY.body,
          subject: "Hi",
          body: "Hello",
          omit_attachments: []
        }
      }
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
