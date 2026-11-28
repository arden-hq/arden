import { Effect } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { describe, expect, it } from "vitest"
import {
  renderSpaceContext,
  spaceConversationContextSnapshot
} from "../src/context/space-render.js"
import { ACTOR } from "../src/execution/authority.js"
import { SPACE_JOB_PROMPT } from "../src/persistence/automations/job-prompt.js"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { ChatWriteStore } from "../src/persistence/chat/store.js"
import { SessionStore } from "../src/persistence/sessions/store.js"
import { readTaskWorkerContext } from "../src/persistence/sqlite/space-jobs.js"
import { SpaceStore } from "../src/persistence/spaces/store.js"
import { WorkStore } from "../src/persistence/work/store.js"
import { renderSpaceJobPrompt } from "../src/prompts/space-jobs.js"
import { observedKey } from "../src/tools/run-context.js"
import { spaceTools } from "../src/tools/spaces.js"
import { taskHandle, taskRevision } from "../src/tools/task-handle.js"
import { taskTools } from "../src/tools/task-tools.js"
import { withTempDatabase } from "./fixtures/temp-database.js"
import { Wiki } from "../src/wiki/service.js"
import { partialService, runAuthority, serverRunContext } from "./kit.js"

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/
const REF = /^[a-z0-9-]+~[a-z0-9]{6}$/

const noRawIds = (text: string, ids: ReadonlyArray<string>): void => {
  expect(text).not.toMatch(UUID)
  expect(text).not.toContain("work:")
  expect(text).not.toContain("work%3A")
  expect(text).not.toMatch(/\b(space_id|item_id|expected_updated_at|updated_at)\b/)
  for (const id of ids) expect(text).not.toContain(id)
}

const context = (sessionId: string, spaceId: string, runId = "run-1") => {
  const run = serverRunContext({
    sessionId,
    treeRootSessionId: sessionId,
    runId,
    turnId: "turn-1",
    authority: runAuthority({
      actor: { kind: ACTOR.person, session_id: sessionId, turn_id: "turn-1" },
      owns: {
        session_id: sessionId,
        space_id: spaceId,
        automation_id: null,
        chain_depth: 0,
        task_item_id: null
      }
    })
  })
  return {
    toolCallId: "call-1",
    signal: new AbortController().signal,
    run,
    effects: { record: () => {}, applied: () => {}, unchanged: () => {} }
  }
}

const setup = Effect.gen(function* () {
  const spaces = yield* SpaceStore
  const sessions = yield* SessionStore
  const work = yield* WorkStore
  const space = yield* spaces.create({ name: "Delivery", instructions: { kind: "unwritten" } })
  const session = yield* sessions.create({ name: "Delivery chat", spaceId: space.space_id })
  const task = yield* work.create(
    { kind: "space", spaceId: space.space_id },
    { key: "ship-notes", text: "Ship release notes" }
  )
  const wiki = partialService<Wiki["Service"]>("Wiki", {})
  const tools = [
    ...(yield* spaceTools.pipe(Effect.provideService(Wiki, wiki))),
    ...(yield* taskTools)
  ]
  const tool = (name: string) => {
    const found = tools.find((candidate) => candidate.definition.name === name)
    if (found === undefined) throw new Error(`${name} missing`)
    return found
  }
  const chat = yield* ChatWriteStore
  const started = yield* chat.start({
    sessionId: session.sessionId,
    clientId: "msg-1",
    requestHash: "hash-1",
    assistantMessageId: "am-1",
    message: {
      message_id: "msg-1",
      client_id: "msg-1",
      role: ROLE.user,
      content: "Work on the release notes",
      created_at: "2026-11-28T08:00:00.000Z"
    }
  })
  if (started._tag !== "Started") throw new Error(`Run did not start: ${started._tag}`)
  const runId = started.runId
  const call = (name: string, input: unknown, ctx: ReturnType<typeof context>) =>
    Effect.tryPromise({
      try: () =>
        // @ts-expect-error the registry types each tool's input separately
        tool(name).execute(input, ctx, ctx.effects),
      catch: (error) => error
    })
  return { space, session, task, work, spaces, call, runId }
})

describe("Space and Task refs in tools", () => {
  it("mints a ref when a Space or Task is created", async () => {
    const { space, task } = await withTempDatabase(setup)
    expect(space.space_ref).toMatch(REF)
    expect(task.task_ref).toMatch(REF)
    expect(space.space_ref.startsWith("delivery~")).toBe(true)
    expect(task.task_ref.startsWith("ship-release-notes~")).toBe(true)
  })

  it("names Spaces and Tasks by ref in tool results, never by id", async () => {
    const out = await withTempDatabase(
      Effect.gen(function* () {
        const { space, session, task, call, runId } = yield* setup
        const ctx = context(session.sessionId, space.space_id, runId)
        const listed = yield* call("space_list", {}, ctx)
        const one = yield* call("space_list", { space_ref: space.space_ref }, ctx)
        const board = yield* call("space_board_read", { space_ref: space.space_ref }, ctx)
        const read = yield* call("task_get", { space_ref: space.space_ref, key: "ship-notes" }, ctx)
        const byRef = yield* call("task_get", { task_ref: task.task_ref }, ctx)
        return { space, task, listed, one, board, read, byRef, session }
      })
    )
    const ids = [out.space.space_id, out.task.item_id, out.session.sessionId]
    for (const output of [out.listed, out.one, out.board, out.read, out.byRef]) {
      noRawIds(output.content, ids)
    }
    expect(out.listed.content).toContain(`arden:space/${encodeURIComponent(out.space.space_ref)}`)
    expect(out.listed.content).toContain(`space_ref ${out.space.space_ref}`)
    expect(out.board.content).toContain(`arden:task/${encodeURIComponent(out.task.task_ref)}`)
    expect(out.byRef.content).toBe(out.read.content)
  })

  it("refuses a Task change from a run that never read the Task", async () => {
    const out = await withTempDatabase(
      Effect.gen(function* () {
        const { space, session, task, work, call, runId } = yield* setup
        const ctx = context(session.sessionId, space.space_id, runId)
        const refused = yield* call(
          "task_update",
          { space_ref: space.space_ref, key: "ship-notes", patch: { body: "Blind write" } },
          ctx
        ).pipe(Effect.flip)
        const after = yield* work.get({ kind: "item", itemId: task.item_id })
        return { refused, after }
      })
    )
    expect(String(out.refused)).toContain("has not read the Task")
    expect(out.after.body).not.toBe("Blind write")
  })

  it("lists the stored space_ref in the overview after a rename", async () => {
    const out = await withTempDatabase(
      Effect.gen(function* () {
        const { space, spaces } = yield* setup
        yield* spaces.update(space.space_id, {
          expected: { kind: "latest" },
          changes: [{ kind: "name", name: "Shipping" }]
        })
        const overview = yield* spaces.overview()
        return { space, overview }
      })
    )
    const listed = out.overview.spaces.find((entry) => entry.key === out.space.space_id)
    expect(listed?.space_ref).toBe(out.space.space_ref)
  })

  it("changes a Task by space_ref and key with no version code, and refuses it after a change the run missed", async () => {
    const out = await withTempDatabase(
      Effect.gen(function* () {
        const { space, session, task, work, call, runId } = yield* setup
        const ctx = context(session.sessionId, space.space_id, runId)
        yield* call("task_get", { space_ref: space.space_ref, key: "ship-notes" }, ctx)
        const first = yield* call(
          "task_update",
          { space_ref: space.space_ref, key: "ship-notes", patch: { body: "Cut v1" } },
          ctx
        )
        const seen = ctx.run.observations.observed(observedKey.task(task.item_id))
        const current = yield* work.get({ kind: "item", itemId: task.item_id })
        yield* work.update(
          { kind: "item", itemId: task.item_id },
          current.updated_at,
          { body: "Changed elsewhere" },
          undefined,
          undefined,
          "user"
        )
        const stale = yield* call(
          "task_update",
          { space_ref: space.space_ref, key: "ship-notes", patch: { body: "Mine" } },
          ctx
        ).pipe(Effect.flip)
        yield* call("task_get", { space_ref: space.space_ref, key: "ship-notes" }, ctx)
        const retried = yield* call(
          "task_update",
          { space_ref: space.space_ref, key: "ship-notes", patch: { body: "Mine" } },
          ctx
        )
        const after = yield* work.get({ kind: "item", itemId: task.item_id })
        return { first, seen, current, stale, retried, after, task, space }
      })
    )
    noRawIds(out.first.content, [out.space.space_id, out.task.item_id])
    expect(out.first.content).toContain(`arden:task/${encodeURIComponent(out.task.task_ref)}`)
    expect(out.seen).toBe(taskRevision(out.current))
    expect(String(out.stale)).toContain("changed since this run read it")
    expect(out.retried.preview).toBe("Task changes saved")
    expect(out.after.body).toBe("Mine")
  })

  it("rejects a space_ref that names no Space and lists the refs to use", async () => {
    const message = await withTempDatabase(
      Effect.gen(function* () {
        const { space, session, call, runId } = yield* setup
        const ctx = context(session.sessionId, space.space_id, runId)
        const error = yield* call(
          "task_get",
          { space_ref: "nowhere~000000", key: "ship-notes" },
          ctx
        ).pipe(Effect.flip)
        return { text: String(error), space }
      })
    )
    expect(message.text).toContain("nowhere~000000")
    expect(message.text).toContain(message.space.space_ref)
  })

  it("changes Space settings only after space_list showed them, and not after they changed", async () => {
    const out = await withTempDatabase(
      Effect.gen(function* () {
        const { space, session, spaces, call, runId } = yield* setup
        const ctx = context(session.sessionId, space.space_id, runId)
        const input = {
          space_ref: space.space_ref,
          patch: { instructions: "Ship on Fridays." }
        }
        const unread = yield* call("space_settings_update", input, ctx).pipe(Effect.flip)
        yield* call("space_list", {}, ctx)
        yield* spaces.update(space.space_id, {
          expected: { kind: "latest" },
          changes: [{ kind: "name", name: "Delivery team" }]
        })
        const stale = yield* call("space_settings_update", input, ctx).pipe(Effect.flip)
        yield* call("space_list", {}, ctx)
        const saved = yield* call("space_settings_update", input, ctx)
        return { unread, stale, saved, space }
      })
    )
    expect(String(out.unread)).toContain("space_list")
    expect(String(out.stale)).toContain("changed since you read them")
    expect(out.saved.preview).toBe("Delivery team settings updated")
    noRawIds(out.saved.content, [out.space.space_id])
  })

  it("keeps Space and Task context free of UUIDs and legacy work ids", async () => {
    const out = await withTempDatabase(
      Effect.gen(function* () {
        const { space, session, task, work, spaces } = yield* setup
        const sql = yield* SqlClient.SqlClient
        const sessions = yield* SessionStore
        const conversation = yield* sessions.ensureSpaceConversation(space.space_id)
        const snapshot = yield* spaceConversationContextSnapshot({
          spaceId: space.space_id,
          sessionId: conversation,
          spaces,
          memory: undefined,
          work
        })
        if (snapshot === undefined) throw new Error("no Space context")
        const rendered = renderSpaceContext(snapshot.view, {
          maxBytes: 20_000,
          instructionsBytes: 4_000,
          pageBytes: 4_000
        })
        const worker = yield* readTaskWorkerContext(sql, task.item_id)
        if (worker === undefined) throw new Error("no worker context")
        const prompt = renderSpaceJobPrompt({ kind: SPACE_JOB_PROMPT.taskExecution, task: worker })
        return { rendered: rendered.text, prompt, space, task, session, conversation }
      })
    )
    const ids = [out.space.space_id, out.task.item_id, out.session.sessionId, out.conversation]
    for (const text of [out.rendered, out.prompt]) {
      expect(text).not.toMatch(UUID)
      expect(text).not.toContain("work:")
      expect(text).not.toContain("work%3A")
      for (const id of ids) expect(text).not.toContain(id)
    }
    expect(out.rendered).toContain(`arden:task/${encodeURIComponent(out.task.task_ref)}`)
    expect(out.prompt).toContain(`arden:task/${encodeURIComponent(out.task.task_ref)}`)
    expect(out.prompt).toContain(`arden:space/${encodeURIComponent(out.space.space_ref)}`)
  })

  it("prints only the key as the Task handle", () => {
    const run = serverRunContext()
    const handle = taskHandle(run, {
      item_id: "work:none:a",
      stable_key: "a",
      history_revision: null
    })
    expect(handle).toBe("key a")
  })
})
