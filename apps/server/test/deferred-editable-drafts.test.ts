import { createToolset } from "@arden-hq/loop"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { Effect, Layer, ManagedRuntime, Schema } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { describe, expect, it } from "vitest"
import { ChatMessage } from "../src/chat/message.js"
import { ChatWriteStore } from "../src/persistence/chat/store.js"
import { SessionStore } from "../src/persistence/sessions/store.js"
import { DeferredToolCalls } from "../src/persistence/tools/deferred.js"
import { ToolExecutionStore, type ApprovalEditsInput } from "../src/persistence/tools/store.js"
import { ServerLifecycle, serverLifecycleLayer } from "../src/runtime/lifecycle.js"
import { makeApprovalGate } from "../src/tools/approval-gate.js"
import { makeApprovalEditor, type ServerApprovalEdits } from "../src/tools/approval-edits.js"
import { DEFERRED_DECISION, DeferredCalls } from "../src/tools/deferred-calls.js"
import { defineServerTool } from "../src/tools/define.js"
import { ServerToolRegistry } from "../src/tools/registry.js"
import { withTempDatabase } from "./fixtures/temp-database.js"
import { gatePolicy, partialService, serverRunContext } from "./kit.js"

const AT = "2026-11-26T12:00:00.000Z"

const MailArgs = Schema.Struct({
  recipient: Schema.String.check(Schema.isMinLength(1)),
  subject: Schema.String.check(Schema.isMinLength(1)),
  body: Schema.String.check(Schema.isMinLength(1))
})

const mailEdits: ServerApprovalEdits<typeof MailArgs.Type> = {
  fields: ["subject", "body"],
  describe: (requested, edited) => {
    const lines = []
    if (requested.subject !== edited.subject) {
      lines.push({
        field: "subject",
        label: "Subject",
        from: requested.subject,
        to: edited.subject
      })
    }
    if (requested.body !== edited.body) {
      lines.push({
        field: "body",
        label: "Body",
        from: requested.body,
        to: edited.body
      })
    }
    return lines
  }
}

const makeRunContext = (sessionId: string, runId: string) =>
  serverRunContext({
    sessionId,
    runId,
    policy: {
      budget_id: runId,
      budget_generation: 0,
      execution: { mode: "worker" },
      capabilities: ["all"],
      auto_approve: false,
      google_accounts: null,
      space: null
    },
    approvalMode: "ask"
  })

describe("editable deferred drafts", () => {
  it.each(["pause", "deferred"])(
    "accepts only an identical %s answer after the first edit wins",
    async (delivery) => {
      const editor = makeApprovalEditor(Schema.toStandardSchemaV1(MailArgs), mailEdits)
      await withTempDatabase(
        Effect.gen(function* () {
          const sessions = yield* SessionStore
          const chat = yield* ChatWriteStore
          const tools = yield* ToolExecutionStore
          const deferred = yield* DeferredToolCalls
          const session = yield* sessions.create({ name: "Review" })
          const started = yield* chat.start({
            sessionId: session.sessionId,
            clientId: "start",
            requestHash: "review",
            assistantMessageId: "answer",
            message: {
              message_id: "start",
              client_id: "start",
              role: ROLE.user,
              content: "Review",
              created_at: AT
            }
          })
          if (started._tag !== "Started") return yield* Effect.die("Run did not start")
          const id = { runId: started.runId, toolCallId: delivery }
          const args = { recipient: "mia@example.org", subject: "Subject", body: "First draft" }
          const call = {
            ...id,
            sessionId: session.sessionId,
            toolName: "email_send",
            arguments: args,
            changesState: true
          }
          yield* tools.begin(call)
          if (delivery === "deferred") {
            yield* deferred.defer({
              call: { ...call, data: undefined },
              prompt: { preview: "Send email" }
            })
            yield* tools.complete(call, { content: "Waiting", preview: "Waiting", is_error: false })
          } else yield* tools.pause(call, { reason: "approval", preview: "Send email" })
          const submit = (body: string, alternative = false) => {
            const edits: ApprovalEditsInput = {
              patch: { body, subject: "Subject" },
              apply: ({ requested, patch }) => editor.apply(requested, patch)
            }
            const answer = {
              ...id,
              approved: true,
              edits,
              ...(alternative
                ? { alternative: { kind: "draft" as const, offeredBy: () => true } }
                : {})
            }
            return delivery === "deferred"
              ? deferred.decide({ ...answer, result: "" }).pipe(Effect.asVoid)
              : tools.resolve(answer).pipe(Effect.asVoid)
          }
          yield* submit("First")
          yield* submit("First")
          expect((yield* Effect.flip(submit("Second"))).reason).toBe("conflict")
          expect((yield* Effect.flip(submit("First", true))).reason).toBe("conflict")
          if (delivery === "deferred") {
            const waiting = yield* deferred.approvedUnrun()
            expect(waiting.map((action) => action.edited?.arguments)).toEqual([
              { ...args, body: "First" }
            ])
          }
        })
      )
    }
  )

  it("executes an approved deferred call with edited arguments and runs approvalDraft on draft alternative", async () => {
    const sent: Array<typeof MailArgs.Type> = []
    const drafted: Array<typeof MailArgs.Type> = []

    const mailTool = defineServerTool({
      name: "email_send",
      description: "Send an email",
      parameters: Schema.toStandardSchemaV1(MailArgs),
      metadata: {
        display_name: "Send email",
        kind: "tool",
        action: "write",
        source: "_test",
        effect: "external",
        changes_state: true,
        target: "reported",
        concurrency_group: null,
        destructive: false,
        default_approval: "ask"
      },
      approvalEdits: mailEdits,
      execute: async (input) => {
        sent.push(input)
        return { result: `Sent ${input.subject}`, preview: "Sent", data: { mode: "sent" } }
      },
      approvalDraft: async (input) => {
        drafted.push(input)
        return {
          result: `Saved draft ${input.subject}`,
          preview: "Saved draft",
          data: { mode: "draft" }
        }
      }
    })

    const applyEdits = mailTool.approvalEditor?.apply
    if (applyEdits === undefined) throw new Error("missing approval editor")

    const outcome = await withTempDatabase(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const sessions = yield* SessionStore
        const chat = yield* ChatWriteStore
        const tools = yield* ToolExecutionStore
        const deferredStore = yield* DeferredToolCalls

        const session = yield* sessions.create({ name: "Deferred edits" })
        const started = yield* chat.start({
          sessionId: session.sessionId,
          clientId: "start-deferred",
          requestHash: "hash-deferred",
          assistantMessageId: "assistant-deferred",
          message: {
            message_id: "start-deferred",
            client_id: "start-deferred",
            role: ROLE.user,
            content: "Email Tom",
            created_at: AT
          }
        })
        if (started._tag !== "Started") return yield* Effect.die("Run did not start")

        const requested = {
          recipient: "tom@example.com",
          subject: "Original subject",
          body: "Original body"
        }

        for (const toolCallId of ["call-edit", "call-draft", "call-invalid"] as const) {
          const identity = {
            runId: started.runId,
            sessionId: session.sessionId,
            toolCallId,
            toolName: "email_send",
            arguments: requested,
            changesState: true
          }
          yield* tools.begin(identity)
          yield* deferredStore.defer({
            call: { ...identity, data: undefined },
            prompt: { preview: "Send email to tom@example.com" }
          })
          yield* tools.complete(identity, {
            content: "Approval requested",
            preview: "Approval requested",
            is_error: false
          })
        }

        const refusedForeignEdit = yield* Effect.flip(
          deferredStore.decide({
            runId: started.runId,
            toolCallId: "call-invalid",
            approved: true,
            result: "",
            edits: {
              patch: { recipient: "eve@example.com", subject: "Hijacked" },
              apply: ({ requested: req, patch }) => applyEdits(req, patch)
            }
          })
        )
        const refusedUnsupportedDraft = yield* Effect.flip(
          deferredStore.decide({
            runId: started.runId,
            toolCallId: "call-invalid",
            approved: true,
            result: "",
            alternative: { kind: "draft", offeredBy: () => false }
          })
        )

        const lifecycleLayer = serverLifecycleLayer
        const runtime = ManagedRuntime.make(
          Layer.merge(
            lifecycleLayer,
            DeferredCalls.layer.pipe(
              Layer.provide(Layer.succeed(DeferredToolCalls, deferredStore)),
              Layer.provide(lifecycleLayer),
              Layer.provide(
                Layer.mock(ChatMessage, {
                  detachedRun: ({ sessionId, runId }) =>
                    Effect.succeed(makeRunContext(sessionId, runId))
                })
              ),
              Layer.provide(
                Layer.succeed(
                  ServerToolRegistry,
                  partialService<ServerToolRegistry["Service"]>("ServerToolRegistry", {
                    runToolset: (run) =>
                      Effect.succeed(
                        createToolset([mailTool], {
                          toJsonSchema: () => ({ type: "object" }),
                          approvals: () => ({ email_send: "ask" }),
                          approvalGate: makeApprovalGate({
                            review: async () => ({ verdict: "ask", why: { kind: "failed" } }),
                            policy: gatePolicy("ask")
                          })
                        })(serverRunContext(run))
                      )
                  })
                )
              )
            )
          )
        )

        try {
          yield* Effect.promise(() =>
            runtime.runPromise(
              Effect.gen(function* () {
                const lifecycle = yield* ServerLifecycle
                yield* lifecycle.ready
              })
            )
          )

          const editDecision = yield* Effect.promise(() =>
            runtime.runPromise(
              Effect.gen(function* () {
                const calls = yield* DeferredCalls
                return yield* calls.decide({
                  runId: started.runId,
                  toolCallId: "call-edit",
                  approved: true,
                  result: "",
                  edits: {
                    patch: { subject: "Edited subject", body: "Edited body" },
                    apply: ({ requested: req, patch }) => applyEdits(req, patch)
                  }
                })
              })
            )
          )

          const draftDecision = yield* Effect.promise(() =>
            runtime.runPromise(
              Effect.gen(function* () {
                const calls = yield* DeferredCalls
                return yield* calls.decide({
                  runId: started.runId,
                  toolCallId: "call-draft",
                  approved: true,
                  result: "",
                  edits: {
                    patch: { subject: "Draft subject", body: "Draft body" },
                    apply: ({ requested: req, patch }) => applyEdits(req, patch)
                  },
                  alternative: { kind: "draft", offeredBy: (name) => name === "email_send" }
                })
              })
            )
          )

          yield* Effect.promise(() =>
            runtime.runPromise(
              Effect.gen(function* () {
                const lifecycle = yield* ServerLifecycle
                yield* lifecycle.quiesce
                yield* lifecycle.acceptedSettled
              })
            )
          )

          const rows = yield* sql<{
            readonly tool_call_id: string
            readonly status: string
            readonly resolution_json: string | null
            readonly result_json: string | null
          }>`SELECT tool_call_id, status, resolution_json, result_json
            FROM pending_approvals
            WHERE run_id = ${started.runId}
            ORDER BY tool_call_id`

          return {
            refusedForeignEdit: refusedForeignEdit.reason,
            refusedUnsupportedDraft: refusedUnsupportedDraft.reason,
            editDecision,
            draftDecision,
            rows
          }
        } finally {
          yield* Effect.promise(() => runtime.dispose())
        }
      })
    )

    expect(outcome.refusedForeignEdit).toBe("invalid")
    expect(outcome.refusedUnsupportedDraft).toBe("invalid")
    expect(outcome.editDecision).toBe(DEFERRED_DECISION.decided)
    expect(outcome.draftDecision).toBe(DEFERRED_DECISION.decided)

    expect(sent).toEqual([
      { recipient: "tom@example.com", subject: "Edited subject", body: "Edited body" }
    ])
    expect(drafted).toEqual([
      { recipient: "tom@example.com", subject: "Draft subject", body: "Draft body" }
    ])

    const byId = new Map(outcome.rows.map((row) => [row.tool_call_id, row]))
    expect(byId.get("call-invalid")?.status).toBe("pending")
    expect(byId.get("call-edit")?.status).toBe("ran")
    expect(JSON.parse(byId.get("call-edit")?.resolution_json ?? "{}")).toEqual({
      approved: true,
      feedback: null,
      edited_arguments: {
        recipient: "tom@example.com",
        subject: "Edited subject",
        body: "Edited body"
      }
    })
    expect(JSON.parse(byId.get("call-edit")?.result_json ?? "{}")).toMatchObject({
      data: {
        mode: "sent",
        approval: { by: "user", decision: "approved", edited: true },
        approval_edits: [
          { field: "subject", label: "Subject", from: "Original subject", to: "Edited subject" },
          { field: "body", label: "Body", from: "Original body", to: "Edited body" }
        ]
      }
    })

    expect(byId.get("call-draft")?.status).toBe("ran")
    expect(JSON.parse(byId.get("call-draft")?.resolution_json ?? "{}")).toEqual({
      approved: true,
      feedback: null,
      edited_arguments: {
        recipient: "tom@example.com",
        subject: "Draft subject",
        body: "Draft body"
      },
      alternative: "draft"
    })
    expect(JSON.parse(byId.get("call-draft")?.result_json ?? "{}")).toMatchObject({
      preview: "Saved draft",
      data: {
        mode: "draft",
        approval: { by: "user", decision: "approved", edited: true }
      }
    })
  })

  it("preserves edited arguments and draft alternative across restart recovery via approvedUnrun", async () => {
    const recovered = await withTempDatabase(
      Effect.gen(function* () {
        const sessions = yield* SessionStore
        const chat = yield* ChatWriteStore
        const tools = yield* ToolExecutionStore
        const deferredStore = yield* DeferredToolCalls

        const session = yield* sessions.create({ name: "Restart recovery" })
        const started = yield* chat.start({
          sessionId: session.sessionId,
          clientId: "start-recover",
          requestHash: "hash-recover",
          assistantMessageId: "assistant-recover",
          message: {
            message_id: "start-recover",
            client_id: "start-recover",
            role: ROLE.user,
            content: "Draft mail",
            created_at: AT
          }
        })
        if (started._tag !== "Started") return yield* Effect.die("Run did not start")

        const requested = {
          recipient: "tom@example.com",
          subject: "Old",
          body: "Old body"
        }
        const identity = {
          runId: started.runId,
          sessionId: session.sessionId,
          toolCallId: "call-recover",
          toolName: "email_send",
          arguments: requested,
          changesState: true
        }
        yield* tools.begin(identity)
        yield* deferredStore.defer({
          call: { ...identity, data: undefined },
          prompt: { preview: "Send email" }
        })
        yield* deferredStore.decide({
          runId: started.runId,
          toolCallId: "call-recover",
          approved: true,
          result: "",
          edits: {
            patch: { subject: "Recovered subject", body: "Recovered body" },
            apply: ({ requested: req, patch }) => ({
              _tag: "Edited",
              arguments: { ...req, ...patch }
            })
          },
          alternative: { kind: "draft", offeredBy: () => true }
        })
        return yield* deferredStore.approvedUnrun()
      })
    )

    expect(recovered).toEqual([
      expect.objectContaining({
        toolCallId: "call-recover",
        toolName: "email_send",
        arguments: { recipient: "tom@example.com", subject: "Old", body: "Old body" },
        edited: {
          requested: { recipient: "tom@example.com", subject: "Old", body: "Old body" },
          arguments: {
            recipient: "tom@example.com",
            subject: "Recovered subject",
            body: "Recovered body"
          }
        },
        alternative: "draft"
      })
    ])
  })
})
