import { ROLE } from "@arden-hq/std/message-vocabulary"
import { DateTime, Duration, Effect } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { describe, expect, it } from "vitest"
import { ChatWriteStore } from "../src/persistence/chat/store.js"
import { ChatEventStore } from "../src/persistence/events/store.js"
import { SessionStore } from "../src/persistence/sessions/store.js"
import { SpaceStore } from "../src/persistence/spaces/store.js"
import { findChatEvents } from "../src/persistence/sqlite/chat-events.js"
import { loadActiveContext } from "../src/persistence/sqlite/session-rows.js"
import { TranscriptQueries } from "../src/persistence/transcript/queries.js"
import { WorkStore } from "../src/persistence/work/store.js"
import { withTempDatabase } from "./fixtures/temp-database.js"

const T0 = "2026-12-10T10:00:00.000Z"
const T1 = "2026-12-10T10:01:00.000Z"
const T2 = "2026-12-10T10:02:00.000Z"

describe("single-conversation Space sustainability", () => {
  it("resetContext clears active context while preserving visible transcript, message counts, search, and post-reset branching", async () => {
    const result = await withTempDatabase(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const spaces = yield* SpaceStore
        const sessions = yield* SessionStore
        const chat = yield* ChatWriteStore
        const chatEvents = yield* ChatEventStore
        const transcripts = yield* TranscriptQueries

        const space = yield* spaces.create({
          name: "Product",
          instructions: { kind: "unwritten" }
        })
        const sessionId = yield* sessions.ensureSpaceConversation(space.space_id)

        const started = yield* chat.start({
          sessionId,
          clientId: "turn-1",
          requestHash: "turn-1",
          assistantMessageId: "reply-1",
          message: {
            message_id: "turn-1",
            client_id: "turn-1",
            role: ROLE.user,
            content: "Secret alpha token is PINEAPPLE-42.",
            created_at: T0
          }
        })
        if (started._tag !== "Started") return yield* Effect.die("Expected run to start")

        const whileRunning = yield* sessions.resetContext(sessionId).pipe(Effect.flip)

        yield* chat.finish({
          runId: started.runId,
          messages: [
            ...started.activeMessages,
            {
              message_id: "reply-1",
              role: ROLE.assistant,
              content: "Noted PINEAPPLE-42.",
              created_at: T1
            }
          ]
        })

        const now = yield* DateTime.now
        const beforeResetTs = DateTime.formatIso(
          DateTime.subtractDuration(now, Duration.seconds(5))
        )
        yield* sql`INSERT INTO chat_runs (run_id, session_id, status, started_at, updated_at, ended_at, error_code, error_message, metadata_json, assistant_message_id)
          VALUES ('failed-before-reset', ${sessionId}, 'error', ${beforeResetTs}, ${beforeResetTs}, ${beforeResetTs}, 'provider_error', 'Old provider blip', '{}', 'failed-reply')`
        yield* sql`UPDATE sessions SET metadata = json_set(COALESCE(metadata, '{}'), '$.last_input_tokens', 450) WHERE session_id = ${sessionId}`

        const eventsBeforeReset = yield* findChatEvents(sql, {
          sessionId,
          now: DateTime.addDuration(now, Duration.seconds(1))
        })
        const beforeReset = yield* loadActiveContext(sql, sessionId)
        const watermarksBefore = yield* chatEvents.watermarks(sessionId)
        const firstReset = yield* sessions.resetContext(sessionId)
        const watermarksAfter = yield* chatEvents.watermarks(sessionId)
        const afterReset = yield* loadActiveContext(sql, sessionId)
        const secondReset = yield* sessions.resetContext(sessionId)
        const [sessionRowAfterReset] = yield* sql<{
          readonly visible_message_count: number
          readonly last_input_tokens: number | null
        }>`SELECT visible_message_count,
            json_extract(metadata, '$.last_input_tokens') AS last_input_tokens
          FROM sessions WHERE session_id = ${sessionId}`
        const history = yield* transcripts.page({ _tag: "Latest", sessionId, limit: 50 })
        const found = yield* transcripts.findInConversation(sessionId, "PINEAPPLE-42")
        const storedMessages = yield* sql<{ readonly count: number }>`
          SELECT COUNT(*) AS count FROM session_messages WHERE session_id = ${sessionId}`
        const storedTurns = yield* sql<{ readonly count: number }>`
          SELECT COUNT(*) AS count FROM session_turns WHERE session_id = ${sessionId}`
        const eventsAfterReset = yield* findChatEvents(sql, {
          sessionId,
          now: DateTime.addDuration(now, Duration.seconds(2))
        })

        const preResetBranchFailure = yield* sessions
          .branch(sessionId, { upToMessageId: "reply-1", requestId: "branch-old" })
          .pipe(Effect.flip)

        const nextTurn = yield* chat.start({
          sessionId,
          clientId: "turn-2",
          requestHash: "turn-2",
          assistantMessageId: "reply-2",
          message: {
            message_id: "turn-2",
            client_id: "turn-2",
            role: ROLE.user,
            content: "Fresh topic now.",
            created_at: T2
          }
        })
        if (nextTurn._tag !== "Started") return yield* Effect.die("Expected second turn to start")
        yield* chat.finish({
          runId: nextTurn.runId,
          messages: [
            ...nextTurn.activeMessages,
            {
              message_id: "reply-2",
              role: ROLE.assistant,
              content: "Ready on the fresh topic.",
              created_at: T2
            }
          ]
        })
        const afterNextTurn = yield* loadActiveContext(sql, sessionId)

        const postResetBranch = yield* sessions.branch(sessionId, {
          upToMessageId: "reply-2",
          requestId: "branch-new"
        })
        const [branchRow] =
          postResetBranch === undefined
            ? []
            : yield* sql<{
                readonly visible_message_count: number
                readonly context_reset_at: string | null
              }>`
                SELECT visible_message_count,
                  json_extract(metadata, '$.context_reset_at') AS context_reset_at
                FROM sessions WHERE session_id = ${postResetBranch.sessionId}`
        const branchEvents =
          postResetBranch === undefined
            ? undefined
            : yield* findChatEvents(sql, {
                sessionId: postResetBranch.sessionId,
                now: DateTime.addDuration(now, Duration.seconds(3))
              })

        yield* sessions.revert({ sessionId, turns: 1 })
        const [sessionRowAfterRevert] = yield* sql<{
          readonly visible_message_count: number
          readonly active_message_count: number
          readonly last_input_tokens: number | null
        }>`SELECT visible_message_count, active_message_count,
            json_extract(metadata, '$.last_input_tokens') AS last_input_tokens
          FROM sessions WHERE session_id = ${sessionId}`

        const ordinary = yield* sessions.create({ name: "Archivable", spaceId: space.space_id })
        const ordStarted = yield* chat.start({
          sessionId: ordinary.sessionId,
          clientId: "ord-1",
          requestHash: "ord-1",
          assistantMessageId: "ord-reply-1",
          message: {
            message_id: "ord-1",
            client_id: "ord-1",
            role: ROLE.user,
            content: "Important archived history",
            created_at: T0
          }
        })
        if (ordStarted._tag !== "Started") return yield* Effect.die("Expected ordinary turn")
        yield* chat.finish({
          runId: ordStarted.runId,
          messages: [
            ...ordStarted.activeMessages,
            {
              message_id: "ord-reply-1",
              role: ROLE.assistant,
              content: "Saved.",
              created_at: T1
            }
          ]
        })
        yield* sessions.resetContext(ordinary.sessionId)
        yield* sessions.archive(ordinary.sessionId)
        const archivedReset = yield* sessions.resetContext(ordinary.sessionId)
        const archivedList = yield* sessions.listArchived()
        const archivedEntry = archivedList.find((entry) => entry.sessionId === ordinary.sessionId)

        return {
          whileRunningReason: whileRunning.reason,
          beforeCount: beforeReset.length,
          firstReset,
          cursorAdvanced: watermarksAfter.headSequence > watermarksBefore.headSequence,
          afterCount: afterReset.length,
          secondReset,
          visibleAfterReset: sessionRowAfterReset?.visible_message_count ?? 0,
          tokensAfterReset: sessionRowAfterReset?.last_input_tokens ?? null,
          historyCount: history.records.length,
          searchHits: found.hits.length,
          storedMessagesCount: storedMessages[0]?.count ?? 0,
          storedTurnsCount: storedTurns[0]?.count ?? 0,
          eventsBeforeResetKeys: eventsBeforeReset?.batch?.keys ?? [],
          eventsAfterResetBatch: eventsAfterReset?.batch,
          preResetBranchReason: preResetBranchFailure.reason,
          preResetBranchMessage: preResetBranchFailure.message,
          afterNextTurnIds: afterNextTurn.map((message) => message.message_id),
          postResetBranchCreated: postResetBranch !== undefined,
          postResetBranchVisibleCount: branchRow?.visible_message_count ?? 0,
          postResetBranchHasResetAt: branchRow?.context_reset_at !== null,
          branchEventsBatch: branchEvents?.batch,
          afterRevert: sessionRowAfterRevert,
          archivedReset,
          archivedMessageCount: archivedEntry?.messageCount ?? 0
        }
      })
    )

    expect(result.whileRunningReason).toBe("conflict")
    expect(result.beforeCount).toBe(2)
    expect(result.firstReset).toEqual({
      sessionId: expect.any(String),
      messagesCleared: 2
    })
    expect(result.cursorAdvanced).toBe(true)
    expect(result.afterCount).toBe(0)
    expect(result.secondReset).toEqual({
      sessionId: result.firstReset?.sessionId,
      messagesCleared: 0
    })
    expect(result.visibleAfterReset).toBe(2)
    expect(result.tokensAfterReset).toBeNull()
    expect(result.historyCount).toBe(2)
    expect(result.searchHits).toBeGreaterThan(0)
    expect(result.storedMessagesCount).toBe(2)
    expect(result.storedTurnsCount).toBe(1)
    expect(result.eventsBeforeResetKeys).toEqual(["failed:failed-before-reset"])
    expect(result.eventsAfterResetBatch).toBeUndefined()
    expect(result.preResetBranchReason).toBe("conflict")
    expect(result.preResetBranchMessage).toContain("before the context reset")
    expect(result.afterNextTurnIds).toEqual(["turn-2", "reply-2"])
    expect(result.postResetBranchCreated).toBe(true)
    expect(result.postResetBranchVisibleCount).toBe(4)
    expect(result.postResetBranchHasResetAt).toBe(true)
    expect(result.branchEventsBatch).toBeUndefined()
    expect(result.afterRevert).toEqual({
      visible_message_count: 2,
      active_message_count: 0,
      last_input_tokens: null
    })
    expect(result.archivedReset).toBeUndefined()
    expect(result.archivedMessageCount).toBe(2)
  })

  it("reports clear validation errors for runs_in chat in Space conversations and Aside chats, and allows concurrent background Tasks", async () => {
    const result = await withTempDatabase(
      Effect.gen(function* () {
        const spaces = yield* SpaceStore
        const sessions = yield* SessionStore
        const chat = yield* ChatWriteStore
        const work = yield* WorkStore

        const space = yield* spaces.create({
          name: "Engineering",
          instructions: { kind: "unwritten" }
        })
        const sessionId = yield* sessions.ensureSpaceConversation(space.space_id)
        const started = yield* chat.start({
          sessionId,
          clientId: "msg-1",
          requestHash: "msg-1",
          assistantMessageId: "reply-1",
          message: {
            message_id: "msg-1",
            client_id: "msg-1",
            role: ROLE.user,
            content: "Track two engineering initiatives.",
            created_at: T0
          }
        })
        if (started._tag !== "Started") return yield* Effect.die("Expected run to start")

        const inChatFailure = yield* work
          .createFromChat({
            scope: { kind: "space", spaceId: space.space_id },
            input: { key: "inline-attempt", text: "Try running in place", runs_in: "chat" },
            sessionId,
            runId: started.runId,
            capture: { basis: "explicit", reason: "Track this initiative" }
          })
          .pipe(Effect.flip)

        const sql = yield* SqlClient.SqlClient
        const child = yield* sessions.create({
          name: "Aside",
          spaceId: space.space_id,
          origin: "aside"
        })
        yield* sql`UPDATE sessions SET parent_session_id = ${sessionId} WHERE session_id = ${child.sessionId}`
        const childRun = yield* chat.start({
          sessionId: child.sessionId,
          clientId: "child-msg-1",
          requestHash: "child-msg-1",
          assistantMessageId: "child-reply-1",
          message: {
            message_id: "child-msg-1",
            client_id: "child-msg-1",
            role: ROLE.user,
            content: "Quick side check",
            created_at: T0
          }
        })
        if (childRun._tag !== "Started") return yield* Effect.die("Expected child run")

        const childFailure = yield* work
          .createFromChat({
            scope: { kind: "space", spaceId: space.space_id },
            input: { key: "child-inline", text: "Try from child aside", runs_in: "chat" },
            sessionId: child.sessionId,
            runId: childRun.runId,
            capture: { basis: "explicit", reason: "Track from aside chat" }
          })
          .pipe(Effect.flip)

        const taskA = yield* work.createFromChat({
          scope: { kind: "space", spaceId: space.space_id },
          input: { key: "migration-plan", text: "Draft warehouse migration plan" },
          sessionId,
          runId: started.runId,
          capture: { basis: "explicit", reason: "Track warehouse migration" }
        })
        const taskB = yield* work.createFromChat({
          scope: { kind: "space", spaceId: space.space_id },
          input: { key: "mobile-release", text: "Prepare Q3 mobile release checklist" },
          sessionId,
          runId: started.runId,
          capture: { basis: "explicit", reason: "Track mobile release" }
        })

        return {
          inChatReason: inChatFailure.reason,
          inChatMessage: inChatFailure.message,
          childReason: childFailure.reason,
          runsInA: taskA.runs_in,
          runsInB: taskB.runs_in
        }
      })
    )

    expect(result.inChatReason).toBe("invalid")
    expect(result.inChatMessage).toContain("Space's own chat never works a Task in place")
    expect(result.childReason).toBe("invalid")
    expect(result.runsInA).toBe("background")
    expect(result.runsInB).toBe("background")
  })

  it("handles zero-count reset clamping, post-reset waiting redelivery, pre-reset compactions, forked_from archive counts, and corrupt metadata", async () => {
    const result = await withTempDatabase(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const spaces = yield* SpaceStore
        const sessions = yield* SessionStore
        const chat = yield* ChatWriteStore
        const work = yield* WorkStore

        const space = yield* spaces.create({
          name: "Ops",
          instructions: { kind: "unwritten" }
        })
        const sessionId = yield* sessions.ensureSpaceConversation(space.space_id)

        const t1 = yield* chat.start({
          sessionId,
          clientId: "ops-1",
          requestHash: "ops-1",
          assistantMessageId: "ops-reply-1",
          message: {
            message_id: "ops-1",
            client_id: "ops-1",
            role: ROLE.user,
            content: "First message",
            created_at: T0
          }
        })
        if (t1._tag !== "Started") return yield* Effect.die("Expected run")
        const task = yield* work.createFromChat({
          scope: { kind: "space", spaceId: space.space_id },
          input: { key: "ops-check", text: "Check ops status" },
          sessionId,
          runId: t1.runId,
          capture: { basis: "explicit", reason: "Track ops check" }
        })
        yield* chat.finish({
          runId: t1.runId,
          messages: [
            ...t1.activeMessages,
            {
              message_id: "ops-reply-1",
              role: ROLE.assistant,
              content: "Done.",
              created_at: T0
            }
          ]
        })

        const now = yield* DateTime.now
        const errTs = DateTime.formatIso(DateTime.subtractDuration(now, Duration.seconds(5)))
        yield* sql`INSERT INTO chat_runs (run_id, session_id, status, started_at, updated_at, ended_at, error_code, error_message, metadata_json, assistant_message_id)
          VALUES ('err-before-revert', ${sessionId}, 'error', ${errTs}, ${errTs}, ${errTs}, 'provider_error', 'Failed turn before revert', '{}', 'err-reply')`
        yield* sessions.revert({ sessionId, turns: 1 })
        const eventsBeforeZeroReset = yield* findChatEvents(sql, {
          sessionId,
          now: DateTime.addDuration(now, Duration.seconds(1))
        })
        const zeroReset = yield* sessions.resetContext(sessionId)
        const eventsAfterZeroReset = yield* findChatEvents(sql, {
          sessionId,
          now: DateTime.addDuration(now, Duration.seconds(2))
        })

        const worker = yield* sessions.create({ name: "Worker", spaceId: space.space_id })
        const [taskRow] = yield* sql<{ readonly generation: number }>`
          SELECT generation FROM space_tasks WHERE item_id = ${task.item_id}`
        const taskRunMeta = JSON.stringify({
          run_context: {
            belongs_to: { kind: "task", item_id: task.item_id },
            task: {
              item_id: task.item_id,
              space_id: space.space_id,
              generation: taskRow?.generation ?? 1
            }
          }
        })
        const questionTs = DateTime.formatIso(DateTime.subtractDuration(now, Duration.days(3)))
        yield* sql`INSERT INTO chat_runs (run_id, session_id, status, started_at, updated_at, metadata_json, assistant_message_id)
          VALUES ('task-wait-run', ${worker.sessionId}, 'running', ${questionTs}, ${questionTs}, ${taskRunMeta}, 'task-wait-reply')`
        yield* sql`INSERT INTO run_questions (question_id, run_id, tool_call_id, content, created_at)
          VALUES ('q-still-open', 'task-wait-run', 'tc-1', ${JSON.stringify({ prompt: "Approve deployment?", choices: [] })}, ${questionTs})`
        yield* sql`INSERT INTO chat_event_deliveries (session_id, event_key, message_id, delivered_at)
          VALUES (${sessionId}, 'waiting:q-still-open', 'chat-events:old', ${questionTs})`

        const waitingBeforeReset = yield* findChatEvents(sql, {
          sessionId,
          now: DateTime.addDuration(now, Duration.seconds(2))
        })
        yield* sessions.resetContext(sessionId)
        const waitingAfterReset = yield* findChatEvents(sql, {
          sessionId,
          now: DateTime.addDuration(now, Duration.seconds(3))
        })
        const postResetTurn = yield* chat.start({
          sessionId,
          clientId: "ops-post-wait",
          requestHash: "ops-post-wait",
          assistantMessageId: "ops-post-wait-reply",
          message: {
            message_id: "ops-post-wait",
            client_id: "ops-post-wait",
            role: ROLE.user,
            content: "Check again",
            created_at: DateTime.formatIso(DateTime.addDuration(now, Duration.seconds(4)))
          }
        })
        if (postResetTurn._tag !== "Started") return yield* Effect.die("Expected post-wait turn")
        yield* chat.finish({
          runId: postResetTurn.runId,
          messages: [
            ...postResetTurn.activeMessages,
            {
              message_id: "ops-post-wait-reply",
              role: ROLE.assistant,
              content: "Checked.",
              created_at: DateTime.formatIso(DateTime.addDuration(now, Duration.seconds(5)))
            }
          ]
        })
        const waitingSecondLook = yield* findChatEvents(sql, {
          sessionId,
          now: DateTime.addDuration(now, Duration.days(4))
        })

        const compactedSpace = yield* spaces.create({
          name: "Compacted",
          instructions: { kind: "unwritten" }
        })
        const compactedSessionId = yield* sessions.ensureSpaceConversation(compactedSpace.space_id)
        const preCompact = yield* chat.start({
          sessionId: compactedSessionId,
          clientId: "cmp-1",
          requestHash: "cmp-1",
          assistantMessageId: "cmp-reply-1",
          message: {
            message_id: "cmp-1",
            client_id: "cmp-1",
            role: ROLE.user,
            content: "Pre-compaction turn",
            created_at: T0
          }
        })
        if (preCompact._tag !== "Started") return yield* Effect.die("Expected pre-compact run")
        yield* chat.finish({
          runId: preCompact.runId,
          messages: [
            ...preCompact.activeMessages,
            {
              message_id: "cmp-reply-1",
              role: ROLE.assistant,
              content: "Done.",
              created_at: T0
            }
          ]
        })
        const handoffJson = JSON.stringify({
          message_id: "old-compact",
          role: ROLE.handoff,
          content: "Summary",
          created_at: T1
        })
        yield* sql`INSERT INTO session_messages (session_id, message_id, seq, role, message_json, created_at)
          VALUES (${compactedSessionId}, 'old-compact', 2, ${ROLE.handoff}, ${handoffJson}, ${T1})`
        yield* sql`INSERT INTO chat_compactions (compaction_id, session_id, boundary_seq, messages_before, messages_after, created_at)
          VALUES ('old-compact', ${compactedSessionId}, 2, 2, 1, ${T1})`
        yield* sessions.resetContext(compactedSessionId)
        const t2 = yield* chat.start({
          sessionId: compactedSessionId,
          clientId: "ops-2",
          requestHash: "ops-2",
          assistantMessageId: "ops-reply-2",
          message: {
            message_id: "ops-2",
            client_id: "ops-2",
            role: ROLE.user,
            content: "Post-reset turn after historical compaction",
            created_at: T2
          }
        })
        if (t2._tag !== "Started") return yield* Effect.die("Expected post-reset run")
        yield* chat.finish({
          runId: t2.runId,
          messages: [
            ...t2.activeMessages,
            {
              message_id: "ops-reply-2",
              role: ROLE.assistant,
              content: "Handled cleanly.",
              created_at: T2
            }
          ]
        })
        const branchAfterOldCompaction = yield* sessions.branch(compactedSessionId, {
          upToMessageId: "ops-reply-2",
          requestId: "branch-after-compaction"
        })

        const forkedOnly = yield* sessions.create({ name: "ForkedOnly", spaceId: space.space_id })
        const forkedMsg = JSON.stringify({
          message_id: "inherited-1",
          role: ROLE.user,
          content: "Inherited line",
          created_at: T0,
          forked_from: sessionId
        })
        yield* sql`INSERT INTO session_messages (session_id, message_id, seq, role, message_json, created_at)
          VALUES (${forkedOnly.sessionId}, 'inherited-1', 0, ${ROLE.user}, ${forkedMsg}, ${T0})`
        yield* sessions.archive(forkedOnly.sessionId)
        const archived = yield* sessions.listArchived()
        const forkedArchived = archived.find((entry) => entry.sessionId === forkedOnly.sessionId)

        const corrupt = yield* sessions.create({ name: "Corrupt", spaceId: space.space_id })
        yield* sql`UPDATE sessions SET metadata = '{not-json' WHERE session_id = ${corrupt.sessionId}`
        const corruptReset = yield* sessions.resetContext(corrupt.sessionId).pipe(Effect.flip)

        return {
          eventsBeforeZeroResetKeys: eventsBeforeZeroReset?.batch?.keys ?? [],
          zeroReset,
          eventsAfterZeroResetBatch: eventsAfterZeroReset?.batch,
          waitingBeforeResetBatch: waitingBeforeReset?.batch,
          waitingKeysAfterReset: waitingAfterReset?.batch?.keys ?? [],
          waitingSecondLookBatch: waitingSecondLook?.batch,
          branchAfterOldCompactionCreated: branchAfterOldCompaction !== undefined,
          forkedArchivedCount: forkedArchived?.messageCount ?? -1,
          corruptResetReason: corruptReset.reason
        }
      })
    )

    expect(result.eventsBeforeZeroResetKeys).toEqual(["failed:err-before-revert"])
    expect(result.zeroReset?.messagesCleared).toBe(0)
    expect(result.eventsAfterZeroResetBatch).toBeUndefined()
    expect(result.waitingBeforeResetBatch).toBeUndefined()
    expect(result.waitingKeysAfterReset).toEqual(["waiting:q-still-open"])
    expect(result.waitingSecondLookBatch).toBeUndefined()
    expect(result.branchAfterOldCompactionCreated).toBe(true)
    expect(result.forkedArchivedCount).toBe(0)
    expect(result.corruptResetReason).toBe("storage")
  })
})
