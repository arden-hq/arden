import { CACHE_TTL, CANONICAL_HISTORY_RESULT, ToolChoice, type ChatMessage } from "@arden-hq/loop"
import { makeAnthropicMessagesProvider } from "@arden-hq/loop/providers/anthropic-messages"
import { makeOpenAiResponsesProvider } from "@arden-hq/loop/providers/openai-responses"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { Effect, Schema } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { makeManagedOutputWriter } from "../src/artifacts/managed-output/managed-output.js"
import { makeContextVmStep, projectContextVmMessages } from "../src/chat/context-vm-step.js"
import { toChatRunnerMessages } from "../src/chat/run-driver-support.js"
import type { StructuredCompletion } from "../src/models/structured-completion.js"
import {
  placeCollapsedBlocks,
  rebuildView,
  selectBlocks
} from "../src/persistence/context-vm/model.js"
import { ContextVmStore } from "../src/persistence/context-vm/store.js"
import { SessionStore } from "../src/persistence/sessions/store.js"
import type { StoredMessageEnvelope } from "../src/persistence/transcript/model.js"
import { makeScriptRlmHost } from "../src/tools/code-mode-rlm.js"
import { executeScript } from "../src/workflows/runtime/script-runtime.js"
import { withTempDatabase } from "./fixtures/temp-database.js"
import {
  appendMessages,
  generationOf,
  seedChat,
  text,
  toolCall,
  toolResult,
  transcriptIds,
  TURN
} from "./context-vm-kit.js"
import { partialService } from "./kit.js"

const conversation = [
  text("u1", "user", "Find the budget"),
  toolCall("a1", ["c1"]),
  toolResult("t1", "c1", "budget.csv has 400 rows"),
  text("u2", "user", "Now the totals"),
  text("a2", "assistant", "Totals are 12 and 30"),
  toolCall("a3", ["c2"])
]

const ids = (messages: ReadonlyArray<{ readonly message_id?: string | undefined }>) =>
  messages.map((message) => message.message_id)

describe("Context VM model", () => {
  it("selects whole tool units, refuses unfinished calls and places collapses where their blocks were", () => {
    expect(selectBlocks(conversation, ["t1"])).toEqual({
      kind: "selected",
      blockIds: ["a1", "t1"]
    })
    expect(selectBlocks(conversation, ["a3"])).toEqual({
      kind: "refused",
      reason: "a3 is part of an unfinished tool call or background launch"
    })
    expect(selectBlocks(conversation, ["gone"])).toEqual({
      kind: "refused",
      reason: "gone is not in the active context"
    })
    const collapse = {
      collapseId: "k1",
      blockIds: ["a1"],
      summary: "Read the CSV",
      createdAtGeneration: 0
    }
    const rebuilt = rebuildView(conversation, {
      tombstones: [{ blockId: "u2", createdAtGeneration: 0 }],
      collapses: [collapse]
    })
    expect({ ...rebuilt, kept: ids(rebuilt.kept) }).toEqual({
      kept: ["u1", "a2", "a3"],
      reanchored: [],
      deferredTombstones: [],
      deferredCollapses: [],
      tombstoned: ["u2"],
      collapsed: [{ collapse, blockIds: ["a1", "t1"], anchorId: "a2" }]
    })
    const summary = {
      message_id: "s1",
      role: ROLE.developer,
      arden_context_source: "context_vm_collapse",
      arden_context_vm_anchor: "a2"
    }
    expect(ids(placeCollapsedBlocks([...rebuilt.kept, summary]))).toEqual(["u1", "s1", "a2", "a3"])
  })
})

it("projects collapse evidence after a pending tool reply on both provider wires", async () => {
  const collapsed: ChatMessage = {
    role: ROLE.developer,
    message_id: "summary",
    content: "Collapsed evidence",
    arden_context_source: "context_vm_collapse",
    arden_context_vm_anchor: "result"
  }
  const messages = projectContextVmMessages(
    [
      { role: ROLE.system, content: "Runtime instructions" },
      { role: ROLE.user, message_id: "request", content: "Check the budget" },
      {
        role: ROLE.assistant,
        message_id: "call",
        tool_calls: [
          {
            id: "toolu_budget",
            type: "function",
            function: { name: "read_budget", arguments: "{}" }
          }
        ]
      },
      { role: ROLE.tool, message_id: "result", tool_call_id: "toolu_budget", content: "42" },
      collapsed,
      {
        role: ROLE.developer,
        content: "Oversized pin that the current route cannot fit",
        arden_context_source: "context_vm_pin"
      }
    ],
    1
  )
  const requests: Array<unknown> = []
  const fetch: typeof globalThis.fetch = async (_, init) => {
    requests.push(JSON.parse(typeof init?.body === "string" ? init.body : "{}"))
    return Response.json({ error: { message: "fixture stopped" } }, { status: 400 })
  }
  const providers = [
    [makeAnthropicMessagesProvider({ fetch, maxAttempts: 1 }), "claude-sonnet-4-6"],
    [
      makeOpenAiResponsesProvider({
        auth: { headers: async () => ({ authorization: "Bearer fixture" }) },
        fetch,
        maxAttempts: 1
      }),
      "gpt-5.4"
    ]
  ] as const
  for (const [provider, model] of providers) {
    await expect(
      (async () => {
        for await (const _item of await provider.stream({
          model,
          messages,
          cacheTtl: CACHE_TTL.long,
          cacheScope: "ctx-wire",
          tools: [],
          toolChoice: ToolChoice.NONE,
          renderInteraction: () => ""
        })) {
        }
      })()
    ).rejects.toThrow()
  }
  expect(requests).toHaveLength(2)
  expect(requests[0]).toMatchObject({
    messages: [
      { role: "user", content: [{ text: "Check the budget" }] },
      { role: "assistant", content: [{ type: "tool_use", id: "toolu_budget" }] },
      {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: "toolu_budget", content: "42" },
          { text: "Collapsed evidence" },
          {
            text: "[Context VM] Pin budget (1 tokens) reached; omitted pins: pin. Call ctx.list() or ctx.unpin(...) to manage pinned blocks.",
            cache_control: { type: "ephemeral", ttl: "1h" }
          }
        ]
      }
    ]
  })
  expect(requests[1]).toMatchObject({
    prompt_cache_key: "ctx-wire",
    input: [
      expect.objectContaining({ role: "user" }),
      expect.objectContaining({ type: "function_call", call_id: "toolu_budget" }),
      expect.objectContaining({
        type: "function_call_output",
        call_id: "toolu_budget",
        output: "42"
      }),
      expect.objectContaining({
        role: "user",
        content: "Collapsed evidence"
      }),
      expect.objectContaining({
        role: "user",
        content: expect.stringContaining("Pin budget (1 tokens) reached")
      })
    ]
  })
})

describe("Context VM store", () => {
  it("caps pins, refuses unfinished tool calls and rebuilds the active view without deleting the transcript", async () => {
    await withTempDatabase(
      Effect.gen(function* () {
        const store = yield* ContextVmStore
        const sql = yield* SqlClient.SqlClient
        const sessionId = yield* seedChat({ runId: "run-1" })
        yield* appendMessages(sessionId, conversation)
        const pin = (pinId: string, offset: number, approxTokens: number) =>
          store.pin({
            sessionId,
            budgetTokens: 10,
            pin: {
              pinId,
              ref: "arden:managed-output/output~aaaaaa.text",
              offset,
              limit: 4,
              label: undefined,
              content: "rows",
              approxTokens
            }
          })
        expect((yield* pin("p1", 0, 6)).kind).toBe("pinned")
        expect(yield* pin("p2", 4, 6)).toEqual({
          kind: "over_budget",
          requestedTokens: 6,
          usedTokens: 6,
          budgetTokens: 10
        })
        expect(yield* pin("p3", 0, 6)).toMatchObject({ kind: "pinned", pin: { pinId: "p1" } })

        expect((yield* store.unpin({ sessionId, target: "u2" })).kind).toBe("refused")
        expect(yield* store.drop({ sessionId, blockId: "a3" })).toEqual({
          kind: "refused",
          reason: "a3 is part of an unfinished tool call or background launch"
        })
        expect(yield* store.drop({ sessionId, blockId: "t1" })).toEqual({
          kind: "recorded",
          pinIds: [],
          blockIds: ["a1", "t1"]
        })
        const collapse = (collapseId: string, blockIds: ReadonlyArray<string>) =>
          store.collapse({ sessionId, collapseId, blockIds, summary: "User asked for totals" })
        expect(yield* collapse("k1", ["u2", "a2"])).toEqual({
          kind: "recorded",
          pinIds: [],
          blockIds: ["u2", "a2"]
        })
        expect(yield* collapse("k2", ["a2"])).toEqual({
          kind: "refused",
          reason: "a2 is already part of a pending collapse"
        })
        expect((yield* collapse("k3", ["a3"])).kind).toBe("refused")

        const invalidMode = yield* sql`INSERT INTO session_context_vm (session_id, mode, updated_at)
          VALUES ('other', 'sometimes', ${TURN})`.pipe(Effect.flip)
        expect(String(invalidMode.cause)).toContain("ConstraintError")

        const state = yield* store.state({ sessionId, defaultMode: "epoch" })
        expect({
          mode: state.mode,
          tombstones: state.tombstones.map((tombstone) => tombstone.blockId),
          collapses: state.collapses.map((pending) => pending.blockIds)
        }).toEqual({ mode: "epoch", tombstones: ["a1", "t1"], collapses: [["u2", "a2"]] })

        const before = yield* generationOf(sessionId)
        const conflict = yield* store
          .materialize({
            sessionId,
            turnId: TURN,
            expectedGeneration: state.generation,
            expectedIds: ["u1"]
          })
          .pipe(Effect.flip)
        expect(conflict.reason).toBe("conflict")
        const rebuilt = yield* store.materialize({
          sessionId,
          turnId: TURN,
          expectedGeneration: state.generation,
          expectedIds: ids(conversation).flatMap((id) => id ?? [])
        })
        if (rebuilt.kind !== "rebuilt") throw new Error("expected a rebuild")
        expect(ids(rebuilt.messages)).toEqual(["u1", "a3", "context-vm:k1"])
        expect(rebuilt.messages.at(-1)).toMatchObject({
          role: ROLE.developer,
          arden_context_source: "context_vm_collapse",
          arden_context_vm_anchor: "a3"
        })
        expect(yield* generationOf(sessionId)).toBe((before ?? 0) + 1)
        expect(yield* transcriptIds(sessionId)).toEqual([...ids(conversation), "context-vm:k1"])
        const after = yield* store.view({ sessionId, defaultMode: "epoch" })
        expect({
          active: ids(after.messages),
          tombstones: after.state.tombstones,
          collapses: after.state.collapses,
          pins: after.state.pins.map((kept) => kept.pinId)
        }).toEqual({
          active: ["u1", "a3", "context-vm:k1"],
          tombstones: [],
          collapses: [],
          pins: ["p1"]
        })
      })
    )
  })
})

it("rejects foreign blocks, preserves open launch receipts, and cleans session-owned VM rows", async () => {
  await withTempDatabase(
    Effect.gen(function* () {
      const store = yield* ContextVmStore
      const sessions = yield* SessionStore
      const sql = yield* SqlClient.SqlClient
      const source = yield* seedChat({})
      const other = yield* seedChat({})
      yield* appendMessages(source, [
        ...conversation.slice(0, 5),
        toolCall("call-later", ["pending"]),
        { ...toolResult("launch", "pending"), async_tool_launch: { call_id: "pending" } },
        { ...text("runtime", "user", "System-defined constraint"), role: ROLE.developer }
      ])
      expect((yield* store.drop({ sessionId: other, blockId: "u1" })).kind).toBe("refused")
      expect(
        (yield* store.collapse({
          sessionId: other,
          collapseId: "k",
          blockIds: ["a1"],
          summary: "No"
        })).kind
      ).toBe("refused")
      expect((yield* store.drop({ sessionId: source, blockId: "launch" })).kind).toBe("refused")
      expect((yield* store.drop({ sessionId: source, blockId: "runtime" })).kind).toBe("refused")
      yield* store.drop({ sessionId: source, blockId: "u1" })
      yield* store.collapse({
        sessionId: source,
        collapseId: "k",
        blockIds: ["t1"],
        summary: "Earlier evidence"
      })
      expect((yield* store.drop({ sessionId: source, blockId: "t1" })).kind).toBe("refused")
      yield* store.requestFlush(source)
      yield* store.pin({
        sessionId: source,
        budgetTokens: 50,
        pin: {
          pinId: "pin-cleanup",
          ref: "ref",
          offset: 0,
          limit: 1,
          content: "x",
          label: undefined,
          approxTokens: 1
        }
      })
      const ownerRows = sql<{ readonly session_id: string }>`
      SELECT session_id FROM session_context_vm
      UNION ALL SELECT session_id FROM session_context_pins
      UNION ALL SELECT session_id FROM session_context_tombstones
      UNION ALL SELECT session_id FROM session_context_collapses`
      expect(yield* ownerRows).toEqual(Array.from({ length: 4 }, () => ({ session_id: source })))
      yield* sessions.archive(source)
      expect(yield* sessions.permanentDelete(source)).toBe(true)
      expect(yield* ownerRows).toEqual([])
    })
  )
})

it("orders adjacent collapses by their transcript positions and repairs a removed anchor", async () => {
  await withTempDatabase(
    Effect.gen(function* () {
      const store = yield* ContextVmStore
      const sessionId = yield* seedChat({ runId: "run-1" })
      const messages = [
        text("earlier", "user", "Earlier"),
        text("later", "assistant", "Later"),
        text("anchor", "user", "Anchor"),
        text("next", "assistant", "Next")
      ]
      yield* appendMessages(sessionId, messages)
      yield* store.collapse({
        sessionId,
        collapseId: "b",
        blockIds: ["later"],
        summary: "Later evidence"
      })
      yield* store.collapse({
        sessionId,
        collapseId: "a",
        blockIds: ["earlier"],
        summary: "Earlier evidence"
      })
      const materialize = (expectedIds: ReadonlyArray<string>, expectedGeneration: number) =>
        store.materialize({ sessionId, turnId: TURN, expectedIds, expectedGeneration })
      const state = yield* store.state({ sessionId, defaultMode: "epoch" })
      const first = yield* materialize(
        messages.map((message) => message.message_id),
        state.generation
      )
      if (first.kind !== "rebuilt") throw new Error("expected a rebuild")
      expect(ids(placeCollapsedBlocks(first.messages))).toEqual([
        "context-vm:a",
        "context-vm:b",
        "anchor",
        "next"
      ])
      yield* store.drop({ sessionId, blockId: "anchor" })
      const second = yield* materialize(
        first.messages.map((message) => message.message_id),
        first.contextGeneration
      )
      if (second.kind !== "rebuilt") throw new Error("expected a second rebuild")
      const view = yield* store.view({ sessionId, defaultMode: "epoch" })
      expect(ids(placeCollapsedBlocks(view.messages))).toEqual([
        "context-vm:a",
        "context-vm:b",
        "next"
      ])
    })
  )
})

it("charges retired pin blocks until their tombstones rebuild the active view", async () => {
  await withTempDatabase(
    Effect.gen(function* () {
      const store = yield* ContextVmStore
      const sessionId = yield* seedChat({ runId: "run-1" })
      const pin = (pinId: string, offset: number) =>
        store.pin({
          sessionId,
          budgetTokens: 10,
          pin: {
            pinId,
            ref: "ref",
            offset,
            limit: 15,
            content: "123456789012345",
            label: undefined,
            approxTokens: 5
          }
        })
      yield* pin("first", 0)
      yield* appendMessages(sessionId, [
        {
          ...text("pin-message", "user", "123456789012345"),
          role: ROLE.developer,
          arden_context_source: "context_vm_pin",
          arden_context_pin_id: "first"
        }
      ])
      expect((yield* store.drop({ sessionId, blockId: "pin-message" })).kind).toBe("refused")
      yield* store.unpin({ sessionId, target: "first" })
      yield* pin("second", 15)
      expect(yield* pin("third", 30)).toEqual({
        kind: "over_budget",
        requestedTokens: 5,
        usedTokens: 10,
        budgetTokens: 10
      })
      const state = yield* store.state({ sessionId, defaultMode: "epoch" })
      yield* store.materialize({
        sessionId,
        turnId: TURN,
        expectedIds: ["pin-message"],
        expectedGeneration: state.generation
      })
      expect(yield* pin("third", 30)).toMatchObject({ kind: "pinned", usedTokens: 10 })
    })
  )
})

describe("Context VM loop step", () => {
  it("buffers drops in epoch mode, rebuilds on compaction, flush or immediate mode, and keeps pins appended", async () => {
    await withTempDatabase(
      Effect.gen(function* () {
        const store = yield* ContextVmStore
        const sessionId = yield* seedChat({ runId: "run-1" })
        yield* appendMessages(sessionId, conversation.slice(0, 5))
        yield* store.pin({
          sessionId,
          budgetTokens: 100,
          pin: {
            pinId: "p1",
            ref: "arden:managed-output/output~aaaaaa.text",
            offset: 0,
            limit: 4,
            label: "rows",
            content: "rows",
            approxTokens: 2
          }
        })
        yield* store.drop({ sessionId, blockId: "u2" })
        const step = makeContextVmStep({
          port: {
            state: (id) => Effect.runPromise(store.state({ sessionId: id, defaultMode: "epoch" })),
            materialize: (input) =>
              Effect.runPromise(
                store
                  .materialize(input)
                  .pipe(
                    Effect.flatMap((result) =>
                      result.kind === "unchanged"
                        ? Effect.succeed(undefined)
                        : toChatRunnerMessages(input.sessionId, result.messages)
                    )
                  )
              )
          },
          input: { sessionId, runId: "run-1", turnId: TURN },
          cacheTtlMs: 60 * 60_000,
          now: () => Date.parse("2026-12-18T10:01:00.000Z")
        })
        const activeView = Effect.gen(function* () {
          const view = yield* store.view({ sessionId, defaultMode: "epoch" })
          const messages = yield* toChatRunnerMessages(sessionId, view.messages)
          const system: ChatMessage = { role: ROLE.system, content: "system" }
          const loop: ReadonlyArray<ChatMessage> = [system, ...messages]
          return loop
        })
        const run = (messages: ReadonlyArray<ChatMessage>) =>
          Effect.promise(async () =>
            step({
              step: 1,
              messages,
              model: "test-model",
              toolChoice: ToolChoice.AUTO,
              previousResponse: null
            })
          )

        const first = yield* run(yield* activeView)
        if (first.kind !== CANONICAL_HISTORY_RESULT.append) throw new Error("expected a pin")
        expect(first.messages).toMatchObject([
          {
            role: ROLE.developer,
            arden_context_source: "context_vm_pin",
            arden_context_pin_id: "p1"
          }
        ])
        yield* appendMessages(
          sessionId,
          first.messages.map((message): StoredMessageEnvelope => ({
            message_id: message.message_id ?? "pin",
            role: ROLE.developer,
            created_at: "2026-12-18T10:00:30.000Z",
            content: typeof message.content === "string" ? message.content : "",
            arden_context_source: "context_vm_pin",
            arden_context_pin_id: "p1"
          }))
        )
        expect((yield* run(yield* activeView)).kind).toBe(CANONICAL_HISTORY_RESULT.unchanged)

        yield* store.requestFlush(sessionId)
        const rebuilt = yield* run(yield* activeView)
        if (rebuilt.kind !== CANONICAL_HISTORY_RESULT.replace) throw new Error("expected a rebuild")
        expect(ids(rebuilt.messages)).toEqual([
          undefined,
          "u1",
          "a1",
          "t1",
          "a2",
          ids(first.messages)[0]
        ])

        yield* store.setMode({ sessionId, mode: "immediate" })
        yield* store.drop({ sessionId, blockId: "a2" })
        const immediate = yield* run(yield* activeView)
        expect(
          immediate.kind === CANONICAL_HISTORY_RESULT.replace ? ids(immediate.messages) : []
        ).toEqual([undefined, "u1", "a1", "t1", ids(first.messages)[0]])

        yield* store.setMode({ sessionId, mode: "epoch" })
        yield* store.collapse({
          sessionId,
          collapseId: "k1",
          blockIds: ["t1"],
          summary: "CSV read"
        })
        expect((yield* run(yield* activeView)).kind).toBe(CANONICAL_HISTORY_RESULT.unchanged)
        yield* store.requestFlush(sessionId)
        const flushed = yield* run(yield* activeView)
        expect(
          flushed.kind === CANONICAL_HISTORY_RESULT.replace ? ids(flushed.messages) : []
        ).toEqual([undefined, "u1", ids(first.messages)[0], "context-vm:k1"])

        const compacted = yield* run([
          { role: ROLE.system, content: "system" },
          { role: ROLE.user, message_id: "u1", content: "Find the budget" }
        ])
        expect(compacted).toMatchObject({
          kind: CANONICAL_HISTORY_RESULT.append,
          messages: [{ arden_context_pin_id: "p1" }]
        })
      })
    )
  })

  it("rebuilds over stored messages and keeps unstored ones in place", async () => {
    await withTempDatabase(
      Effect.gen(function* () {
        const store = yield* ContextVmStore
        const sessionId = yield* seedChat({ runId: "run-1" })
        yield* appendMessages(sessionId, conversation.slice(0, 5))
        yield* store.drop({ sessionId, blockId: "u2" })
        yield* store.requestFlush(sessionId)
        const step = makeContextVmStep({
          port: {
            state: (id) => Effect.runPromise(store.state({ sessionId: id, defaultMode: "epoch" })),
            materialize: (input) =>
              Effect.runPromise(
                store
                  .materialize(input)
                  .pipe(
                    Effect.flatMap((result) =>
                      result.kind === "unchanged"
                        ? Effect.succeed(undefined)
                        : toChatRunnerMessages(input.sessionId, result.messages)
                    )
                  )
              )
          },
          input: { sessionId, runId: "run-1", turnId: TURN },
          cacheTtlMs: 60 * 60_000
        })
        const view = yield* store.view({ sessionId, defaultMode: "epoch" })
        const stored = yield* toChatRunnerMessages(sessionId, view.messages)
        const unstored: ChatMessage = { role: ROLE.user, content: "steer: use the totals tab" }
        const loop: ReadonlyArray<ChatMessage> = [
          { role: ROLE.system, content: "system" },
          ...stored.slice(0, 4),
          unstored,
          ...stored.slice(4)
        ]
        const result = yield* Effect.promise(async () =>
          step({
            step: 1,
            messages: loop,
            model: "test-model",
            toolChoice: ToolChoice.AUTO,
            previousResponse: null
          })
        )
        expect(
          result.kind === CANONICAL_HISTORY_RESULT.replace
            ? result.messages.map((message) => message.message_id ?? message.content)
            : result.kind
        ).toEqual(["system", "u1", "a1", "t1", "steer: use the totals tab", "a2"])
        expect((yield* store.state({ sessionId, defaultMode: "epoch" })).flushRequested).toBe(false)
      })
    )
  })
})

it("removes a pin checkpointed after an earlier unpin with no active copy", async () => {
  await withTempDatabase(
    Effect.gen(function* () {
      const store = yield* ContextVmStore
      const sessionId = yield* seedChat({ runId: "run-1" })
      yield* store.pin({
        sessionId,
        budgetTokens: 100,
        pin: {
          pinId: "late-pin",
          ref: "ref",
          offset: 0,
          limit: 5,
          label: undefined,
          content: "value",
          approxTokens: 2
        }
      })
      expect(yield* store.unpin({ sessionId, target: "late-pin" })).toEqual({
        kind: "recorded",
        pinIds: ["late-pin"],
        blockIds: []
      })
      yield* appendMessages(sessionId, [
        {
          ...text("late-pin-message", "user", "value"),
          role: ROLE.developer,
          arden_context_source: "context_vm_pin",
          arden_context_pin_session_id: sessionId,
          arden_context_pin_id: "late-pin"
        }
      ])
      const inherited: StoredMessageEnvelope = {
        ...text("inherited-pin", "user", "from earlier fork history"),
        role: ROLE.developer,
        arden_context_source: "context_vm_pin",
        arden_context_pin_session_id: "original-session",
        arden_context_pin_id: "inherited"
      }
      yield* appendMessages(sessionId, [inherited])
      const view = yield* store.view({ sessionId, defaultMode: "epoch" })
      const result = yield* store.materialize({
        sessionId,
        turnId: TURN,
        expectedGeneration: view.state.generation,
        expectedIds: ["late-pin-message", "inherited-pin"]
      })
      expect(result).toMatchObject({
        kind: "rebuilt",
        tombstoned: ["late-pin-message"],
        messages: [inherited]
      })
    })
  )
})

describe("Code Mode ctx", () => {
  const unusedStructured = partialService<StructuredCompletion["Service"]>(
    "StructuredCompletion",
    {}
  )
  const runCtx = (host: ReturnType<typeof makeScriptRlmHost>, code: string) =>
    Effect.promise(async () => {
      const outcome = await executeScript({
        code,
        args: {},
        parentToolCallId: "call-ctx",
        signal: new AbortController().signal,
        executionProfileHash: "profile",
        rlm: host,
        agent: async () => null,
        tool: async () => null
      })
      if (outcome.status !== "completed") throw new Error(outcome.error.message)
      return outcome.value
    })

  it("pins only the chat's own saved outputs within budget and keeps research to list, pin and unpin", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "arden-ctx-"))
    const outputs = makeManagedOutputWriter(path.join(root, "managed-outputs"))
    try {
      await withTempDatabase(
        Effect.gen(function* () {
          const store = yield* ContextVmStore
          const sessionId = yield* seedChat({ runId: "run-1" })
          yield* appendMessages(sessionId, conversation)
          const reads: Array<string> = []
          const hostFor = (owner: string, readOnly: boolean, contextWindow: number) =>
            makeScriptRlmHost({
              run: { sessionId: owner },
              outputs: {
                ...outputs,
                readSlice: (input) => {
                  reads.push(input.ref)
                  return outputs.readSlice(input)
                }
              },
              structured: unusedStructured,
              context: { store, defaultMode: "epoch", contextWindow: async () => contextWindow },
              readOnly
            })
          const own = yield* Effect.promise(() =>
            hostFor(sessionId, false, 200_000).deliver({
              text: "alpha\nbeta\ngamma\n".repeat(20),
              format: "text",
              parentToolCallId: "call-1"
            })
          )
          const foreign = yield* Effect.promise(() =>
            hostFor("someone-else", false, 200_000).deliver({
              text: "secret",
              format: "text",
              parentToolCallId: "call-2"
            })
          )
          const value = yield* runCtx(
            hostFor(sessionId, true, 200_000),
            `
            const errors = []
            await blob.info(${JSON.stringify(own.ref)})
            const pinned = await ctx.pin(${JSON.stringify(own.ref)}, { offset: 6, limit: 4, label: "beta" })
            try { await ctx.pin(${JSON.stringify(foreign.source)}) } catch (e) { errors.push(e.message) }
            try { await ctx.unpin("u1") } catch (e) { errors.push(e.message) }
            try { await ctx.drop("u1") } catch (e) { errors.push(e.message) }
            try { await ctx.collapse(["u1"], "short") } catch (e) { errors.push(e.message) }
            try { await ctx.flush() } catch (e) { errors.push(e.message) }
            try { await ctx.setMode("immediate") } catch (e) { errors.push(e.message) }
            const blocks = await ctx.list()
            let mutated = true
            try { blocks[0].blockId = "x" } catch { mutated = false }
            const unpinned = await ctx.unpin(${JSON.stringify(own.source)})
            return { pinned, errors, kinds: blocks.map((b) => [b.blockId, b.kind, b.openToolCall]), mutated, unpinned }
          `
          )
          expect(reads.filter((ref) => ref === own.source)).toEqual([own.source])
          expect(value).toEqual({
            pinned: {
              pinId: expect.stringMatching(/^pin_/),
              ref: own.ref,
              offset: 6,
              limit: 4,
              label: "beta",
              approxTokens: 65,
              usedTokens: 65,
              budgetTokens: 32_000
            },
            errors: [
              `${foreign.source} cannot be read from this chat: Managed-output ref is not owned by this Session`,
              "u1 does not identify a pin in the active context",
              "Research Code Mode cannot call ctx.drop; it can list, pin and unpin its own context",
              "Research Code Mode cannot call ctx.collapse; it can list, pin and unpin its own context",
              "Research Code Mode cannot call ctx.flush; it can list, pin and unpin its own context",
              "Research Code Mode cannot call ctx.setMode; it can list, pin and unpin its own context"
            ],
            kinds: [
              ["u1", "message", false],
              ["a1", "tool_call", false],
              ["t1", "tool_result", false],
              ["u2", "message", false],
              ["a2", "message", false],
              ["a3", "tool_call", true]
            ],
            mutated: false,
            unpinned: { unpinned: [expect.stringMatching(/^pin_/)], tombstoned: [] }
          })
          const invalid = yield* runCtx(
            hostFor(sessionId, false, 200_000),
            `const errors = [];
             for (const block of [undefined, {blockId: "u1"}]) {
               try {await ctx.drop(block)} catch (error) {errors.push(error.message)}
             }
             return errors`
          )
          expect(invalid).toEqual([
            "ctx.drop blockId must not be empty",
            "ctx.drop blockId must be a string"
          ])
          const overBudget = yield* runCtx(
            hostFor(sessionId, false, 40),
            `try { await ctx.pin(${JSON.stringify(own.ref)}) } catch (e) { return e.message }`
          )
          expect(overBudget).toMatch(
            /^Pinning needs about \d+ tokens, and 0 of 10 pinned tokens are in use\./
          )
          const flushed = yield* runCtx(
            hostFor(sessionId, false, 200_000),
            `return [await ctx.setMode("immediate"), await ctx.flush()]`
          )
          expect(Schema.is(Schema.Json)(flushed) && flushed).toEqual([
            { mode: "immediate" },
            { flushRequested: true }
          ])
          expect(yield* store.state({ sessionId, defaultMode: "epoch" })).toMatchObject({
            mode: "immediate",
            flushRequested: true
          })
        })
      )
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it("reconciles uncheckpointed UUID developer messages on overflow and accounts for media dimensions", async () => {
    await withTempDatabase(
      Effect.gen(function* () {
        const store = yield* ContextVmStore
        const sessionId = yield* seedChat({ runId: "run-overflow" })
        yield* appendMessages(sessionId, [
          {
            message_id: "u1",
            role: ROLE.user,
            content: "First question",
            created_at: "2026-12-19T00:00:00.000Z"
          },
          {
            message_id: "a1",
            role: ROLE.assistant,
            content: "Large detailed answer ".repeat(40),
            created_at: "2026-12-19T00:00:01.000Z"
          },
          {
            message_id: "u2",
            role: ROLE.user,
            content: "Follow-up",
            created_at: "2026-12-19T00:00:02.000Z"
          }
        ])
        yield* store.drop({ sessionId, blockId: "a1" })
        let persisted: ReadonlyArray<string> = ["u1", "a1", "u2"]
        const step = makeContextVmStep({
          port: {
            state: (id) => Effect.runPromise(store.state({ sessionId: id, defaultMode: "epoch" })),
            materialize: (req) =>
              Effect.runPromise(
                store
                  .materialize(req)
                  .pipe(Effect.map((res) => (res.kind === "unchanged" ? undefined : res.messages)))
              )
          },
          input: { sessionId, runId: "run-overflow", turnId: "turn-overflow" },
          cacheTtlMs: 300_000,
          persistedIds: () => persisted,
          onMaterialized: (ids) => {
            persisted = ids
          },
          overflowOnly: true
        })
        const result = yield* Effect.promise(() =>
          step({
            step: 0,
            model: "claude-sonnet-4-6",
            toolChoice: ToolChoice.AUTO,
            previousResponse: null,
            contextOverflow: true,
            messages: [
              { role: ROLE.system, content: "System" },
              { message_id: "u1", role: ROLE.user, content: "First question" },
              {
                message_id: "a1",
                role: ROLE.assistant,
                content: "Large detailed answer ".repeat(40)
              },
              { message_id: "u2", role: ROLE.user, content: "Follow-up" },
              {
                message_id: "runtime-uuid-not-persisted",
                role: ROLE.developer,
                content: "Runtime update minted before failed request"
              }
            ]
          })
        )
        expect(result.kind).toBe("replace")
        if (result.kind === "replace") {
          expect(result.overflowAnswered).toBe(true)
          expect(result.messages.map((m) => m.message_id)).toEqual([
            undefined,
            "u1",
            "u2",
            "runtime-uuid-not-persisted"
          ])
        }
        expect(persisted).toEqual(["u1", "u2"])
      })
    )
    const pngHeader = Buffer.alloc(24)
    pngHeader.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0)
    pngHeader.writeUInt32BE(1200, 16)
    pngHeader.writeUInt32BE(900, 20)
    const { estimateHistoryTokens } = await import("../src/context/planner.js")
    const tokens = estimateHistoryTokens([
      {
        role: ROLE.user,
        content: [{ type: "image", media_type: "image/png", data: pngHeader.toString("base64") }]
      }
    ])
    expect(tokens).toBeGreaterThanOrEqual(1_400)
    const toolMediaTokens = estimateHistoryTokens([
      {
        role: ROLE.tool,
        content: "screenshot captured",
        model_content: [
          { type: "image", media_type: "image/png", data: pngHeader.toString("base64") }
        ]
      }
    ])
    expect(toolMediaTokens).toBeGreaterThanOrEqual(1_400)
    const { effectiveCompactionTrigger } = await import("../src/models/host.js")
    expect(
      effectiveCompactionTrigger({
        hardLimit: 100_000,
        compactionTrigger: 98_000,
        outputCap: 16_000
      })
    ).toBe(84_000)
    expect(
      effectiveCompactionTrigger({
        hardLimit: 4_096,
        compactionTrigger: 3_500,
        outputCap: 8_192
      })
    ).toBe(3_072)
  })
})
