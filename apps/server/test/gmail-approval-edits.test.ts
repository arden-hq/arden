import { createToolset, PauseRequested } from "@arden-hq/loop"
import { Effect } from "effect"
import { describe, expect, it } from "vitest"
import { makeApprovalGate } from "../src/tools/approval-gate.js"
import type { ServerTool } from "../src/tools/define.js"
import type { GoogleToolConnections } from "../src/tools/google-accounts.js"
import { gmailForwardTool } from "../src/tools/google-gmail-draft.js"
import { gmailSendTools, mailEditLines } from "../src/tools/google-gmail-send.js"
import { PREPARED_FILE, type FileRef } from "../src/tools/shared-files.js"
import { artifactHandle } from "../src/artifacts/artifact-handle.js"
import { gatePolicy, serverRunContext } from "./kit.js"

import { emptyFileAccess } from "./kit-file-access.js"

const unused = (): never => {
  throw new Error("not used by this test")
}

const ACCOUNT = "me@example.com"
const sent: Array<string> = []
const google: GoogleToolConnections = {
  accounts: () => [],
  request: (request) => {
    if (typeof request.init?.body === "string") {
      const raw: unknown = Reflect.get(JSON.parse(request.init.body), "raw")
      if (typeof raw === "string") sent.push(Buffer.from(raw, "base64url").toString("utf8"))
    }
    return Effect.succeed({
      account: { id: "account-1", email: ACCOUNT, authorizations: [] },
      value: { id: "message-1", threadId: "thread-1" }
    })
  }
}

const tools = gmailSendTools({
  google,
  files: emptyFileAccess,
  emails: [ACCOUNT],
  saveDraft: unused
})
const tool = (name: string): ServerTool => {
  const found = tools.find((candidate) => candidate.definition.name === name)
  if (found === undefined) throw new Error(`missing ${name}`)
  return found
}
const editor = (name: string) => {
  const found = tool(name).approvalEditor
  if (found === undefined) throw new Error(`${name} takes no edits`)
  return found
}

const asked = {
  account_ref: ACCOUNT,
  recipient: "tom@example.com",
  cc: ["ann@example.com"],
  subject: "Thursday",
  body: "Dear Tom,\n\nI would be delighted to meet on Thursday.\n\nKind regards",
  html: false
}

describe("email approval edits", () => {
  it("accepts a new subject and body and keeps every other argument as asked", () => {
    const outcome = editor("email_send").apply(asked, {
      subject: "Thu works",
      body: "Thursday works. See you then"
    })
    expect(outcome).toEqual({
      _tag: "Edited",
      arguments: {
        ...asked,
        subject: "Thu works",
        body: "Thursday works. See you then"
      }
    })
    expect(
      editor("email_send").apply(asked, {
        subject: asked.subject,
        body: asked.body
      })
    ).toEqual({ _tag: "Unchanged" })
  })

  it("refuses an edit to who the email goes to, from which account, or that breaks its rules", () => {
    const send = editor("email_send")
    const words = { subject: asked.subject, body: asked.body }
    for (const patch of [
      { ...words, recipient: "eve@example.com" },
      { ...words, cc: [] },
      { ...words, account_ref: "other@example.com" },
      { ...words, html: true },
      { subject: "Two\nlines", body: asked.body },
      { subject: asked.subject, body: "" },
      { subject: asked.subject, body: " \n\t " },
      { body: asked.body }
    ]) {
      expect(send.apply(asked, patch)._tag).toBe("Refused")
    }
  })

  it("lets a reply change only its words: the subject comes from the thread", () => {
    const reply = editor("email_reply")
    const replyAsked = {
      message_ref: "gmail:me@example.com:m1",
      body: "Sounds good",
      reply_all: false
    }
    expect(reply.apply(replyAsked, { body: "Works for me" })).toEqual({
      _tag: "Edited",
      arguments: { ...replyAsked, body: "Works for me" }
    })
    expect(reply.apply(replyAsked, { body: "Works", subject: "New" })._tag).toBe("Refused")
    expect(reply.apply(replyAsked, { body: "Works", reply_all: true })._tag).toBe("Refused")
    expect(reply.apply(replyAsked, { body: "  \n" })._tag).toBe("Refused")
  })

  it("reports a dropped attachment next to the changed words", () => {
    const lines = mailEditLines(
      { subject: "Thursday", body: "Same", omit_attachments: [] },
      { subject: "Thursday", body: "Same", omit_attachments: [1] }
    )
    expect(lines.map((line) => line.field)).toEqual(["omit_attachments"])
    expect(mailEditLines({ body: "Same" }, { body: "Same" })).toEqual([])
  })

  it("sends the edited text when the approval carries the user's edits", async () => {
    sent.length = 0
    const run = serverRunContext({
      sessionId: "session-1",
      runId: "run-1",
      policy: {
        budget_id: "run-1",
        budget_generation: 0,
        execution: { mode: "worker", observe: false },
        capabilities: ["all"],
        auto_approve: false,
        google_accounts: null,
        space: null
      },
      approvalMode: "ask",
      codeMode: {
        call: unused,
        changesState: () => false,
        describe: () => undefined,
        scriptFields: () => undefined
      },
      scriptHost: {
        executionProfile: {
          hash: "unused",
          modes: {
            research: { changesState: false },
            code: { changesState: true }
          }
        },
        agent: unused,
        tool: unused,
        changesState: () => false
      }
    })
    const toolset = createToolset([tool("email_send")], {
      toJsonSchema: () => ({ type: "object" }),
      approvals: () => ({ email_send: "ask" }),
      approvalGate: makeApprovalGate({
        review: async () => ({ verdict: "ask", why: { kind: "failed" } }),
        policy: gatePolicy("ask")
      })
    })(run)
    const edited = {
      ...asked,
      subject: "Thu works",
      body: "Thursday works. See you then"
    }
    const result = await toolset.execute({
      name: "email_send",
      args: asked,
      toolCallId: "call-1",
      approval: {
        approved: true,
        feedback: null,
        edited: { requested: asked, arguments: edited }
      }
    })
    expect(sent).toHaveLength(1)
    const [message] = sent
    expect(message).toContain("To: tom@example.com")
    expect(message?.endsWith("\r\n\r\nThursday works. See you then")).toBe(true)
    const lines = result.data?.["approval_edits"]
    expect(lines).toEqual([
      expect.objectContaining({
        field: "subject",
        from: expect.stringContaining("Thursday"),
        to: expect.stringContaining("Thu works")
      }),
      expect.objectContaining({
        field: "body",
        from: expect.stringContaining("I would be delighted"),
        to: expect.stringContaining("Thursday works")
      })
    ])
  })

  it("passes an artifact handle rather than a bare file ref when forwarding attachments", async () => {
    const rawRef = "file-0123456789abcdef0123456789abcdef"
    const expectedHandle = artifactHandle({ filename: "invoice.pdf", ref: rawRef })
    const preparedRefs: Array<ReadonlyArray<FileRef>> = []
    const forwardGoogle: GoogleToolConnections = {
      accounts: () => [{ id: "account-1", email: ACCOUNT, authorizations: [] }],
      request: (request) => {
        if (request.url.includes("/attachments/")) {
          return Effect.succeed({
            account: { id: "account-1", email: ACCOUNT, authorizations: [] },
            value: { data: Buffer.from("pdf-bytes").toString("base64url") }
          })
        }
        return Effect.succeed({
          account: { id: "account-1", email: ACCOUNT, authorizations: [] },
          value: {
            id: "m1",
            threadId: "t1",
            payload: {
              mimeType: "multipart/mixed",
              headers: [
                { name: "Subject", value: "Invoice" },
                { name: "From", value: "sender@example.com" },
                { name: "To", value: ACCOUNT },
                { name: "Date", value: "Mon, 1 Jan 2026 10:00:00 +0000" }
              ],
              parts: [
                {
                  mimeType: "text/plain",
                  body: { data: Buffer.from("See attached").toString("base64url") }
                },
                {
                  filename: "invoice.pdf",
                  mimeType: "application/pdf",
                  body: { attachmentId: "att-1", size: 9 }
                }
              ]
            }
          }
        })
      }
    }
    const forwardTool = gmailForwardTool({
      google: forwardGoogle,
      emails: [ACCOUNT],
      files: {
        ...emptyFileAccess,
        publish: async ({ name, mediaType, bytes }) => ({
          kind: PREPARED_FILE.snapshot,
          artifact_ref: rawRef,
          session_id: "session-1",
          name,
          size: bytes.byteLength,
          media_type: mediaType ?? "application/octet-stream",
          sha256: "a".repeat(64),
          source: { artifact_ref: expectedHandle }
        }),
        prepare: async ({ refs }) => {
          preparedRefs.push(refs)
          return []
        }
      }
    })
    const run = serverRunContext({
      sessionId: "session-1",
      runId: "run-1",
      policy: {
        budget_id: "run-1",
        budget_generation: 0,
        execution: { mode: "worker", observe: false },
        capabilities: ["all"],
        auto_approve: false,
        google_accounts: null,
        space: null
      },
      approvalMode: "ask",
      codeMode: {
        call: unused,
        changesState: () => false,
        describe: () => undefined,
        scriptFields: () => undefined
      },
      scriptHost: {
        executionProfile: {
          hash: "unused",
          modes: {
            research: { changesState: false },
            code: { changesState: true }
          }
        },
        agent: unused,
        tool: unused,
        changesState: () => false
      }
    })
    const toolset = createToolset([forwardTool], {
      toJsonSchema: () => ({ type: "object" }),
      approvals: () => ({ email_forward: "ask" }),
      approvalGate: makeApprovalGate({
        review: async () => ({ verdict: "ask", why: { kind: "failed" } }),
        policy: gatePolicy("ask")
      })
    })(run)
    let caught: unknown
    try {
      await toolset.execute({
        name: "email_forward",
        args: { message_ref: `gmail:${ACCOUNT}:m1`, to: ["tom@example.com"] },
        toolCallId: "call-fwd-1"
      })
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(PauseRequested)
    const data = caught instanceof PauseRequested ? caught.data : undefined
    expect(preparedRefs).toEqual([[{ artifact_ref: expectedHandle }]])
    expect(data?.["forward_refs"]).toEqual([{ artifact_ref: expectedHandle }])
  })
})
