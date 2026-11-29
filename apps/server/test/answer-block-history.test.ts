import { ROLE } from "@arden-hq/std/message-vocabulary"
import type { ChatMessage } from "@arden-hq/loop"
import { describe, expect, it } from "vitest"

import { projectAnswerBlocks } from "../src/context/answer-blocks.js"
import { findAnswer } from "../src/tools/artifacts.js"

const block = (title: string) => `\`\`\`arden:ui\n{"title":"${title}"}\n\`\`\``

const history = [
  { role: ROLE.user, message_id: "11111111-1111-4111-8111-111111111111", content: "first" },
  {
    role: ROLE.assistant,
    message_id: "22222222-2222-4222-8222-222222222222",
    content: `One\n${block("a")}\n${block("b")}`
  },
  { role: ROLE.user, message_id: "33333333-3333-4333-8333-333333333333", content: "second" },
  {
    role: ROLE.assistant,
    message_id: "44444444-4444-4444-8444-444444444444",
    content: `Two\n${block("c")}`
  },
  { role: ROLE.user, message_id: "55555555-5555-4555-8555-555555555555", content: "third" },
  {
    role: ROLE.assistant,
    message_id: "66666666-6666-4666-8666-666666666666",
    content: "No block here"
  },
  { role: ROLE.user, message_id: "77777777-7777-4777-8777-777777777777", content: "fourth" }
]

describe("answer block history lines", () => {
  it("names old blocks by answer number and block number, with no message id", () => {
    const projected = projectAnswerBlocks(history)
    const first = String(projected[1]?.content)
    const second = String(projected[3]?.content)
    expect(first).toContain("(answer_block_read: answer 2, block 1)")
    expect(first).toContain("(answer_block_read: answer 2, block 2)")
    expect(second).toContain("(answer_block_read: answer 1, block 1)")
    expect(first + second).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/u)
    expect(first + second).not.toContain("message_id")
  })
})

describe("answer block lookup", () => {
  const messages = history as unknown as ReadonlyArray<ChatMessage>

  it("counts answers with blocks back from the latest", () => {
    expect(findAnswer(messages, 1)?.message_id).toBe(history[3]?.message_id)
    expect(findAnswer(messages, 2)?.message_id).toBe(history[1]?.message_id)
    expect(findAnswer(messages, 3)).toBeUndefined()
  })

  it("resolves the number the history line shows, however long the history", () => {
    const longer = [
      ...Array.from({ length: 150 }, (_, index) => [
        { role: ROLE.user, message_id: `user-${index}`, content: `ask ${index}` },
        {
          role: ROLE.assistant,
          message_id: `answer-${index}`,
          content: `Answer ${index}\n${block(String(index))}`
        }
      ]).flat(),
      { role: ROLE.user, message_id: "last", content: "now" }
    ] as unknown as ReadonlyArray<ChatMessage>
    const projected = projectAnswerBlocks(longer)
    const oldest = String(projected[1]?.content)
    expect(oldest).toContain("answer 150, block 1")
    expect(findAnswer(longer, 150)?.message_id).toBe("answer-0")
  })

  it("ignores an interactive block emitted in the same assistant turn as the tool call", () => {
    const withSameTurn = [
      ...messages,
      {
        role: ROLE.assistant,
        message_id: "88888888-8888-4888-8888-888888888888",
        content: `Same turn\n${block("new")}`,
        tool_calls: [
          {
            id: "call-read-1",
            type: "function",
            function: { name: "answer_block_read", arguments: '{"answer":1}' }
          }
        ]
      }
    ] as unknown as ReadonlyArray<ChatMessage>
    expect(findAnswer(withSameTurn, 1, "call-read-1")?.message_id).toBe(history[3]?.message_id)
    expect(findAnswer(withSameTurn, 2, "call-read-1")?.message_id).toBe(history[1]?.message_id)
  })

  it("ignores an earlier assistant text fragment emitted in the same split response", () => {
    const withSplitResponse = [
      ...messages,
      {
        role: ROLE.assistant,
        message_id: "99999999-9999-4999-8999-999999999999",
        content: `Split text\n${block("split")}`
      },
      {
        role: ROLE.assistant,
        message_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        content: "",
        tool_calls: [
          {
            id: "call-read-2",
            type: "function",
            function: { name: "answer_block_read", arguments: '{"answer":1}' }
          }
        ]
      }
    ] as unknown as ReadonlyArray<ChatMessage>
    expect(findAnswer(withSplitResponse, 1, "call-read-2")?.message_id).toBe(history[3]?.message_id)
    expect(findAnswer(withSplitResponse, 2, "call-read-2")?.message_id).toBe(history[1]?.message_id)
  })
})
