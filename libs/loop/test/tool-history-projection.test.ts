import { ROLE } from "@arden-hq/std/message-vocabulary"
import { describe, expect, it } from "vitest"
import type { ChatMessage, ToolCall } from "../src/index.js"
import { projectToolHistory } from "../src/providers/kit/index.js"

const call = (id: string, async?: true): ToolCall => ({
  id,
  type: "function",
  function: { name: "lookup", arguments: "{}" },
  ...(async === undefined ? {} : { async })
})
const IMAGE = { type: "image", media_type: "image/png", data: "iVBORw0KGgo" } as const

const stored: ReadonlyArray<ChatMessage> = [
  { role: ROLE.user, content: "Go" },
  { role: ROLE.assistant, content: "", tool_calls: [call("sync"), call("bg", true)] },
  { role: ROLE.tool, tool_call_id: "sync", content: "S out", model_content: [IMAGE] },
  { role: ROLE.tool, tool_call_id: "bg", content: "running", async_tool_launch: { call_id: "bg" } },
  { role: ROLE.assistant, content: "Waiting" },
  { role: ROLE.tool, tool_call_id: "bg", content: "B out" }
]

const media = (id: string) => ({
  role: ROLE.user,
  content: [
    {
      type: "context",
      content_type: "tool_result_media",
      content: "Media returned by tool lookup.",
      metadata: { tool_call_id: id, tool_name: "lookup" }
    },
    IMAGE
  ]
})

describe("projectToolHistory", () => {
  it("keeps tool context separate from raw output without labeling it as media", () => {
    const context = { type: "context", content_type: "status", content: "Pending" } as const
    const result = { role: ROLE.tool, tool_call_id: "sync", content: "{}" }
    const messages: ReadonlyArray<ChatMessage> = [
      { role: ROLE.assistant, tool_calls: [call("sync")] },
      { ...result, model_content: [context] }
    ]
    const projected = projectToolHistory({ messages, nativeAsync: true })
    expect(projected).toEqual([messages[0], result, { role: ROLE.user, content: [context] }])
  })

  it("gives a message route the receipt as output and the late result as context", () => {
    expect(projectToolHistory({ messages: stored, nativeAsync: false })).toEqual([
      { role: ROLE.user, content: "Go" },
      { role: ROLE.assistant, content: "", tool_calls: [call("sync"), call("bg")] },
      { role: ROLE.tool, tool_call_id: "sync", content: "S out" },
      media("sync"),
      {
        role: ROLE.tool,
        tool_call_id: "bg",
        content: "running",
        async_tool_launch: { call_id: "bg" }
      },
      { role: ROLE.assistant, content: "Waiting" },
      {
        role: ROLE.user,
        content: [
          {
            type: "context",
            content_type: "async_tool_result",
            content: "B out",
            metadata: { tool_call_id: "bg", tool_name: "lookup" }
          }
        ]
      }
    ])
  })

  it.each([false, true])(
    "keeps earlier history and a fresh reply when a launch ID is reused (native %s)",
    (nativeAsync) => {
      const fresh: ReadonlyArray<ChatMessage> = [
        { role: ROLE.assistant, tool_calls: [call("bg")] },
        { role: ROLE.tool, tool_call_id: "bg", content: "Fresh" }
      ]
      for (const prior of [stored, stored.slice(0, -1)]) {
        const earlier = projectToolHistory({ messages: prior, nativeAsync })
        const next = projectToolHistory({ messages: [...prior, ...fresh], nativeAsync })
        expect(next).toEqual([...earlier, ...fresh])
      }
    }
  )

  it("gives a native route the late result as the call's output and no receipt", () => {
    expect(projectToolHistory({ messages: stored, nativeAsync: true })).toEqual([
      { role: ROLE.user, content: "Go" },
      { role: ROLE.assistant, content: "", tool_calls: [call("sync"), call("bg", true)] },
      { role: ROLE.tool, tool_call_id: "sync", content: "S out" },
      media("sync"),
      { role: ROLE.assistant, content: "Waiting" },
      { role: ROLE.tool, tool_call_id: "bg", content: "B out" }
    ])
  })

  it("keeps the receipt on a native route for a call the provider did not start in the background", () => {
    const moved: ReadonlyArray<ChatMessage> = [
      { role: "assistant", content: "", tool_calls: [call("slow")] },
      {
        role: "tool",
        tool_call_id: "slow",
        content: "running",
        async_tool_launch: { call_id: "slow" }
      },
      { role: "assistant", content: "Started" },
      { role: "tool", tool_call_id: "slow", content: "Done" }
    ]
    expect(projectToolHistory({ messages: moved, nativeAsync: true })).toEqual([
      moved[0],
      moved[1],
      moved[2],
      {
        role: "user",
        content: [
          {
            type: "context",
            content_type: "async_tool_result",
            content: "Done",
            metadata: { tool_call_id: "slow", tool_name: "lookup" }
          }
        ]
      }
    ])
  })

  it("never changes what it gave for a message once later messages arrive", () => {
    const histories: ReadonlyArray<ReadonlyArray<ChatMessage>> = [
      stored,
      [
        { role: ROLE.assistant, content: "", tool_calls: [call("slow"), call("quick")] },
        { role: ROLE.tool, tool_call_id: "quick", content: "Q out" },
        {
          role: ROLE.tool,
          tool_call_id: "slow",
          content: "running",
          async_tool_launch: { call_id: "slow" }
        },
        { role: ROLE.tool, tool_call_id: "slow", content: "Done", model_content: [IMAGE] },
        { role: ROLE.assistant, content: "Both back" }
      ]
    ]
    for (const history of histories)
      for (const nativeAsync of [false, true]) {
        const full = projectToolHistory({ messages: history, nativeAsync })
        for (let end = 0; end <= history.length; end += 1) {
          const prefix = projectToolHistory({ messages: history.slice(0, end), nativeAsync })
          expect(full.slice(0, prefix.length)).toEqual(prefix)
        }
      }
  })
})
