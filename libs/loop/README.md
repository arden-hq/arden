# `@arden-hq/loop`

A runtime for tool-calling agents. It works with any model provider.

The loop takes a model provider, a toolset and a message history. It runs model turns and tool calls until the model ends its turn or a budget stops the run. It gives every event to the host as a typed stream.

The package is plain TypeScript. It has no Effect and no schema library. Its one runtime dependency is `openai`. It is ESM only and needs Node.js 20.19 or later.

## Exports

| Import | What it gives you |
| --- | --- |
| `@arden-hq/loop` | `makeAgent`, `createTool`, `createToolset`, `renderJsonSchemaToTs`, `renderToolSignature`, the error classes and all contract types |
| `@arden-hq/loop/providers/openai-responses` | `makeOpenAiResponsesProvider`, the OpenAI Responses provider |
| `@arden-hq/loop/providers/chat-completions` | `makeChatCompletionsProvider`, the OpenAI-compatible Chat Completions provider (llama.cpp, OpenRouter, any compatible server) |
| `@arden-hq/loop/provider-kit` | The streamed-request loop, retry, SSE, rejection classification, tool-history ordering and abort helpers for writing another provider |

The server (`@arden-hq/server`) and the CLI use it. Desktop and iOS do not import it.

## Quick start

```ts
import { createTool, createToolset, makeAgent } from "@arden-hq/loop"
import { makeOpenAiResponsesProvider } from "@arden-hq/loop/providers/openai-responses"
import { z } from "zod"

const roll = createTool({
  name: "roll_die",
  description: "Roll a die with the given number of sides.",
  parameters: z.object({ sides: z.number().int().min(2) }),
  metadata: {},
  execute: async ({ sides }) => `You rolled a ${1 + Math.floor(Math.random() * sides)}`
})

const toolset = createToolset([roll], { toJsonSchema: z.toJSONSchema })
const provider = makeOpenAiResponsesProvider({
  auth: { headers: async () => ({ authorization: `Bearer ${process.env.OPENAI_API_KEY}` }) }
})

const agent = makeAgent({ model: "gpt-5.2" }, { provider, toolset: toolset() })
const result = await agent.run([{ role: "user", content: "Roll a d20." }])
console.log(result.text, result.stop_reason)
```

## Main ideas

- **Tools.** `createTool` takes a name, a description, a Standard Schema for the parameters, a `metadata` bag and `execute`. Bad model arguments never throw. The model gets a message that tells it how to fix the call. `createToolset` binds a tool list to one run. The host gives it the schema-to-JSON-Schema function once.
- **Metadata keys the loop reads.** `approval`, `background`, `detached`, `changes_state`, `concurrency_group`, `deferred`, `ends_turn`, `ends_turn_text`, `hosted`. A state-changing tool takes the write side of a fair read/write lock. Calls in one `concurrency_group` run one at a time. A tool with `ends_turn_text: "none"` ends the turn with no text. The loop refuses it when the run needs structured output or when the same reply has visible text.
- **Streaming.** `agent.stream()` yields `AgentEvent` values with a `_tag`, then one `Result` without a `_tag`. Closing the iterator cancels the run, the model request and all running tools.
- **Structured output.** Pass `output: { schema, toJsonSchema }` to `run` or `stream`. The loop validates the last text and fails with `StructuredOutputError` if it does not match.
- **Limits.** `makeAgent` config accepts `maxIterations`, `maxToolCalls`, `maxNoProgressSteps` and `maxToolConcurrency` (default 6). Each limit sets a `Result.stop_reason`.
- **Errors.** All errors extend `LoopError` and carry a `_tag`. An abort is a plain `AbortError`, never a `LoopError`.

## Durability

The loop keeps no state between calls. The host saves state through `AgentHooks`:

- `onStepFinish` runs after each model turn. Save the history here.
- `onCheckpoint` runs when launch and delivery records change.
- `getPendingMessages` runs before each model turn. It adds messages that arrived during the run.
- `recoverToolCalls` runs at start when the history ends with unresolved tool calls. Return the stored results for calls that already finished.

A pause is a stop. When a tool throws `PauseRequested`, the run ends with `stop_reason: "paused"` and a `paused_tools` list. To resume, run a new agent over the saved history. The host replays the recorded approval as `request.approval`.

## Streaming tool dispatch

A provider can emit `OutputItemReady` for each complete part of the answer. The loop saves each part as its own assistant record. It then starts ordinary tools at once, through the same approval, budget and cancellation path. Turn-ending tools wait for the full batch. A provider that emits only `Completed` gets batch execution.

If a transport retry happens after saved output, the loop does not replay it. The turn ends at the saved parts. The loop emits `ModelResponseReset`. The next step continues from their tool results.

A call announced while streaming that the final answer does not contain (the output limit cut it off) is retracted with a `ModelResponseReset` that names only that call, on every wire.

## Background tools and steering

Every tool call has a foreground budget. It is `foregroundBudgetMs` of execution time. The default is 10000. `Infinity` turns it off. The time counts from when the effect starts. Waiting for a permit, a lock or an approval does not count.

A call that is still running after its budget moves to the background:

1. The batch settles the call with a launch receipt.
2. The same promise keeps running.
3. The result arrives later as a completion message.

Rules:

- `metadata.background: true` schedules a tool in the background. Use it for lookups the model can continue without. Do not add a per-tool flag for slow tools.
- When slow calls can move to the background, the system notice stays fixed as tools change. The loop names the tools that start in the background in a `developer` record with `background_tools`, and appends a new record only when that list changes.
- Three kinds of tool never move. Hosted tools run at the provider. Turn-ending tools must stand alone. Tools that already return a job handle (a child agent, a workflow, a detached process) declare `metadata.detached: true`. `createTool` refuses `background` on all three.
- State-changing calls (`changes_state`) share one run-wide queue. They start one at a time, in the order the model asked for them. A call holds the queue until it settles or moves to the background. A moved call keeps its concurrency-group lock until it really settles.
- Background and foreground tools share `maxToolConcurrency` execution permits. Accepted calls wait for a permit and recheck pending input before execution. Finished calls release their permits immediately, even while their results await delivery.
- Before each model request, the loop waits up to `backgroundGraceMs` (default 1000) for calls it just launched. A quick call then delivers its result in that request.
- A pause does not cancel background calls. The loop hands them to `hooks.holdBackgroundCalls`. A resumed run asks `hooks.claimBackgroundCalls` for the calls still alive in the process. Calls lost to a restart go to `recoverToolCalls`.
- Cancel or stop aborts all background calls. A new message never cancels one.
- `pendingBackgroundCalls(messages)` lists unresolved calls, for compaction guards.

Hosts with queued input expose `hooks.hasPendingInput`. The loop checks it just before dispatch. When input waits, unstarted calls get a retryable refusal. Started calls keep running. The next model boundary adds the input to the same run. `ToolCallRequest.beforeExecute` and `ToolContext.beforeExecute` carry this check through locks, approval gates and nested tools. A custom toolset must call it after its own waits.

Provider capabilities choose `asyncTools: "native" | "message"`. The message strategy returns a launch receipt, then the late result arrives as a second tool message for the same call. The host turns on native async and WebSocket steering for routes it has verified. Every other route uses message delivery and steering at step boundaries. Resolve capabilities for the actual route with `resolveModelCapabilities`. Do not assume that a private endpoint supports all native features.

A provider may implement `openSession()` for invocation-local transport state. The Responses provider takes a host `connectWebSocket` function. It then owns steering, successors and continuations. Without it, input enters at step boundaries.

## Writing a provider

A `ModelProvider` has a `stream(request)` function. It returns tagged items: `TextDelta`, `ReasoningDelta`, `ToolCallDelta`, `ProviderToolCall`, `ProviderStreamRetry` and one final `Completed`. Providers import only the kit and the root contracts. They never import `agent/`, `tools/` or `internal/`. A dependency-cruiser rule holds this.

`protocolVersion` is `MODEL_PROVIDER_PROTOCOL`, now 2. In version 2 the request carries history as stored: interactions keep their own role, and a background call has a receipt and a later result under one call id. The adapter converts them for its wire.

The provider owns prompt caching, replay state and transport retry. The host owns credentials. A factory only calls `auth.headers()` for each connection attempt.

One implementation per concern, in the kit, so every adapter behaves the same:

- `streamSse` is the connection loop: auth headers per attempt, one forced refresh on a 401 before anything was emitted, the error body read into the failure, the idle timeout, and the bounded retry announced by `ProviderStreamRetry`. An adapter supplies the URL, the body and an event mapper.
- `classifyRejection` maps a refusal to a `ProviderErrorCode`. It holds the one table of context-overflow and model-unavailable wordings for every server we talk to. An overflow is decided by a structured class first, then HTTP 413, then the server's own message on a 400; a status that names its class (auth, throttle, unavailable) is never an overflow by prose. A router's relayed upstream error (OpenRouter's `metadata.raw`) is parsed as that upstream's own error body, and only its code and message field are read.
- `projectToolHistory` turns a late tool result into context and media into a message. Before a completion rendered as text, it adds a separate developer message naming only the source type. The result stays in the user channel. Native agent messages already carry their own origin. Run this projection before `orderToolHistory`.
- `orderToolHistory` puts each tool output right after its call, holds context back while calls are pending, and closes an interrupted call with a "not recorded" output.
- `contextBlockText` is how a `context` block reads to a model on any wire.
- `reportedCost` reads the spend a response's usage reports, in US dollars, in OpenRouter's shape (`cost`, plus the upstream bill for a key of the person's own). It goes on `Usage.cost`, never computed from a price table. A total is the sum of every response's cost, and undefined as soon as one response reported none (llama.cpp and Codex report none), so a reported total is the whole spend and a reported 0 stays apart from "not reported".
- `answerToolSearch` answers a client tool search: it reads the arguments (malformed ones get a correction the model can act on), runs `ToolSearch.search`, and writes the result text and `loaded_tool_names` the history keeps. It supports `format: "summary" | "typescript"` (rendering compact TypeScript signatures via `renderToolSignature`) and an optional `runner` label. `TOOL_SEARCH_TOOL_NAME` is the search's name on every wire.
- `ToolSearch.description` is static so `tools[]` stays prefix-cache-safe across mid-run catalog changes. The loop announces the deferred tool catalog once in a `role: "developer"` message marked `deferred_catalog: true` (and re-emits it after compaction alongside `loaded_tools`), while mid-run additions and removals append `toolsChangedRecord`.
- `loadedToolNames` (in the contracts, shared with the loop) is which deferred tools a history has loaded, read only from provider-neutral fields: `provider_tool_calls[].loaded_tool_names` and `developer` records' `loaded_tools` / `removed_tools`.

`test/provider-kit.test.ts` fails when an adapter grows its own copy of one of these.

### Origin and replay

Every assistant answer carries `origin: { provider, api, model, requested_model }`: who served it, which wire, the model that actually answered, and the model ID the request named. They differ on a router: `openrouter/auto` answers with a model of its choice, and OpenRouter names `anthropic/claude-haiku-5.5` in every chunk of an answer to `anthropic/claude-haiku-5.5:nitro`. The loop persists it untouched beside `provider_state`.

An adapter reads both to decide what it sends back on a later request:

- Chat Completions sends a stored `provider_state["chat-completions"].reasoning_details` back only on the route that wrote it: this provider id, this wire and the same requested model ID (`sameRoute`). OpenRouter's docs ask for the details back unmodified so a model keeps its reasoning across tool calls; signatures are bound to the model that wrote them, so a model switch drops them, as every reference agent does. Checked on OpenRouter on 2026-11-16 with Claude Haiku 5.5, Gemini 3.1 Flash Lite and GPT-6 Luna: a tool loop continued with the details and without them. Plain reasoning text is never sent back in `content`.
- Responses replays a stored `reasoning` item with non-empty `encrypted_content` only on the route that wrote it (`sameRoute`: this provider id, this wire, and the same requested model ID), stripping null, missing, or cross-route encrypted reasoning items. If OpenAI rejects an unverifiable encrypted reasoning item with an invalid-request error, the HTTP and WebSocket paths strip persisted encrypted reasoning and retry once.
- Anthropic Messages replays stored `thinking` and `redacted_thinking` blocks only on the route that wrote it (`sameRoute`). On Claude 4+ non-Haiku models, all non-preloaded deferred tools are declared statically at the end of `tools[]` with `defer_loading: true` after the `cache_control: ephemeral` breakpoint on the last non-deferred tool, and `tool_search` results return `tool_reference` blocks (`advanced-tool-use-2025-11-20`) so `tools[]` never mutates when tools are discovered; Haiku, Claude 3.x, and unknown model IDs report `toolSearch: "none"` so tools stay static from turn 1. On Claude 5.1+ adaptive thinking (including default adaptive when `reasoningEffort` is unset, excluding Mythos 5.1), requests send `thinking.block_binding.prefix_mismatch_behavior: "drop_block"` (`thinking-binding-controls-2026-08-01`) from turn 1 and report final `input_transformations` drops on stream completion. If an endpoint rejects either beta or rejects a thinking signature with an invalid-request error, the adapter degrades each unsupported capability, remembers the fallback per model or prefix scope on that provider instance, and retries before emitting output. Prompt caching uses at most four breakpoints (last non-deferred tool, system, the leading developer prefix ending at the last `cache_breakpoint: true` before any `cache_breakpoint: false`, and the last message), all at the requested `cacheTtl`, with any 1h breakpoint after a 5m one downgraded to 5m and a rejected 1h TTL on any of them falling back to 5m for that model.
- Google Interactions (`v1beta/interactions`, used for Gemini 3.5+ and Gemini 4+) sends stateless requests (`store: false`) and replays stored `provider_state["google-interactions"].steps` verbatim on `sameRoute`, prepending a `thought` step with `skip_thought_signature_validator` when replaying cross-route function calls. Models supporting Tool Retrieval (Gemini 3.6+ and Gemini 4+) declare `{ type: "tool_search", execution: "client" }` and return discovered function schemas inline in `function_result` so top-level `tools` stays static; Gemini 4+ coalesces and emits mid-conversation `developer` instructions as a single `system_input` step only directly before a `user_input` at a fresh turn boundary, falling back to `user_input` elsewhere. Legacy Google Gemini (`generateContent`, used for Gemini 2.5 / 3.0 / 3.1 and custom Gemini endpoints) reports `toolSearch: "none"` so `functionDeclarations` stay static from turn 1 and attaches `skip_thought_signature_validator` on cross-route function calls.
- A tool search crosses wires through its provider-neutral record. Chat Completions replays any search (its own or one Responses answered) as a call to `tool_search` plus a `tool` message with the stored `result`. Responses replays a search another wire answered as native `tool_search_call` / `tool_search_output` items, the tools looked up by `loaded_tool_names`; a turn Responses wrote itself without its stored items is still refused, since it cannot be rebuilt. Other provider calls (a hosted web search) have no form on the other wire; their results reached the model as the turn's text.

### Chat Completions

`makeChatCompletionsProvider({ providerId, baseUrl, auth?, compat? })` posts to `${baseUrl}/chat/completions`. Servers differ only through the `compat` flags (`ChatCompletionsCompat`; each flag's comment says what it changes and which server needs it), never through a branch on `providerId`. Typical settings:

- llama.cpp `llama-server`: `{ structuredOutput: "json_schema", parallelToolCalls: true, toolChoiceNone: "unenforced" }`, plus `imageInput: true` with a multimodal projector. No `auth`. `toolChoiceNone`: llama.cpp keeps rendering the tools under `tool_choice: "none"` and returns a call as raw template text, so the adapter asks with `auto` and refuses a call the request did not allow, on every server.
- OpenRouter: `{ reasoningEffort: "openrouter", structuredOutput: "json_schema" }`, plus `cacheControl: "anthropic"` for the models that need explicit cache breakpoints (Claude and Alibaba's Qwen models; the value names the syntax); routing preferences go in `extraBody: { provider: … }`.

The provider emits only `Completed`, so the loop runs a turn's tool calls as one batch. A system or developer message inside the conversation is sent in place, in the route's one instruction role.

Tool search runs on the client (`toolSearch: "client"`). `compat.toolDiscovery` chooses how discovered tools reach the model:

- `"mutate_tools"` (default): the adapter declares `tool_search` beside the core tools, plus every deferred tool the history has loaded (`loadedToolNames`), appended in load order.
- `"conversation"`: `tools[]` stays static (`[...request.tools, tool_search]`), never appending loaded tools, and `tool_search` answers with compact TypeScript signatures (`format: "typescript"`), citing `compat.toolDiscoveryRunner` (for example `"code_mode"`) when configured.

When the model calls `tool_search`, the adapter answers with `answerToolSearch`, streams the call as a `ProviderToolCall`, records it in `provider_tool_calls`, and marks the response `continuation` (the model waits for the result, as with Responses' `end_turn: false`). Ordinary calls in the same response stay runtime calls.

The cost on llama.cpp: the chat template renders tools before the conversation, and the server reuses its KV cache only up to the first differing token, so a load re-reads the conversation so far plus the new declaration; a step without a load reuses everything. Measured with gemma-4-E2B Q8_0 on b12359, 41 deferred tools: 3,143 prompt tokens with every tool declared, 525 with search; the step after loading one tool read 159 new tokens (669 cached), the next step 51 (825 cached). Arden's own tool set at 16k context: about 14,100 tokens with search (system and runtime messages 4,700, 22 core tools 8,350, the search tool 1,080 of which the catalog listing about 840) against about 56,000 without.

The live check drives the real loop against a server; it is not part of `bun run test`:

```bash
CHAT_COMPLETIONS_BASE_URL=http://127.0.0.1:9931/v1 \
CHAT_COMPLETIONS_MODEL=ggml-org/gemma-4-E2B-it-GGUF:Q8_0 \
CHAT_COMPLETIONS_COMPAT='{"structuredOutput":"json_schema","imageInput":true,"parallelToolCalls":true,"toolChoiceNone":"unenforced"}' \
bun --conditions=arden-source libs/loop/test/live/chat-completions.live.ts
```

Optional: `CHAT_COMPLETIONS_PROVIDER` (origin provider id, default `llama.cpp`), `CHAT_COMPLETIONS_API_KEY_ENV` (the name of the variable that holds the key, sent as a bearer token), `CHAT_COMPLETIONS_EFFORT` (a reasoning effort to request), `CHAT_COMPLETIONS_OVERFLOW_WORDS` (default 6000, sized for a 4096-token context; one word is about one token), `CHAT_COMPLETIONS_SKIP` (comma list of case names). It exits non-zero when a case fails.

## Layout

- `src/agent/` holds `makeAgent`, the run loop, budgets, recovery and background tools.
- `src/tools/` holds `createTool`, `createToolset` and dispatch.
- `src/contracts/` holds the message, tool, provider and event types.
- `src/providers/kit/` holds the provider kit; `src/providers/openai-responses/` and `src/providers/chat-completions/` hold the two bundled providers.
- `src/internal/` holds locks, the event queue and validation.

## Build

```bash
bun run build
bun run typecheck
bun run test
```

## License

Apache-2.0
