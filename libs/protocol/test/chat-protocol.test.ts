import { Schema } from "effect"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { expect, it } from "vitest"

import { decodeServerEvent } from "@arden-hq/protocol"
import { ProtocolError } from "@arden-hq/protocol"
import {
  APPROVAL_ACTION_DECISION,
  APPROVAL_ACTION_KIND,
  APPROVAL_ALTERNATIVE,
  APPROVAL_CARD_DETAIL,
  APPROVAL_FILE_CHANGE_MODE,
  APPROVAL_VAULT_KEY_MODE,
  CHAT_QUEUE_LIMIT,
  CHAT_REPLY_QUOTES_MAX,
  MAIL_EDIT_BODY_KEY,
  MAIL_EDIT_FIELD,
  PREVIOUS_VALUE,
  chatRequests,
  type ApprovalActionsDescriptor,
  type ChatReplyContext
} from "@arden-hq/protocol/chat"
import { ApprovalActionsDescriptorSchema } from "@arden-hq/protocol/effect/chat"

const frame = { session_id: "session-1", seq: 1, timestamp: 1, replay: false }

it("carries a bounded reconnect on stream_retry without ending the turn", () => {
  expect(
    decodeServerEvent({
      ...frame,
      type: "stream_retry",
      run_id: "run-1",
      attempt: 2,
      max_attempts: 5
    })
  ).toEqual({ ...frame, type: "stream_retry", run_id: "run-1", attempt: 2, max_attempts: 5 })
  expect(() =>
    decodeServerEvent({
      ...frame,
      type: "stream_retry",
      run_id: "run-1",
      attempt: 2
    })
  ).toThrow(ProtocolError)
  expect(() =>
    decodeServerEvent({ type: "stream_retry", run_id: "run-1", attempt: 2, max_attempts: 5 })
  ).toThrow(ProtocolError)
  expect(() =>
    decodeServerEvent({
      ...frame,
      type: "stream_retry",
      run_id: "run-1",
      attempt: 1.5,
      max_attempts: 5
    })
  ).toThrow(ProtocolError)
})

it("keeps a lifecycle event's own chat beside its frame", () => {
  const changed = {
    type: "question_changed",
    question_id: "question-1",
    run_id: "run-1",
    session_id: "chat-1",
    task: { kind: "none" },
    seq: 4,
    timestamp: 4,
    replay: false
  }
  expect(decodeServerEvent(changed)).toEqual(changed)
  expect(() => decodeServerEvent({ ...changed, replay: undefined })).toThrow(ProtocolError)
})

it("encodes queue order without reordering identities and rejects ambiguous membership", () => {
  expect(
    JSON.parse(
      chatRequests.reorderQueue({ sessionId: "chat", clientIds: ["third", "first", "second"] })
    )
  ).toEqual({ client_ids: ["third", "first", "second"] })
  for (const clientIds of [
    ["same", "same"],
    [""],
    Array.from({ length: CHAT_QUEUE_LIMIT + 1 }, (_, i) => String(i))
  ]) {
    expect(() => chatRequests.reorderQueue({ sessionId: "chat", clientIds })).toThrow(ProtocolError)
  }
})

it("sends the quoted messages of a reply as a list, one or several, up to the limit", () => {
  const quote = (n: number): ChatReplyContext => ({
    messageId: `answer-${n}`,
    role: ROLE.assistant,
    content: `Quoted line ${n}`
  })
  const sent = (replyTo: ReadonlyArray<ChatReplyContext>): unknown =>
    JSON.parse(
      chatRequests.message({
        sessionId: "chat",
        clientId: "c1",
        message: "Compare",
        replyTo,
        images: [],
        approvalReply: { kind: "none" },
        approvalMode: { kind: "current" },
        sentFrom: { kind: "typed" },
        capture: { kind: "none" },
        outputSchema: { kind: "free" }
      }).body
    ).reply_to
  const wire = (n: number) => ({
    message_id: `answer-${n}`,
    role: ROLE.assistant,
    content: `Quoted line ${n}`
  })

  expect(sent([quote(1)])).toEqual([wire(1)])
  expect(sent([quote(1), quote(2)])).toEqual([wire(1), wire(2)])
  expect(sent([])).toEqual([])
  expect(() => sent(Array.from({ length: CHAT_REPLY_QUOTES_MAX + 1 }, (_, n) => quote(n)))).toThrow(
    ProtocolError
  )
})

it("round-trips every ApprovalCardDetail variant through ApprovalActionsDescriptorSchema", () => {
  const decode = Schema.decodeUnknownSync(ApprovalActionsDescriptorSchema)
  const base: Omit<ApprovalActionsDescriptor, "detail" | "allows_shortcut"> = {
    kind: APPROVAL_ACTION_KIND.permission,
    headline: "Approve?",
    primary: { label: "Allow once", decision: APPROVAL_ACTION_DECISION.approve },
    reject: { label: "Deny", decision: APPROVAL_ACTION_DECISION.reject },
    standing: [],
    alternative: { kind: APPROVAL_ALTERNATIVE.none },
    editable: false
  }
  const variants: ReadonlyArray<ApprovalActionsDescriptor> = [
    { ...base, allows_shortcut: true, detail: { kind: APPROVAL_CARD_DETAIL.none } },
    {
      ...base,
      allows_shortcut: true,
      detail: {
        kind: APPROVAL_CARD_DETAIL.command,
        cwd: "/tmp",
        access: "sandbox",
        command: "ls",
        running: null,
        warnings: ["warn"]
      }
    },
    {
      ...base,
      allows_shortcut: true,
      detail: {
        kind: APPROVAL_CARD_DETAIL.fileChange,
        mode: APPROVAL_FILE_CHANGE_MODE.created,
        name: "a.md",
        directory: "docs/",
        meta: "new file, 1 line",
        content: "hi"
      }
    },
    {
      ...base,
      allows_shortcut: true,
      detail: {
        kind: APPROVAL_CARD_DETAIL.fileChange,
        mode: APPROVAL_FILE_CHANGE_MODE.changed,
        name: "a.md",
        directory: "docs/",
        meta: "1 line changes"
      }
    },
    {
      ...base,
      allows_shortcut: false,
      detail: {
        kind: APPROVAL_CARD_DETAIL.siteSecret,
        origin: "https://example.com",
        host: "example.com",
        name: "password",
        purpose: "Sign in"
      }
    },
    {
      ...base,
      allows_shortcut: false,
      detail: {
        kind: APPROVAL_CARD_DETAIL.vaultKey,
        mode: APPROVAL_VAULT_KEY_MODE.ask,
        name: "todoist",
        addresses: ["api.todoist.com"],
        reason: null
      }
    },
    {
      ...base,
      allows_shortcut: false,
      detail: {
        kind: APPROVAL_CARD_DETAIL.vaultCardPay,
        card: "Visa 4242",
        card_id: "card-1",
        shop: "https://shop.example.com",
        shop_host: "shop.example.com",
        tab_ref: "tab-1",
        amount: "10.00",
        currency: "USD",
        reason: null
      }
    },
    {
      ...base,
      allows_shortcut: false,
      detail: {
        kind: APPROVAL_CARD_DETAIL.vaultCardFrame,
        card: "Visa 4242",
        card_id: "card-1",
        shop: "https://shop.example.com",
        shop_host: "shop.example.com",
        tab_ref: "tab-1",
        frame: "https://js.stripe.com",
        frame_host: "js.stripe.com"
      }
    },
    {
      ...base,
      allows_shortcut: true,
      detail: {
        kind: APPROVAL_CARD_DETAIL.mail,
        from: "a@example.com",
        to: ["b@example.com"],
        cc: [],
        subject: "Hi",
        body: "Hello",
        edit: {
          account: "a@example.com",
          fields: [MAIL_EDIT_FIELD.subject, MAIL_EDIT_FIELD.body],
          body_key: MAIL_EDIT_BODY_KEY.body,
          subject: "Hi",
          body: "Hello",
          omit_attachments: []
        }
      }
    },
    {
      ...base,
      allows_shortcut: true,
      detail: {
        kind: APPROVAL_CARD_DETAIL.calendar,
        account: "a@example.com",
        heading: "Sync",
        fields: [{ label: "When", value: "Now", from: { kind: PREVIOUS_VALUE.none } }]
      }
    },
    { ...base, allows_shortcut: true, detail: { kind: APPROVAL_CARD_DETAIL.automation } }
  ]
  for (const descriptor of variants) {
    expect(decode(descriptor)).toEqual(descriptor)
  }
})
