import { CHANGE_ENTRY_OUTCOME } from "@arden-hq/protocol/chat"
import { errorMessage } from "@arden-hq/std/errors"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { Effect } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { describe, expect, it } from "vitest"
import { ChatWriteStore } from "../src/persistence/chat/store.js"
import { SessionStore } from "../src/persistence/sessions/store.js"
import { SpaceStore } from "../src/persistence/spaces/store.js"
import {
  MUTATION_RESOURCE,
  mutationReceiptHost,
  type MutationOperationIdentity,
  type MutationReceiptV1
} from "../src/persistence/tools/mutation-receipt.js"
import { taskWriteProof } from "../src/persistence/work/completion-write.js"
import { WorkStore } from "../src/persistence/work/store.js"
import { TaskDoneDossiers } from "../src/persistence/work/task-done.js"
import { makeObservationRegistry, observedKey } from "../src/tools/run-context.js"
import { taskRevision } from "../src/tools/task-handle.js"
import { taskTools } from "../src/tools/task-tools.js"
import { withTempDatabase } from "./fixtures/temp-database.js"
import { runAuthority, serverRunContext } from "./kit.js"

const T = "2026-12-19T08:00:00.000Z"
const LATER = "2026-12-19T08:00:01.000Z"

const resultJson = (input: {
  readonly identity: MutationOperationIdentity
  readonly outcome: MutationReceiptV1["outcome"]
  readonly isError?: true
}): string =>
  JSON.stringify({
    content: "Done.",
    preview: "Done",
    ...(input.isError === undefined ? {} : { is_error: true }),
    host: mutationReceiptHost({
      identity: input.identity,
      outcome: input.outcome,
      resource: { kind: MUTATION_RESOURCE.none }
    })
  })

const OUTCOMES = Object.values(CHANGE_ENTRY_OUTCOME)

describe("taskWriteProof", () => {
  it("counts only an applied receipt as a write and an unchanged receipt as read evidence", () => {
    const identity = { runId: "run-1", toolCallId: "call-1" }
    expect(
      Object.fromEntries(
        OUTCOMES.map((outcome) => [
          outcome,
          taskWriteProof(resultJson({ identity, outcome }), identity)
        ])
      )
    ).toEqual({
      applied: "applied",
      no_op: "unchanged",
      failed: "unproven",
      unconfirmed: "unproven",
      unknown: "unproven"
    })
    expect({
      failedCall: taskWriteProof(
        resultJson({ identity, outcome: CHANGE_ENTRY_OUTCOME.applied, isError: true }),
        identity
      ),
      otherCall: taskWriteProof(
        resultJson({ identity: { runId: "run-1", toolCallId: "call-2" }, outcome: "applied" }),
        identity
      ),
      noResult: taskWriteProof(null, identity),
      noReceipt: taskWriteProof(JSON.stringify({ content: "Done.", preview: "Done" }), identity)
    }).toEqual({
      failedCall: "unproven",
      otherCall: "unproven",
      noResult: "unproven",
      noReceipt: "unproven"
    })
  })

  it("refuses a Task finish that cites a failed, unconfirmed or unchanged write and shows the critic none of them as a write", async () => {
    const result = await withTempDatabase(
      Effect.gen(function* () {
        const chat = yield* ChatWriteStore
        const sessions = yield* SessionStore
        const spaces = yield* SpaceStore
        const work = yield* WorkStore
        const dossiers = yield* TaskDoneDossiers
        const sql = yield* SqlClient.SqlClient
        const finish = (yield* taskTools).find((tool) => tool.definition.name === "task_finish")
        if (finish === undefined) return yield* Effect.die("task_finish tool missing")
        const space = yield* spaces.create({ name: "Launch", instructions: { kind: "unwritten" } })
        const session = yield* sessions.create({ name: "Launch chat", spaceId: space.space_id })
        const task = yield* work.create(
          { kind: "space", spaceId: space.space_id },
          { key: "blog-post", text: "Publish the launch post" }
        )
        const started = yield* chat.start({
          sessionId: session.sessionId,
          clientId: "msg-1",
          requestHash: "hash-1",
          assistantMessageId: "am-1",
          message: {
            message_id: "msg-1",
            client_id: "msg-1",
            role: ROLE.user,
            content: "Publish the launch post on the blog",
            created_at: T
          }
        })
        if (started._tag !== "Started")
          return yield* Effect.die(`Run did not start: ${started._tag}`)
        const runId = started.runId
        for (const outcome of OUTCOMES) {
          const json = resultJson({ identity: { runId, toolCallId: `call-${outcome}` }, outcome })
          yield* sql`INSERT INTO tool_calls (run_id, session_id, tool_call_id, tool_name,
              arguments_json, changes_state, status, result_json, started_at, ended_at, effect)
            VALUES (${runId}, ${session.sessionId}, ${`call-${outcome}`}, 'blog_publish', '{}', 1,
              'completed', ${json}, ${T}, ${LATER}, 'external')`
        }
        const observations = makeObservationRegistry()
        const attempt = (toolCallId: string) =>
          Effect.gen(function* () {
            const current = yield* work.get({ kind: "item", itemId: task.item_id })
            observations.observe(observedKey.task(task.item_id), taskRevision(current))
            return yield* Effect.promise(() =>
              finish
                .execute(
                  {
                    space_ref: space.space_ref,
                    key: "blog-post",
                    status: "done",
                    completion_result: "Published the launch post.",
                    completion_evidence: [
                      { kind: "tool", tool_call_id: toolCallId, description: "The post is live" }
                    ]
                  },
                  {
                    toolCallId: `finish-${toolCallId}`,
                    signal: new AbortController().signal,
                    messages: [],
                    run: serverRunContext({
                      sessionId: session.sessionId,
                      runId,
                      observations,
                      authority: runAuthority({
                        owns: {
                          session_id: session.sessionId,
                          space_id: space.space_id,
                          automation_id: null,
                          chain_depth: 0,
                          task_item_id: null
                        }
                      })
                    })
                  }
                )
                .then(
                  (output) => ({ kind: "finished", preview: output.preview }) as const,
                  (cause: unknown) => ({ kind: "refused", message: errorMessage(cause) }) as const
                )
            )
          })
        const dossier = yield* dossiers.read({
          itemId: task.item_id,
          runId,
          evidence: OUTCOMES.map((outcome) => ({
            kind: "tool" as const,
            tool_call_id: `call-${outcome}`,
            description: "The post is live"
          }))
        })
        const refused = {
          failed: yield* attempt("call-failed"),
          unconfirmed: yield* attempt("call-unconfirmed"),
          no_op: yield* attempt("call-no_op"),
          unknown: yield* attempt("call-unknown")
        }
        const openStatus = (yield* work.get({ kind: "item", itemId: task.item_id })).status
        const applied = yield* attempt("call-applied")
        const doneStatus = (yield* work.get({ kind: "item", itemId: task.item_id })).status
        return {
          proofs: dossier?.cited.map((receipt) =>
            receipt.kind === "call" ? [receipt.toolCallId, receipt.proof] : [receipt.kind]
          ),
          refused,
          openStatus,
          applied,
          doneStatus
        }
      })
    )
    const unproven = {
      kind: "refused",
      message:
        "That write failed or its outcome is unconfirmed. Preserve the draft with task_save_result; keep the Task open if the requested publication is still missing."
    }
    expect(result).toEqual({
      proofs: [
        ["call-applied", "applied"],
        ["call-no_op", "unchanged"],
        ["call-failed", "unproven"],
        ["call-unconfirmed", "unproven"],
        ["call-unknown", "unproven"]
      ],
      refused: {
        failed: unproven,
        unconfirmed: unproven,
        no_op: {
          kind: "refused",
          message:
            "That call changed nothing: it found its target already in that state, which is read evidence, not a write. Record it with task_criterion_met, or cite the write that made the change."
        },
        unknown: unproven
      },
      openStatus: "open",
      applied: { kind: "finished", preview: "Task completed" },
      doneStatus: "done"
    })
  })
})
