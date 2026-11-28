import { Effect } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { expect, it } from "vitest"

import { namedPublicRef } from "../src/persistence/public-ref.js"
import { findTaskFile, TASK_FILE_MATCH } from "../src/persistence/sqlite/task-files.js"
import { SpaceStore } from "../src/persistence/spaces/store.js"
import { taskFileRef, WorkStore } from "../src/persistence/work/store.js"
import { withTempDatabase } from "./fixtures/temp-database.js"

const bytes = (text: string) => new Uint8Array(Buffer.from(text))

it("tells two same-named Task files apart by ref and refuses the bare name", async () => {
  const outcome = await withTempDatabase(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const space = yield* (yield* SpaceStore).create({
        name: "Delivery",
        instructions: { kind: "unwritten" }
      })
      const work = yield* WorkStore
      const task = yield* work.create(
        { kind: "space", spaceId: space.space_id },
        { key: "ship", text: "Ship it" }
      )
      const address = { kind: "item", itemId: task.item_id } as const
      const first = yield* work.createAttachment(address, {
        name: "report.md",
        media_type: "text/markdown",
        data: bytes("first")
      })
      const second = yield* work.createAttachment(address, {
        name: "report.md",
        media_type: "text/markdown",
        data: bytes("second")
      })
      const lone = yield* work.createAttachment(address, {
        name: "notes.md",
        media_type: "text/markdown",
        data: bytes("notes")
      })
      return {
        first,
        second,
        lone,
        byName: yield* findTaskFile(sql, task.item_id, { name: "report.md" }),
        byFirstRef: yield* findTaskFile(sql, task.item_id, { name: taskFileRef(first) }),
        bySecondRef: yield* findTaskFile(sql, task.item_id, { name: taskFileRef(second) }),
        loneByName: yield* findTaskFile(sql, task.item_id, { name: "notes.md" }),
        unknown: yield* findTaskFile(sql, task.item_id, { name: "other.md" })
      }
    })
  )
  expect(outcome.byName).toEqual({
    kind: TASK_FILE_MATCH.ambiguous,
    refs: [taskFileRef(outcome.first), taskFileRef(outcome.second)]
  })
  expect(outcome.byFirstRef).toMatchObject({
    kind: TASK_FILE_MATCH.found,
    file: { attachment_id: outcome.first.attachment_id }
  })
  expect(outcome.bySecondRef).toMatchObject({
    kind: TASK_FILE_MATCH.found,
    file: { attachment_id: outcome.second.attachment_id }
  })
  expect(outcome.loneByName).toMatchObject({
    kind: TASK_FILE_MATCH.found,
    file: { attachment_id: outcome.lone.attachment_id }
  })
  expect(outcome.unknown).toEqual({ kind: TASK_FILE_MATCH.missing })
})

it("names a thing with no ASCII letters without calling it an automation", () => {
  expect(namedPublicRef("Привет", "id-1")).toMatch(/^item~[0-9a-z]{6}$/u)
  expect(namedPublicRef("Привет", "id-2")).not.toBe(namedPublicRef("Привет", "id-1"))
})
