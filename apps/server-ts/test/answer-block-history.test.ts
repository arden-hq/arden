import { ROLE } from "@arden-hq/std/message-vocabulary"
import { Effect } from "effect"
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
  it("counts answers with blocks back from the latest", async () => {
    const records = history.map((message, index) => ({
      sequence: index + 1,
      role: message.role,
      messageId: message.message_id,
      envelope: { content: message.content }
    }))
    const transcript = {
      conversationPage: () => Effect.succeed({ records })
    } as unknown as Parameters<typeof findAnswer>[0]
    const pick = (answer: number) =>
      Effect.runPromise(findAnswer(transcript, "chat", answer)).then((record) => record?.sequence)
    expect(await pick(1)).toBe(4)
    expect(await pick(2)).toBe(2)
    expect(await pick(3)).toBeUndefined()
  })
})
