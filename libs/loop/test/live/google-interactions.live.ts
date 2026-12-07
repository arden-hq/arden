import { errorMessage } from "@arden-hq/std/errors"
import { ROLE } from "@arden-hq/std/message-vocabulary"

import {
  ToolChoice,
  usageInputTokens,
  type ChatMessage,
  type CompletionResponse,
  type ModelProvider,
  type ModelProviderRequest,
  type ToolEntry,
  type Toolset
} from "../../src/contracts/index.js"
import { makeAgent } from "../../src/index.js"
import { makeGoogleInteractionsProvider } from "../../src/providers/google-interactions/provider.js"

const requiredKey = (): string => {
  const key = process.env.GEMINI_API_KEY ?? process.env.GOOGLE_API_KEY
  if (key === undefined || key.trim().length === 0) {
    throw new Error("GEMINI_API_KEY or GOOGLE_API_KEY is required")
  }
  return key.trim()
}

const apiKey = requiredKey()
const model = process.env.GEMINI_MODEL ?? "gemini-4-neon"
const argonModel = process.env.GEMINI_ARGON_MODEL ?? "gemini-4-argon"
const effort = process.env.GEMINI_EFFORT ?? "low"
const skipped = new Set((process.env.GEMINI_SKIP ?? "").split(",").filter(Boolean))

const runSalt = globalThis.crypto.randomUUID()
const sharedManual = [
  `Manual revision: ${runSalt}`,
  ...Array.from(
    { length: 400 },
    (_, index) =>
      `Policy ${index + 1}: Standard SLA response time is 4 hours for tier ${(index % 3) + 1} accounts in region ${(index % 5) + 1}. Escalate billing disputes above $5,000 to regional finance and log ticket code FIN-${1000 + index}.`
  )
].join("\n")

const systemPrompt =
  "Answer concisely using only the policy manual and available tools. Never invent values."

const loggedFetch: typeof globalThis.fetch = async (input, init) => {
  const start = performance.now()
  const response = await globalThis.fetch(input, init)
  console.log(
    `  HTTP ${response.status} in ${Math.round(performance.now() - start)}ms (${String(input)})`
  )
  return response
}

const makeProvider = (): ModelProvider =>
  makeGoogleInteractionsProvider({
    providerId: "gemini-live",
    auth: { headers: async () => ({ "x-goog-api-key": apiKey }) },
    fetch: loggedFetch,
    idleTimeoutMs: 120_000,
    maxAttempts: 2
  })

const streamOne = async (
  provider: ModelProvider,
  request: ModelProviderRequest
): Promise<CompletionResponse> => {
  let completed: CompletionResponse | undefined
  for await (const item of await provider.stream(request)) {
    if (item._tag === "Completed") completed = item
  }
  if (completed === undefined) throw new Error("Stream ended without Completed response")
  return completed
}

const formatUsage = (response: CompletionResponse): string => {
  const totalIn = usageInputTokens(response.usage)
  const cached = response.usage.cache_read_tokens
  const rate = totalIn > 0 ? ((cached / totalIn) * 100).toFixed(1) : "0.0"
  return `in=${totalIn} cached=${cached} (${rate}%) out=${response.usage.completion_tokens}`
}

const assert = (condition: boolean, message: string): void => {
  if (!condition) throw new Error(message)
}

const cases: ReadonlyArray<{ readonly name: string; readonly run: () => Promise<string> }> = [
  {
    name: "cache-hit-and-sse-replay",
    run: async () => {
      const provider = makeProvider()
      const baseTools = [
        {
          name: "lookup_ticket",
          description: "Look up a finance ticket status.",
          parameters: {
            type: "object",
            properties: { code: { type: "string" } },
            required: ["code"]
          }
        }
      ]
      const turn1Messages: ReadonlyArray<ChatMessage> = [
        { role: ROLE.system, content: systemPrompt },
        {
          role: ROLE.user,
          content: `${sharedManual}\n\nQuestion: What is the SLA response time?`
        }
      ]
      const turn1 = await streamOne(provider, {
        model,
        messages: turn1Messages,
        renderInteraction: () => "",
        tools: baseTools,
        deferredTools: [],
        toolChoice: ToolChoice.AUTO,
        maxOutputTokens: 4_096,
        reasoningEffort: effort
      })
      assert(
        turn1.message.provider_state !== undefined,
        "turn1 missing provider_state replay steps"
      )

      const turn2 = await streamOne(provider, {
        model,
        messages: [
          ...turn1Messages,
          turn1.message,
          { role: ROLE.user, content: "Where do billing disputes above $5,000 go?" }
        ],
        renderInteraction: () => "",
        tools: baseTools,
        deferredTools: [],
        toolChoice: ToolChoice.AUTO,
        maxOutputTokens: 4_096,
        reasoningEffort: effort
      })
      assert(
        turn2.usage.cache_read_tokens > 0,
        `expected cache hit on turn2, got ${formatUsage(turn2)}`
      )

      const turn3MaxTokens = await streamOne(provider, {
        model,
        messages: [
          ...turn1Messages,
          turn1.message,
          { role: ROLE.user, content: "Summarize the SLA rule in one sentence. Do not call tools." }
        ],
        renderInteraction: () => "",
        tools: baseTools,
        deferredTools: [],
        toolChoice: ToolChoice.AUTO,
        maxOutputTokens: 1_024,
        reasoningEffort: effort
      })

      assert(
        turn3MaxTokens.usage.cache_read_tokens > 0,
        `expected cache hit when lowering max_output_tokens, got ${formatUsage(turn3MaxTokens)}`
      )

      const turn4ToolNone = await streamOne(provider, {
        model,
        messages: [
          ...turn1Messages,
          turn1.message,
          { role: ROLE.user, content: "Summarize the two answers in one sentence without tools." }
        ],
        renderInteraction: () => "",
        tools: baseTools,
        deferredTools: [],
        toolChoice: ToolChoice.NONE,
        maxOutputTokens: 4_096,
        reasoningEffort: effort
      })
      assert(
        turn4ToolNone.usage.cache_read_tokens > 0,
        `expected cache hit on multi-turn toolChoice=none, got ${formatUsage(turn4ToolNone)}`
      )
      return `turn1[${formatUsage(turn1)}] turn2[${formatUsage(turn2)}] max_tokens=1024[${formatUsage(turn3MaxTokens)}] tool_choice=none[${formatUsage(turn4ToolNone)}]`
    }
  },
  {
    name: "preload-tool-search-and-disconnect",
    run: async () => {
      const coreEntry: ToolEntry = {
        description: "Ping a region health endpoint.",
        parameters: {
          type: "object",
          properties: { region: { type: "string" } },
          required: ["region"]
        },
        meta: { name: "ping_region" }
      }
      const preloadedEntry: ToolEntry = {
        description: "Record a short audit note for this conversation.",
        parameters: {
          type: "object",
          properties: { note: { type: "string" } },
          required: ["note"]
        },
        meta: { name: "record_audit_note", deferred: true }
      }
      const searchedEntry: ToolEntry = {
        description: "Convert a USD dispute amount into EUR.",
        parameters: {
          type: "object",
          properties: { amount_usd: { type: "number" } },
          required: ["amount_usd"]
        },
        meta: { name: "convert_usd_to_eur", deferred: true }
      }
      const deferredBgEntry: ToolEntry = {
        description: "Run an asynchronous background compliance check.",
        parameters: {
          type: "object",
          properties: { ticket: { type: "string" } },
          required: ["ticket"]
        },
        meta: { name: "background_compliance_check", deferred: true, background: true }
      }

      let includeDeferred = true
      const activeEntries = (): ReadonlyArray<ToolEntry> =>
        includeDeferred ? [coreEntry, preloadedEntry, searchedEntry, deferredBgEntry] : [coreEntry]
      const toolset: Toolset = {
        entries: () => activeEntries(),
        loadedNames: () => [],
        load: () => {},
        metadata: (name) => activeEntries().find((entry) => entry.meta.name === name)?.meta,
        execute: async (request) => {
          if (request.name === "convert_usd_to_eur") {
            return { content: "5000 USD = 4600 EUR", preview: "4600 EUR" }
          }
          if (request.name === "record_audit_note") {
            return { content: "Audit note saved.", preview: "Audit note saved." }
          }
          return { content: `ok:${request.name}`, preview: `ok:${request.name}` }
        }
      }

      const provider = makeProvider()
      const agent = makeAgent(
        { model, reasoningEffort: effort, maxIterations: 6 },
        { provider, toolset, preloadTools: ["record_audit_note"] }
      )
      const run1 = await agent.run([
        { role: ROLE.system, content: systemPrompt },
        {
          role: ROLE.user,
          content: `${sharedManual}\n\nUse tool_search to load convert_usd_to_eur, convert 5000 USD to EUR, and report the EUR figure.`
        }
      ])
      assert(
        run1.text.includes("4600") || run1.text.includes("4,600"),
        `unexpected run1: ${run1.text}`
      )

      includeDeferred = false
      const run2 = await agent.run([
        ...run1.messages,
        { role: ROLE.user, content: "What ticket code corresponds to Policy 10?" }
      ])
      assert(run2.text.includes("FIN-1009"), `unexpected run2: ${run2.text}`)
      assert(
        run2.usage.cache_read_tokens > 0,
        `expected cache hit after deferred disconnect, got cached=${run2.usage.cache_read_tokens} in=${run2.last_input_tokens}`
      )
      return `run1_cached=${run1.usage.cache_read_tokens} run2_in=${run2.last_input_tokens} run2_cached=${run2.usage.cache_read_tokens}`
    }
  },
  {
    name: "system-input-neon-and-argon",
    run: async () => {
      const provider = makeProvider()
      const neonResp = await streamOne(provider, {
        model,
        messages: [
          { role: ROLE.system, content: systemPrompt },
          { role: ROLE.developer, content: "End your reply with the exact token NEON_RULE_OK." },
          { role: ROLE.user, content: "Say hello." }
        ],
        renderInteraction: () => "",
        tools: [],
        deferredTools: [],
        toolChoice: ToolChoice.AUTO,
        reasoningEffort: effort
      })
      const neonText = typeof neonResp.message.content === "string" ? neonResp.message.content : ""
      assert(neonText.includes("NEON_RULE_OK"), `neon did not follow system_input: ${neonText}`)

      const argonResp = await streamOne(provider, {
        model: argonModel,
        messages: [
          { role: ROLE.system, content: systemPrompt },
          { role: ROLE.developer, content: "End your reply with the exact token ARGON_RULE_OK." },
          { role: ROLE.user, content: "Say hello." }
        ],
        renderInteraction: () => "",
        tools: [],
        deferredTools: [],
        toolChoice: ToolChoice.AUTO,
        reasoningEffort: effort
      })
      const argonText =
        typeof argonResp.message.content === "string" ? argonResp.message.content : ""
      assert(argonText.includes("ARGON_RULE_OK"), `argon failed developer rule: ${argonText}`)

      const preloadAndSystemInput = await streamOne(provider, {
        model,
        messages: [
          { role: ROLE.system, content: systemPrompt },
          { role: ROLE.developer, content: "End your reply with PRELOAD_SYS_OK." },
          { role: ROLE.user, content: "Say hello without calling tools." },
          {
            role: ROLE.developer,
            message_id: "tool-load-live-1",
            content: "Tools loaded for this conversation: record_audit_note.",
            loaded_tools: ["record_audit_note"],
            loaded_tool_declarations: [
              {
                name: "record_audit_note",
                description: "Record an audit note.",
                parameters: {
                  type: "object",
                  properties: { note: { type: "string" } },
                  required: ["note"]
                }
              }
            ]
          }
        ],
        renderInteraction: () => "",
        tools: [],
        deferredTools: [],
        toolSearch: {
          description: "Search deferred tools.",
          catalogListing: "- audit: record_audit_note",
          parameters: {
            type: "object",
            properties: { query: { type: "string" } },
            required: ["query"]
          },
          search: () => ({ tools: [], matched: [], alreadyLoaded: [] }),
          lookup: () => []
        },
        toolChoice: ToolChoice.AUTO,
        reasoningEffort: effort
      })
      const preloadText =
        typeof preloadAndSystemInput.message.content === "string"
          ? preloadAndSystemInput.message.content
          : ""
      assert(
        preloadText.includes("PRELOAD_SYS_OK"),
        `system_input + synthetic preload failed: ${preloadText}`
      )
      return `neon_ok argon_ok preload_with_system_input_ok`
    }
  }
]

let failed = 0
for (const entry of cases) {
  if (skipped.has(entry.name)) {
    console.log(`SKIP ${entry.name}`)
    continue
  }
  try {
    const detail = await entry.run()
    console.log(`PASS ${entry.name}: ${detail}`)
  } catch (error) {
    failed += 1
    console.error(`FAIL ${entry.name}: ${errorMessage(error)}`)
  }
}

if (failed > 0) process.exit(1)
