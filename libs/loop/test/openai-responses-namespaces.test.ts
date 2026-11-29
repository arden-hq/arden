import { ROLE } from "@arden-hq/std/message-vocabulary"
import { describe, expect, it } from "vitest"
import type { ChatMessage } from "../src/contracts/index.js"
import {
  namespacedTools,
  providerNamespace,
  responseItems
} from "../src/providers/openai-responses/request.js"

const declaration = (name: string, group: string) => ({
  name,
  description: name,
  parameters: { type: "object", properties: {} },
  group
})

describe("Responses tool namespaces", () => {
  it("prefixes every Arden group, so none takes a name OpenAI reserves", () => {
    const names = namespacedTools([
      declaration("write_stdin", "terminal"),
      declaration("browser_open", "browser"),
      declaration("wiki_read_page", "wiki")
    ]).map((namespace) => namespace.name)
    expect(names).toEqual(["arden_terminal", "arden_browser", "arden_wiki"])
  })

  it("maps names already sent, so a chat that stored them replays", () => {
    expect(providerNamespace("terminal")).toBe("arden_terminal")
    expect(providerNamespace("browser_tools")).toBe("arden_browser_tools")
    expect(providerNamespace("arden_terminal")).toBe("arden_terminal")
    expect(providerNamespace("constructor")).toBe("arden_constructor")
  })

  it("rewrites stored calls and found tools to the prefixed names", () => {
    const message = {
      role: ROLE.assistant,
      content: null,
      openai_response_items: [
        {
          type: "tool_search_output",
          call_id: "search-1",
          status: "completed",
          execution: "client",
          tools: [{ type: "namespace", name: "terminal", description: "x", tools: [] }]
        },
        {
          type: "function_call",
          call_id: "call-1",
          name: "write_stdin",
          namespace: "terminal",
          arguments: "{}"
        }
      ]
    } as unknown as ChatMessage
    const route: Parameters<typeof responseItems>[2] = {
      provider: "openai",
      api: "responses",
      requested_model: "gpt"
    }
    const items = responseItems(message, new Set(), route)
    expect(items?.map((item) => ("namespace" in item ? item.namespace : undefined))).toEqual([
      undefined,
      "arden_terminal"
    ])
    const found = items?.[0]
    expect(found !== undefined && "tools" in found ? found.tools : []).toMatchObject([
      { name: "arden_terminal" }
    ])
  })
})
