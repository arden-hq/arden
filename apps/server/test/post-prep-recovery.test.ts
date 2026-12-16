import { createToolset } from "@arden-hq/loop"
import { SPACE_INSTRUCTIONS_INPUT } from "@arden-hq/protocol/spaces"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { Effect, Schema } from "effect"
import { describe, expect, it } from "vitest"
import { makePostPrepRunner, postPrepHandler } from "../src/automations/handlers/post-prep.js"
import { eventsHandler } from "../src/automations/handlers/system-handlers.js"
import { renderAutomationJob } from "../src/automations/runner.js"
import { AutomationCatalog } from "../src/persistence/automations/catalog.js"
import { AutomationQueue } from "../src/persistence/automations/queue.js"
import { ChatWriteStore } from "../src/persistence/chat/store.js"
import { connectionItemRef } from "../src/persistence/connections/item-ref.js"
import { MailStore } from "../src/persistence/mail/store.js"
import { SessionStore } from "../src/persistence/sessions/store.js"
import { SpaceStore } from "../src/persistence/spaces/store.js"
import { defineServerTool } from "../src/tools/define.js"
import { readToolMeta } from "../src/tools/tool-kit.js"
import { scopedToolNames } from "../src/tools/tool-scopes.js"
import { startChat } from "./fixtures/job-runs.js"
import { withTempDatabase } from "./fixtures/temp-database.js"
import { AT, setup as postSetup } from "./post-delivery-kit.js"

describe("post_prep lease recovery, busy-chat deferral, thread dedupe, and chat-clear withdrawal", () => {
  it("fences lease recovery to its bound prep, inherits Space scope, defers on busy chat, dedupes threads, and withdraws on clear", async () => {
    await withTempDatabase(
      Effect.gen(function* () {
        const { sql, spaces, thread, enqueuePrep, drain, posts } = yield* postSetup
        const catalog = yield* AutomationCatalog
        const chatWrite = yield* ChatWriteStore
        const queue = yield* AutomationQueue
        const mail = yield* MailStore
        const sessions = yield* SessionStore
        yield* catalog.seedSystemAutomations([postPrepHandler.spec])

        const spaceA = yield* spaces.create({
          name: "Alpha",
          instructions: { kind: SPACE_INSTRUCTIONS_INPUT.unwritten }
        })
        const spaceB = yield* spaces.create({
          name: "Beta",
          instructions: { kind: SPACE_INSTRUCTIONS_INPUT.unwritten }
        })
        yield* thread("mail-a-1", "thread-alpha")
        yield* thread("mail-a-2", "thread-alpha")

        const prepA1 = yield* enqueuePrep(1, {
          spaceId: spaceA.space_id,
          title: "Prep Alpha",
          brief: "Draft reply for Alpha.",
          contextNote: "Alice emailed Alpha.",
          itemIds: ["mail-a-1"]
        })
        const prepA2 = yield* enqueuePrep(2, {
          spaceId: spaceA.space_id,
          title: "Prep Alpha duplicate",
          brief: "Duplicate on same thread.",
          contextNote: "Second email on Alpha thread.",
          itemIds: ["mail-a-2"]
        })
        expect(prepA2.prepId).toBe(prepA1.prepId)
        const [mergedA] = yield* sql<{ readonly item_ids_json: string }>`
          SELECT item_ids_json FROM post_preps WHERE prep_id = ${prepA1.prepId}`
        expect(JSON.parse(mergedA?.item_ids_json ?? "[]")).toEqual(["mail-a-1", "mail-a-2"])

        yield* enqueuePrep(3, {
          spaceId: spaceB.space_id,
          title: "Prep Beta",
          brief: "Draft reply for Beta.",
          contextNote: "Bob emailed Beta."
        })

        const [convA] = yield* sql<{ readonly session_id: string }>`
          SELECT session_id FROM space_conversations WHERE space_id = ${spaceA.space_id}`
        const [convB] = yield* sql<{ readonly session_id: string }>`
          SELECT session_id FROM space_conversations WHERE space_id = ${spaceB.space_id}`
        if (convA === undefined || convB === undefined)
          throw new Error("Expected Alpha and Beta Space conversations")
        const sessionA = convA.session_id
        const sessionB = convB.session_id

        const [leaseA] = yield* Effect.promise(() =>
          queue.jobs.claim({ now: Date.now() + 60_000, limit: 1, leaseDurationMs: 60_000 })
        )
        if (leaseA === undefined) throw new Error("Expected post_prep lease for Alpha")

        let capturedRunSessionId: string | undefined
        const runner = makePostPrepRunner({
          chat: {
            startAutomation: (input) =>
              Effect.gen(function* () {
                capturedRunSessionId = input.sessionId
                const started = yield* startChat(input.sessionId, input.clientId, {
                  automation: {
                    automationId: input.automation.automationId,
                    attemptId: input.automation.attemptId,
                    lease: input.lease
                  }
                })
                yield* sql`INSERT INTO tool_calls (
                    run_id, session_id, tool_call_id, tool_name, arguments_json,
                    changes_state, status, result_json, started_at, ended_at
                  ) VALUES (
                    ${started.runId}, ${input.sessionId}, 'tc-alpha-draft', 'email_compose',
                    '{}', 1, 'completed', '{"content":"Draft ready","preview":"Draft ready"}', ${AT}, ${AT}
                  )`
                yield* mail.create({
                  sessionId: input.sessionId,
                  runId: started.runId,
                  toolCallId: "tc-alpha-draft",
                  content: {
                    account: "",
                    to: "alice@alpha.test",
                    cc: "",
                    subject: "Alpha private draft",
                    body: "Confidential Alpha content"
                  },
                  reply: null
                })
                yield* chatWrite.finish({
                  runId: started.runId,
                  messages: [
                    ...started.activeMessages,
                    {
                      message_id: `${input.clientId}-answer`,
                      role: ROLE.assistant,
                      content: "Prepared Alpha draft.",
                      created_at: AT
                    }
                  ]
                })
                return {
                  sessionId: input.sessionId,
                  runId: started.runId,
                  clientId: input.clientId,
                  status: "running" as const
                }
              })
          },
          queue,
          posts,
          awaitRun: (runId) =>
            queue.observeChatRun(runId).pipe(
              Effect.map((observed) => {
                if (
                  observed === null ||
                  observed.status === "running" ||
                  observed.status === "paused"
                )
                  throw new Error("Expected terminal run")
                return observed
              })
            )
        })

        const firstOutcome = yield* runner(renderAutomationJob(leaseA))
        expect(firstOutcome).toMatchObject({ status: "ended", outcome: "finished" })
        if (capturedRunSessionId === undefined) throw new Error("Expected prep run session ID")

        const [prepRunSession] = yield* sql<{ readonly space_id: string | null }>`
          SELECT space_id FROM sessions WHERE session_id = ${capturedRunSessionId}`
        expect(prepRunSession?.space_id).toBe(spaceA.space_id)

        const recoveredOutcome = yield* runner(renderAutomationJob(leaseA))
        expect(recoveredOutcome).toMatchObject({ status: "ended", outcome: "finished" })
        expect(yield* mail.list(sessionB)).toHaveLength(0)

        const activeUserRun = yield* startChat(sessionA, "user-turn-1")
        expect(yield* drain).toBe(0)
        expect(yield* mail.list(sessionA)).toHaveLength(0)

        yield* chatWrite.finish({
          runId: activeUserRun.runId,
          messages: [
            ...activeUserRun.activeMessages,
            {
              message_id: "user-turn-1-answer",
              role: ROLE.assistant,
              content: "Done answering user.",
              created_at: AT
            }
          ]
        })
        expect(yield* drain).toBe(1)
        expect((yield* mail.list(sessionA)).map((d) => d.content.to)).toEqual(["alice@alpha.test"])

        yield* Effect.promise(() =>
          queue.jobs.complete({
            ...leaseA,
            completedAt: leaseA.expiresAt - 1_000,
            result: firstOutcome
          })
        )

        yield* sessions.clear(sessionB)
        const [leaseB] = yield* Effect.promise(() =>
          queue.jobs.claim({ now: Date.now() + 120_000, limit: 1, leaseDurationMs: 60_000 })
        )
        if (leaseB !== undefined) {
          const claimedB = yield* posts.claimPendingPrep({
            attemptId: leaseB.payload.automationRunId,
            lease: { id: leaseB.id, token: leaseB.token }
          })
          expect(claimedB).toEqual({ kind: "none" })
        }
        const [betaPrep] = yield* sql<{ readonly status: string }>`
          SELECT status FROM post_preps WHERE space_id = ${spaceB.space_id}`
        expect(betaPrep?.status).toBe("skipped")
      })
    )
  })

  it("fences stale leases on reclamation, settles failed and withdrawn preps, truncates long replies, and keeps private drafts out of triage", async () => {
    await withTempDatabase(
      Effect.gen(function* () {
        const { sql, spaces, thread, enqueuePrep, drain, posts, post } = yield* postSetup
        const catalog = yield* AutomationCatalog
        const chatWrite = yield* ChatWriteStore
        const queue = yield* AutomationQueue
        const mail = yield* MailStore
        yield* catalog.seedSystemAutomations([postPrepHandler.spec])

        const lab = yield* spaces.create({
          name: "Lab",
          instructions: { kind: SPACE_INSTRUCTIONS_INPUT.unwritten }
        })
        const other = yield* spaces.create({
          name: "Other",
          instructions: { kind: SPACE_INSTRUCTIONS_INPUT.unwritten }
        })
        const archived = yield* spaces.create({
          name: "ArchivedSpace",
          instructions: { kind: SPACE_INSTRUCTIONS_INPUT.unwritten }
        })
        yield* sql`UPDATE spaces SET archived_at = ${AT} WHERE space_id = ${archived.space_id}`

        const archivedAttempt = yield* enqueuePrep(100, {
          spaceId: archived.space_id,
          title: "Should not leak to Main",
          brief: "Archived space brief.",
          contextNote: "Should stay dropped."
        })
        expect(archivedAttempt.prepId).toBeNull()

        yield* thread("mail-fail-1", "thread-fail")
        yield* thread("mail-fail-2", "thread-fail")
        const failPrep = yield* enqueuePrep(101, {
          spaceId: lab.space_id,
          title: "Crash test prep",
          brief: "Investigate.",
          contextNote: "First mail.",
          itemIds: ["mail-fail-1"]
        })
        expect(failPrep.prepId).not.toBeNull()
        const t0 = Date.now() + 60_000
        const [staleLease] = yield* Effect.promise(() =>
          queue.jobs.claim({ now: t0, limit: 1, leaseDurationMs: 30_000 })
        )
        if (staleLease === undefined) throw new Error("Expected first lease")
        const claimed = yield* posts.claimPendingPrep({
          attemptId: staleLease.payload.automationRunId,
          lease: { id: staleLease.id, token: staleLease.token }
        })
        expect(claimed.kind).toBe("claimed")

        const [reclaimedLease] = yield* Effect.promise(() =>
          queue.jobs.claim({ now: t0 + 60_000, limit: 1, leaseDurationMs: 60_000 })
        )
        if (reclaimedLease === undefined) throw new Error("Expected reclaimed lease")
        expect(reclaimedLease.token).not.toBe(staleLease.token)
        const staleExit = yield* Effect.exit(
          posts.skipPrep({
            prepId: failPrep.prepId as string,
            attemptId: staleLease.payload.automationRunId,
            lease: { id: staleLease.id, token: staleLease.token },
            status: "skipped"
          })
        )
        expect(staleExit._tag).toBe("Failure")

        yield* Effect.promise(() =>
          queue.jobs.fail({
            id: reclaimedLease.id,
            token: reclaimedLease.token,
            failedAt: t0 + 61_000,
            error: "fatal runner crash",
            retryAt: null
          })
        )
        const [failedRow] = yield* sql<{ readonly status: string }>`
          SELECT status FROM post_preps WHERE prep_id = ${failPrep.prepId}`
        expect(failedRow?.status).toBe("failed")

        const secondPrep = yield* enqueuePrep(201, {
          spaceId: lab.space_id,
          title: "Recovered thread prep",
          brief: "Try again.",
          contextNote: "Second mail.",
          itemIds: ["mail-fail-2"]
        })
        expect(secondPrep.prepId).not.toBeNull()
        expect(secondPrep.prepId).not.toBe(failPrep.prepId)

        const [lease2] = yield* Effect.promise(() =>
          queue.jobs.claim({ now: t0 + 120_000, limit: 1, leaseDurationMs: 60_000 })
        )
        if (lease2 === undefined) throw new Error("Expected lease for secondPrep")
        const claimed2 = yield* posts.claimPendingPrep({
          attemptId: lease2.payload.automationRunId,
          lease: { id: lease2.id, token: lease2.token }
        })
        expect(claimed2.kind).toBe("claimed")
        const prepSession = yield* queue.prepareRunSession(renderAutomationJob(lease2), {
          spaceId: lab.space_id
        })
        const prepChatRun = yield* startChat(prepSession, "prep-long-reply")
        yield* sql`INSERT INTO tool_calls (
            run_id, session_id, tool_call_id, tool_name, arguments_json,
            changes_state, status, result_json, started_at, ended_at
          ) VALUES (
            ${prepChatRun.runId}, ${prepSession}, 'tc-priv-draft', 'email_compose',
            '{}', 1, 'completed', '{"content":"Draft","preview":"Draft"}', ${AT}, ${AT}
          )`
        yield* mail.create({
          sessionId: prepSession,
          runId: prepChatRun.runId,
          toolCallId: "tc-priv-draft",
          content: {
            account: "",
            to: "private@lab.test",
            cc: "",
            subject: "Unshared worker draft",
            body: "Still private."
          },
          reply: null
        })
        expect(yield* posts.triageContext()).not.toContain("Unshared worker draft")

        const longReply = "A".repeat(1_800)
        const completed = yield* posts.completePrep({
          prepId: secondPrep.prepId as string,
          attemptId: lease2.payload.automationRunId,
          lease: { id: lease2.id, token: lease2.token },
          runId: prepChatRun.runId,
          replyText: longReply
        })
        expect(completed.queued).toBe(true)

        yield* chatWrite.finish({
          runId: prepChatRun.runId,
          messages: [
            ...prepChatRun.activeMessages,
            {
              message_id: "prep-long-reply-answer",
              role: ROLE.assistant,
              content: "Done.",
              created_at: AT
            }
          ]
        })

        yield* sql`UPDATE scheduled_tasks SET enabled = 0 WHERE task_id = 'builtin-post-prep'`
        expect(yield* drain).toBe(0)
        const [withdrawnRow] = yield* sql<{ readonly status: string }>`
          SELECT status FROM post_preps WHERE prep_id = ${secondPrep.prepId}`
        expect(withdrawnRow?.status).toBe("skipped")
        expect(yield* posts.triageContext()).not.toContain("Recovered thread prep")

        yield* thread("mail-hijack-1", "thread-hijack")
        yield* thread("mail-hijack-2", "thread-hijack")
        yield* post(301, {
          spaceId: other.space_id,
          text: "Earlier alert in Other Space.",
          itemIds: ["mail-hijack-1"]
        })
        expect(yield* drain).toBe(1)

        const badDraftExit = yield* Effect.exit(
          post(302, {
            spaceId: lab.space_id,
            text: "Reply with missing draft.",
            draftRefs: ["mail~doesnotexist"],
            itemIds: ["mail-hijack-2"]
          })
        )
        expect(badDraftExit._tag).toBe("Failure")

        const [labConv] = yield* sql<{ readonly session_id: string }>`
          SELECT session_id FROM space_conversations WHERE space_id = ${lab.space_id}`
        const [otherConv] = yield* sql<{ readonly session_id: string }>`
          SELECT session_id FROM space_conversations WHERE space_id = ${other.space_id}`
        if (labConv === undefined || otherConv === undefined)
          throw new Error("Expected Lab and Other conversations")
        const directDraftRun = yield* startChat(prepSession, "events-direct-draft")
        yield* sql`INSERT INTO tool_calls (
            run_id, session_id, tool_call_id, tool_name, arguments_json,
            changes_state, status, result_json, started_at, ended_at
          ) VALUES (
            ${directDraftRun.runId}, ${prepSession}, 'tc-lab-draft', 'email_compose',
            '{}', 1, 'completed', '{"content":"Draft","preview":"Draft"}', ${AT}, ${AT}
          )`
        const labDraft = yield* mail.create({
          sessionId: prepSession,
          runId: directDraftRun.runId,
          toolCallId: "tc-lab-draft",
          content: {
            account: "",
            to: "alice@lab.test",
            cc: "",
            subject: "Lab confidential reply",
            body: "Stay in Lab."
          },
          reply: null
        })
        yield* post(303, {
          spaceId: lab.space_id,
          runId: directDraftRun.runId,
          text: "Lab reply ready.",
          draftRefs: [labDraft.ref],
          itemIds: ["mail-hijack-2"]
        })
        const duplicateSpaceDraft = yield* Effect.exit(
          post(304, {
            spaceId: other.space_id,
            runId: directDraftRun.runId,
            text: "Should not share same draft into Other.",
            draftRefs: [labDraft.ref]
          })
        )
        expect(duplicateSpaceDraft._tag).toBe("Failure")
        expect(yield* drain).toBe(1)
        expect((yield* mail.list(labConv.session_id)).map((d) => d.ref)).toContain(labDraft.ref)
        expect(yield* mail.list(otherConv.session_id)).toHaveLength(0)

        yield* chatWrite.finish({
          runId: directDraftRun.runId,
          messages: [
            ...directDraftRun.activeMessages,
            {
              message_id: "events-direct-draft-answer",
              role: ROLE.assistant,
              content: "Done.",
              created_at: AT
            }
          ]
        })

        const clearDraftRun = yield* startChat(prepSession, "events-clear-draft")
        yield* sql`INSERT INTO tool_calls (
            run_id, session_id, tool_call_id, tool_name, arguments_json,
            changes_state, status, result_json, started_at, ended_at
          ) VALUES (
            ${clearDraftRun.runId}, ${prepSession}, 'tc-clear-draft', 'email_compose',
            '{}', 1, 'completed', '{"content":"Draft","preview":"Draft"}', ${AT}, ${AT}
          )`
        const clearDraft = yield* mail.create({
          sessionId: prepSession,
          runId: clearDraftRun.runId,
          toolCallId: "tc-clear-draft",
          content: {
            account: "",
            to: "clear@lab.test",
            cc: "",
            subject: "Cleared before delivery",
            body: "Must be withdrawn."
          },
          reply: null
        })
        yield* post(305, {
          spaceId: other.space_id,
          runId: clearDraftRun.runId,
          text: "Draft for Other before clear.",
          draftRefs: [clearDraft.ref]
        })
        const sessions = yield* SessionStore
        yield* sessions.clear(otherConv.session_id)
        expect(yield* drain).toBe(0)
        expect(yield* mail.list(otherConv.session_id)).toHaveLength(0)
      })
    )
  })

  it("never delivers a deleted Space's recovered prep run into another Space and excludes unscoped wiki history tools from prep", async () => {
    const readTool = (name: string) =>
      defineServerTool({
        name,
        summary: name,
        description: name,
        parameters: Schema.toStandardSchemaV1(Schema.Struct({})),
        metadata: readToolMeta({
          display_name: name,
          approval_preview: name,
          source: "_wiki"
        }),
        execute: async () => ({ result: "ok", preview: "ok" })
      })
    const scopes = scopedToolNames([
      readTool("wiki_read_page"),
      readTool("wiki_list_pages"),
      readTool("wiki_search"),
      readTool("wiki_read_change"),
      readTool("wiki_list_changes"),
      readTool("wiki_page_history"),
      readTool("wiki_links")
    ])
    expect(scopes.prep.has("wiki_read_page")).toBe(true)
    expect(scopes.prep.has("wiki_list_pages")).toBe(true)
    expect(scopes.prep.has("wiki_search")).toBe(true)
    expect(scopes.prep.has("wiki_read_change")).toBe(false)
    expect(scopes.prep.has("wiki_list_changes")).toBe(false)
    expect(scopes.prep.has("wiki_page_history")).toBe(false)
    expect(scopes.prep.has("wiki_links")).toBe(false)

    await withTempDatabase(
      Effect.gen(function* () {
        const { sql, spaces, enqueuePrep, posts } = yield* postSetup
        const catalog = yield* AutomationCatalog
        const queue = yield* AutomationQueue
        yield* catalog.seedSystemAutomations([postPrepHandler.spec])

        const alpha = yield* spaces.create({
          name: "AlphaLeak",
          instructions: { kind: SPACE_INSTRUCTIONS_INPUT.unwritten }
        })
        const beta = yield* spaces.create({
          name: "BetaTarget",
          instructions: { kind: SPACE_INSTRUCTIONS_INPUT.unwritten }
        })
        yield* enqueuePrep(401, {
          spaceId: alpha.space_id,
          title: "Alpha secret prep",
          brief: "Secret.",
          contextNote: "Secret Alpha signal."
        })
        yield* enqueuePrep(402, {
          spaceId: beta.space_id,
          title: "Beta waiting prep",
          brief: "Beta.",
          contextNote: "Beta signal."
        })

        const t0 = Date.now() + 60_000
        const [lease1] = yield* Effect.promise(() =>
          queue.jobs.claim({ now: t0, limit: 1, leaseDurationMs: 30_000 })
        )
        if (lease1 === undefined) throw new Error("Expected Alpha lease")
        const claimedAlpha = yield* posts.claimPendingPrep({
          attemptId: lease1.payload.automationRunId,
          lease: { id: lease1.id, token: lease1.token }
        })
        expect(claimedAlpha.kind).toBe("claimed")
        const alphaSession = yield* queue.prepareRunSession(renderAutomationJob(lease1), {
          spaceId: alpha.space_id
        })
        const alphaRun = yield* startChat(alphaSession, "alpha-crash-run", {
          automation: {
            automationId: lease1.payload.automationId,
            attemptId: lease1.payload.automationRunId,
            lease: { id: lease1.id, token: lease1.token }
          }
        })
        yield* sql`UPDATE automation_runs SET chat_run_id = ${alphaRun.runId}
          WHERE id = ${lease1.payload.automationRunId}`

        yield* sql`DELETE FROM spaces WHERE space_id = ${alpha.space_id}`

        const [reclaimed] = yield* Effect.promise(() =>
          queue.jobs.claim({ now: t0 + 60_000, limit: 1, leaseDurationMs: 60_000 })
        )
        if (reclaimed === undefined) throw new Error("Expected reclaimed lease")
        const claimedAfterDelete = yield* posts.claimPendingPrep({
          attemptId: reclaimed.payload.automationRunId,
          lease: { id: reclaimed.id, token: reclaimed.token }
        })
        expect(claimedAfterDelete).toEqual({ kind: "none" })
        const [betaPrep] = yield* sql<{
          readonly status: string
          readonly attempt_id: number | null
        }>`SELECT status, attempt_id FROM post_preps WHERE space_id = ${beta.space_id}`
        expect(betaPrep).toEqual({ status: "pending", attempt_id: null })
      })
    )
  })

  it("enforces mutually exclusive post_message vs prepare_privately per Space/item and validates draft_refs at tool time", async () => {
    await withTempDatabase(
      Effect.gen(function* () {
        const spaces = yield* SpaceStore
        const lab = yield* spaces.create({
          name: "Lab",
          instructions: { kind: SPACE_INSTRUCTIONS_INPUT.unwritten }
        })
        const emailRef = connectionItemRef("Alice email", "email-mutex-1")
        const tools = (eventsHandler.tools ?? ((base) => base))(
          createToolset([], {
            toJsonSchema: (schema: Schema.Constraint) => Schema.toJsonSchemaDocument(schema).schema
          })(undefined),
          {
            spaces,
            batchItems: [{ itemId: "email-mutex-1", ref: emailRef }],
            hasNonItemEvents: false,
            listRunDrafts: () => Effect.succeed(["mail~valid1"])
          }
        )

        yield* Effect.promise(async () => {
          await expect(
            tools.execute({
              name: "post_message",
              args: {
                space_ref: lab.space_ref,
                text: "Draft ready.",
                draft_refs: ["mail~bogus"],
                item_refs: [emailRef]
              },
              toolCallId: "tc-bad-draft"
            })
          ).rejects.toThrow("Unknown or unavailable draft_refs")
        })

        const okPost = yield* Effect.promise(() =>
          tools.execute({
            name: "post_message",
            args: {
              space_ref: lab.space_ref,
              text: "Draft ready.",
              draft_refs: ["mail~valid1"],
              item_refs: [emailRef]
            },
            toolCallId: "tc-ok-post"
          })
        )
        expect(okPost.is_error).toBe(false)

        yield* Effect.promise(async () => {
          await expect(
            tools.execute({
              name: "prepare_privately",
              args: {
                space_ref: lab.space_ref,
                title: "Also prep Alice",
                brief: "Should be rejected for the same item.",
                context_note: "Alice emailed.",
                item_refs: [emailRef]
              },
              toolCallId: "tc-conflict-prep"
            })
          ).rejects.toThrow("either post_message or prepare_privately")
        })
      })
    )
  })
})
