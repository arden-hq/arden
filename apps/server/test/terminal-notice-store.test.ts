import { Effect, Layer } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { dirname } from "node:path"
import { expect, it } from "vitest"
import { ScriptDurability, type ScriptWaitSpec } from "../src/persistence/scripts/durable.js"
import { SessionStore } from "../src/persistence/sessions/store.js"
import {
  PROCESS_EXITED_TOPIC,
  TerminalNoticeStore,
  type DetachedCommand
} from "../src/persistence/terminals/store.js"
import { dataRootLayer } from "../src/runtime/data-root.js"
import { terminalSessionsWithExitRecording } from "../src/terminals/exit-delivery.js"
import { spawnLiveProcess } from "../src/terminals/live-process.js"
import { TerminalSessions } from "../src/terminals/service.js"
import {
  runTestDatabase,
  withTempDatabase,
  withTempDatabaseFile
} from "./fixtures/temp-database.js"

it("records an exit and its tail when the process ends before the running row inserts", async () => {
  await withTempDatabaseFile((filename) =>
    runTestDatabase(
      filename,
      Effect.gen(function* () {
        const sessions = yield* SessionStore
        const { sessionId } = yield* sessions.create({ name: "Fast exit" })
        const notices = yield* TerminalNoticeStore
        const exited = Promise.withResolvers<void>()
        const terminalLayer = terminalSessionsWithExitRecording.pipe(
          Layer.provide(
            Layer.succeed(TerminalNoticeStore, {
              ...notices,
              track: (command) =>
                Effect.promise(() => exited.promise).pipe(Effect.andThen(notices.track(command)))
            })
          ),
          Layer.provide(dataRootLayer({ kind: "disk", databasePath: filename }))
        )
        yield* Effect.gen(function* () {
          const terminals = yield* TerminalSessions
          const cwd = dirname(filename)
          const process = spawnLiveProcess(
            { executable: "/bin/echo", args: ["last output"], cwd, env: {} },
            { input: "closed" }
          )
          process.onExit(() => exited.resolve())
          const { id } = terminals.start({
            sessionId,
            runId: "run-fast",
            toolCallId: "exec",
            command: "echo last output",
            cwd,
            access: "host",
            approvalMode: "allow",
            process
          })
          const detached = yield* Effect.promise(() => terminals.detach(id, 0))
          expect(detached?.exit).toEqual({ kind: "code", code: 0 })
        }).pipe(Effect.provide(terminalLayer))
        const { due } = yield* notices.due(Date.now() + 2_000)
        expect(due).toEqual([
          expect.objectContaining({
            outcome: "completed",
            content: expect.stringContaining("Last output:\nlast output")
          })
        ])
      })
    )
  )
})

it("keeps a fast exit available for late waits in its chat and ignores duplicate exit records", async () => {
  await withTempDatabase(
    Effect.gen(function* () {
      const sessions = yield* SessionStore
      const owner = yield* sessions.create({ name: "Owner" })
      const other = yield* sessions.create({ name: "Other" })
      const notices = yield* TerminalNoticeStore
      const durability = yield* ScriptDurability
      const sql = yield* SqlClient.SqlClient
      const now = Date.now()
      const command: DetachedCommand = {
        sessionId: owner.sessionId,
        clientId: "completion-1",
        toolCallId: "exec",
        terminalId: 42,
        pid: undefined,
        processStart: undefined,
        command: "true",
        approvalMode: "allow",
        startedAt: now
      }
      const record = notices.exited({
        command,
        exit: { outcome: "completed", exitCode: 0, signal: undefined },
        notice: { content: "Process exited", dueAtMs: now }
      })
      yield* notices.track(command)
      yield* record
      yield* record
      yield* notices.settle(command)
      yield* record
      expect(yield* notices.due(now)).toEqual({ due: [], nextDueAt: undefined })
      expect(yield* sql`SELECT seq, session_id FROM script_events`).toEqual([
        { seq: 1, session_id: owner.sessionId }
      ])

      const wait = (sessionId: string, ref: string, match: Record<string, number>) => {
        const spec = {
          kind: "event",
          filter: { topic: PROCESS_EXITED_TOPIC, match },
          timeoutAtMs: undefined
        } satisfies ScriptWaitSpec
        return durability.wait({ ref, sessionId, segment: 0, seq: 0, now: Date.now(), spec })
      }
      expect(yield* wait(other.sessionId, "wf-other-exact", { terminal_id: 42 })).toEqual({
        kind: "waiting"
      })
      expect(yield* wait(other.sessionId, "wf-other-all", {})).toEqual({ kind: "waiting" })
      expect(yield* wait(owner.sessionId, "wf-owner", { terminal_id: 42 })).toMatchObject({
        kind: "settled",
        result: {
          kind: "event",
          event: {
            topic: PROCESS_EXITED_TOPIC,
            payload: {
              terminal_id: 42,
              tool_call_id: "exec",
              outcome: "completed",
              exit_code: 0,
              signal: null
            }
          }
        }
      })

      yield* notices.track({ ...command, terminalId: 43, clientId: "completion-2" })
      yield* notices.track({ ...command, terminalId: 44, clientId: "completion-3" })
      yield* notices.exited({
        command: { ...command, terminalId: 44 },
        exit: { outcome: "failed", exitCode: 1, signal: undefined },
        notice: { content: "Pending notice", dueAtMs: now }
      })
      expect(yield* sessions.archive(owner.sessionId)).toBe(true)
      expect(yield* sessions.permanentDelete(owner.sessionId)).toBe(true)
      yield* notices.exited({
        command: { ...command, terminalId: 43 },
        exit: { outcome: "failed", exitCode: 1, signal: undefined },
        notice: undefined
      })
      yield* record
      expect(yield* sql`SELECT terminal_id FROM terminal_notices`).toEqual([])
      expect(yield* sql`SELECT seq FROM script_events`).toEqual([])
    })
  )
})
