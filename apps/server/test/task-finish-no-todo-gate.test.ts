import { observedKey } from "../src/tools/run-context.js"
import { taskRevision } from "../src/tools/task-handle.js"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { TODO_EXPLANATION, TODO_REASON, TODO_STATUS } from "@arden-hq/protocol/sessions/todos"
import { Effect } from "effect"
import { describe, expect, it } from "vitest"
import { renderTodoReminder } from "../src/context/todo-reminder.js"
import { ACTOR } from "../src/execution/authority.js"
import { ChatWriteStore } from "../src/persistence/chat/store.js"
import { SessionStore } from "../src/persistence/sessions/store.js"
import { SpaceStore } from "../src/persistence/spaces/store.js"
import { TodoStore } from "../src/persistence/todos/store.js"
import { WorkStore } from "../src/persistence/work/store.js"
import { makeObservationRegistry } from "../src/tools/run-context.js"
import { taskTools } from "../src/tools/task-tools.js"
import { withTempDatabase } from "./fixtures/temp-database.js"

const T = "2026-11-26T08:00:00.000Z"

describe("task_finish without todo_update finish gate", () => {
  it("closes a Task on the first task_finish(status: 'done') call even with open session_todos", async () => {
    const result = await withTempDatabase(
      Effect.gen(function* () {
        const chat = yield* ChatWriteStore
        const sessions = yield* SessionStore
        const spaces = yield* SpaceStore
        const work = yield* WorkStore
        const todos = yield* TodoStore
        const tools = yield* taskTools
        const finishTool = tools.find((tool) => tool.definition.name === "task_finish")
        if (finishTool === undefined) throw new Error("task_finish tool missing")

        const space = yield* spaces.create({
          name: "Delivery",
          instructions: { kind: "unwritten" }
        })
        const session = yield* sessions.create({
          name: "Delivery chat",
          spaceId: space.space_id
        })
        const task = yield* work.create(
          { kind: "space", spaceId: space.space_id },
          { key: "ship-notes", text: "Ship release notes" }
        )

        const started = yield* chat.start({
          sessionId: session.sessionId,
          clientId: "msg-finish-1",
          requestHash: "hash-finish-1",
          assistantMessageId: "am-finish-1",
          message: {
            message_id: "msg-finish-1",
            client_id: "msg-finish-1",
            role: ROLE.user,
            content: "Finish the release notes task",
            created_at: T
          }
        })
        if (started._tag !== "Started") throw new Error(`Run did not start: ${started._tag}`)
        const runId = started.runId

        const attachment = yield* work.createAttachment(
          { kind: "item", itemId: task.item_id },
          {
            name: "release-notes.md",
            media_type: "text/markdown",
            data: new Uint8Array(Buffer.from("# Release Notes\nShipped."))
          },
          runId
        )

        const openTodos = [
          {
            content: "Polish appendix",
            status: TODO_STATUS.pending,
            reason: { kind: TODO_REASON.none }
          },
          {
            content: "Double-check links",
            status: TODO_STATUS.in_progress,
            reason: { kind: TODO_REASON.none }
          }
        ] as const
        yield* todos.setAgent(session.sessionId, runId, "call-todo-1", {
          explanation: { kind: TODO_EXPLANATION.given, text: "Working plan" },
          items: openTodos
        })

        const reminder = renderTodoReminder(yield* todos.get(session.sessionId))

        const observations = makeObservationRegistry()
        observations.observe(observedKey.task(task.item_id), taskRevision(task))

        const output = yield* Effect.promise(() =>
          finishTool.execute(
            {
              space_ref: space.space_ref,
              key: "ship-notes",
              status: "done",
              completion_result: "Published the release notes.",
              completion_evidence: [
                {
                  kind: "attachment",
                  name: "release-notes.md",
                  description: "Saved release notes"
                }
              ]
            },
            {
              toolCallId: "call-finish-1",
              signal: new AbortController().signal,
              run: {
                sessionId: session.sessionId,
                treeRootSessionId: session.sessionId,
                runId,
                turnId: "turn-1",
                approvalMode: "ask",
                observations,
                automationId: null,
                authority: {
                  actor: { kind: ACTOR.person, session_id: session.sessionId },
                  owns: { space_id: space.space_id, task_item_id: null },
                  memory: { _tag: "Global" },
                  local: { _tag: "Workspace", root: null },
                  outside: { _tag: "Allowed" }
                }
              }
            },
            { record: () => {} }
          )
        )

        const updated = yield* work.get({ kind: "item", itemId: task.item_id })
        const storedTodos = yield* todos.get(session.sessionId)
        return { output, updated, reminder, storedTodos }
      })
    )

    expect(result.updated.status).toBe("done")
    expect(result.output.preview).toBe("Task completed")
    expect(result.reminder).toContain("Polish appendix")
    expect(result.storedTodos.items).toHaveLength(2)
  })
})
