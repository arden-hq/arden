import {
  PAUSE_REASON,
  PauseRequested,
  renderToolSignature,
  searchToolCatalog,
  type ToolCallRequest,
  type ToolEntry,
  type ToolResult,
  type Toolset
} from "@arden-hq/loop"
import { Option, Schema } from "effect"
import { SPAWN_AGENT_TOOL } from "../persistence/tools/tool-roles.js"

import {
  managedOutputHandle,
  readManagedOutputDescriptor
} from "../artifacts/managed-output/managed-output.js"
import {
  BrowserObservationCheckpointSchema,
  type BrowserObservationCheckpoint
} from "../browser/observation.js"
import type { ServerToolRun } from "../chat/runner-contract.js"
import {
  APPROVAL_CONTINUATION,
  type CodeModeCallRequest,
  type CodeModeHost,
  type NestedCallFacts,
  type ScriptFields
} from "../workflows/runtime/contract.js"
import {
  SCRIPT_RETURNS,
  outputShapeOf,
  type ScriptToolDescription,
  type ScriptToolGroupSummary,
  type ScriptToolListEntry,
  type ScriptToolSearchEntry
} from "./code-mode-result.js"
import { summaryOf, type ServerTool } from "./define.js"
import type { BrowserObservationRegistry } from "./run-context.js"
import { runNestedCall } from "./nested-call.js"
import { inToolCatalog, type AgentToolCatalog } from "./tool-catalog.js"
import {
  codeModeRefusal,
  makeCodeModeSdk,
  sdkCall,
  sdkNamespace,
  type CodeModeRefusal,
  type CodeModeSdk,
  type SdkIndex
} from "./code-mode-sdk.js"
import { toolOutcomeError, toolRefusal } from "./tool-failure.js"
import { toolParametersJsonSchema } from "./tool-json-schema.js"
import { TOOL_SOURCE } from "./tool-scopes.js"

const refusalMessage = (tool: ServerTool, refusal: CodeModeRefusal): string => {
  const { name } = tool.definition
  switch (refusal) {
    case "scope":
      return `${name} is not available in this chat`
    case "direct_only":
      return tool.meta.source === TOOL_SOURCE.agents
        ? `${name} cannot be called from a script. Use agent() inside the script to start a child agent.`
        : `${name} cannot be called from a script. Call it outside code_mode, with run_action when it is not in your tool list.`
    case "hosted":
      return `${name} cannot be called from a script. It is a hosted tool; call it directly, outside code_mode.`
    case "ends_turn":
      return `${name} ends the turn, so a script cannot call it. Call it directly, by itself.`
  }
}

const unknownToolMessage = (requested: string, callable: ReadonlyArray<string>): string =>
  callable.length > 0 && callable.length <= 20
    ? `Unknown tool ${requested}. Available: ${callable.join(", ")}.`
    : `Unknown tool ${requested}.`

const DIRECT_NAMESPACE = "direct"
const CODE_MODE_INLINE_MAX_BYTES = 512 * 1024

interface PendingCall {
  result: ToolResult | undefined
  offered: (() => ScriptFields) | undefined
  fields: ScriptFields | undefined
}

export const makeCodeModeHost = (options: {
  readonly run: ServerToolRun
  readonly tools: ReadonlyArray<ServerTool>
  readonly scope: ReadonlySet<string>
  readonly readOnly?: boolean
  readonly agentModes?: AgentToolCatalog["agentModes"]
  readonly toolset: () => Toolset | undefined
  readonly hydrateResult?: (result: ToolResult) => Promise<ToolResult>
  readonly deniedTools?: () => Promise<ReadonlySet<string>>
  readonly validateCall?: (request: CodeModeCallRequest) => Promise<void>
  readonly browserObservations?: BrowserObservationRegistry
  readonly sdk?: CodeModeSdk
  readonly projectEntry?: (entry: ToolEntry) => Promise<ToolEntry> | ToolEntry
}): CodeModeHost & {
  readonly describe: (name: string) => Promise<ScriptToolDescription | undefined>
  readonly search: (query: string, limit?: number) => Promise<ReadonlyArray<ScriptToolSearchEntry>>
  readonly list: (
    namespace?: string
  ) => Promise<ReadonlyArray<ScriptToolGroupSummary | ScriptToolListEntry>>
  readonly sdk: () => Promise<SdkIndex>
  readonly captureResult: (request: ToolCallRequest, result: ToolResult) => void
} => {
  const { run, tools } = options
  const pending = new Map<string, PendingCall>()
  const entries = new Map<string, ToolEntry>()
  const byName = new Map(tools.map((tool) => [tool.definition.name, tool] as const))
  const sdk = options.sdk ?? makeCodeModeSdk(tools)
  const refusalFor = (tool: ServerTool): string | undefined => {
    const refusal = codeModeRefusal(tool, {
      inScope: options.scope.has(tool.definition.name),
      readOnly: options.readOnly === true
    })
    return refusal === undefined ? undefined : refusalMessage(tool, refusal)
  }
  const callOf = (name: string): string => {
    const path = sdk.pathOf(name)
    return path === undefined ? `tools.${name}` : sdkCall(path)
  }
  const namespaceOf = (name: string): string => {
    const path = sdk.pathOf(name)
    return path === undefined ? DIRECT_NAMESPACE : sdkNamespace(path)
  }
  const isDiscoverable = (tool: ServerTool): boolean =>
    inToolCatalog(tool) && refusalFor(tool) === undefined
  const discoverable = tools.filter(isDiscoverable)
  const availableDiscoverable = async (): Promise<ReadonlyArray<ServerTool>> => {
    const denied = await options.deniedTools?.()
    return denied === undefined
      ? discoverable
      : discoverable.filter((candidate) => !denied.has(candidate.definition.name))
  }
  const entryFor = async (tool: ServerTool): Promise<ToolEntry> => {
    let base = entries.get(tool.definition.name)
    if (base === undefined) {
      base = tool.entry(toolParametersJsonSchema)
      entries.set(tool.definition.name, base)
    }
    return options.projectEntry === undefined ? base : await options.projectEntry(base)
  }
  const find = (requested: string): ServerTool | undefined => byName.get(requested.trim())
  return {
    readOnly: options.readOnly === true,
    captureResult: (request, result) => {
      const call = pending.get(request.toolCallId)
      if (call !== undefined) call.result = result
    },
    scriptFields: (toolCallId, fields) => {
      const call = pending.get(toolCallId)
      if (call !== undefined) call.offered = fields
    },
    changesState: (name) => {
      const tool = find(name)
      return tool !== undefined && refusalFor(tool) === undefined && tool.meta.changes_state
    },
    describe: async (name): Promise<ScriptToolDescription | undefined> => {
      const tool = find(name)
      if (tool === undefined || !isDiscoverable(tool)) return undefined
      const denied = await options.deniedTools?.()
      if (denied?.has(tool.definition.name)) return undefined
      const entry = await entryFor(tool)
      const outputSchema = outputSchemaOf(tool)
      const outputShape = outputShapeOf(tool.definition.name, outputSchema)
      const agentModes =
        options.scope.has(SPAWN_AGENT_TOOL) && !denied?.has(SPAWN_AGENT_TOOL)
          ? (options.agentModes?.(tool) ?? [])
          : []
      return {
        name: tool.definition.name,
        call: callOf(tool.definition.name),
        agent_modes: agentModes,
        signature: scriptSignature(tool.definition.name, entry.parameters, outputSchema),
        description: entry.description,
        input_schema: entry.parameters as Schema.Json,
        ...(outputShape === undefined ? {} : { output_shape: outputShape }),
        returns: SCRIPT_RETURNS,
        changes_state: tool.meta.changes_state
      }
    },
    search: async (query, limit): Promise<ReadonlyArray<ScriptToolSearchEntry>> => {
      const available = await availableDiscoverable()
      if (available.length === 0) return []
      const records = new Map(
        await Promise.all(
          available.map(async (tool) => {
            const entry = await entryFor(tool)
            const name = tool.definition.name
            return [
              name,
              {
                tool,
                entry,
                catalog: {
                  name,
                  description: entry.description,
                  parameters: entry.parameters,
                  group: namespaceOf(name)
                }
              }
            ] as const
          })
        )
      )
      const matched = searchToolCatalog(
        [...records.values()].map((record) => record.catalog),
        query,
        limit
      )
      return matched.flatMap((name) => {
        const record = records.get(name)
        if (record === undefined) return []
        const outputSchema = outputSchemaOf(record.tool)
        const outputShape = outputShapeOf(name, outputSchema)
        return [
          {
            name,
            call: callOf(name),
            signature: scriptSignature(name, record.entry.parameters, outputSchema),
            summary: toolSummary(record.tool, record.entry.description),
            changes_state: record.tool.meta.changes_state,
            ...(outputShape === undefined ? {} : { output_shape: outputShape })
          }
        ]
      })
    },
    list: async (
      namespace
    ): Promise<ReadonlyArray<ScriptToolGroupSummary | ScriptToolListEntry>> => {
      const available = await availableDiscoverable()
      const requested = namespace
        ?.trim()
        .toLowerCase()
        .replace(/^arden\./u, "")
      if (requested === undefined || requested === "") {
        const grouped = new Map<string, string[]>()
        for (const tool of available) {
          const label = namespaceOf(tool.definition.name)
          grouped.set(label, [...(grouped.get(label) ?? []), tool.definition.name])
        }
        return [...grouped.entries()]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([label, names]) => ({
            namespace: label,
            count: names.length,
            tools: [...names].sort((a, b) => a.localeCompare(b))
          }))
      }
      return Promise.all(
        available
          .filter((tool) => {
            const label = namespaceOf(tool.definition.name).toLowerCase()
            return label === requested || label.startsWith(`${requested}.`)
          })
          .sort((a, b) => a.definition.name.localeCompare(b.definition.name))
          .map(async (tool) => {
            const entry = await entryFor(tool)
            const outputSchema = outputSchemaOf(tool)
            return {
              name: tool.definition.name,
              call: callOf(tool.definition.name),
              signature: scriptSignature(tool.definition.name, entry.parameters, outputSchema),
              summary: toolSummary(tool, entry.description),
              changes_state: tool.meta.changes_state
            }
          })
      )
    },
    sdk: async (): Promise<SdkIndex> =>
      sdk.index((await availableDiscoverable()).map((tool) => tool.definition.name)),
    concurrencyGroup: (name) => {
      const tool = find(name)
      return tool !== undefined && refusalFor(tool) === undefined
        ? (tool.meta.concurrency_group ?? null)
        : null
    },
    call: async (request: CodeModeCallRequest): Promise<Schema.Json> => {
      options.browserObservations?.nest(request.toolCallId, request.parent.toolCallId)
      const tool = find(request.name)
      if (tool === undefined) {
        const available = await availableDiscoverable()
        throw toolRefusal(
          unknownToolMessage(
            request.name,
            available.map((candidate) => candidate.definition.name)
          ),
          "Unknown tool"
        )
      }
      const refusal = refusalFor(tool)
      if (refusal !== undefined) throw toolRefusal(refusal, "Tool unavailable")
      const toolset = options.toolset()
      if (toolset === undefined)
        throw toolRefusal("Code Mode toolset is unavailable", "Code Mode unavailable")
      const metadata = tool.meta
      const toolName = tool.definition.name
      const toolCallId = request.toolCallId
      const captured: PendingCall = { result: undefined, offered: undefined, fields: undefined }
      const browserObservations =
        metadata.source === TOOL_SOURCE.browser ? options.browserObservations : undefined
      const previousRef = (args: Readonly<Record<string, unknown>>) =>
        typeof args["tab_ref"] === "string"
          ? browserObservations?.latest(args["tab_ref"])?.ref
          : undefined
      pending.set(toolCallId, captured)
      let settled:
        | { readonly args: Readonly<Record<string, unknown>>; readonly result: ToolResult }
        | undefined
      try {
        settled = await runNestedCall({
          run,
          tool: { name: toolName, changesState: metadata.changes_state, source: metadata.source },
          toolCallId,
          parent: request.parent,
          args: request.args,
          detached: request.detached,
          signal: request.signal,
          messages: request.messages,
          beforeExecute: request.beforeExecute,
          validate: async (args) => {
            await options.validateCall?.({ ...request, name: toolName, args })
          },
          send: (call) => {
            const before = previousRef(call.args)
            return Promise.resolve(toolset.execute(call))
              .then((done) => {
                if (done.is_error === true) return done
                const doneDescriptor = readManagedOutputDescriptor(done.host?.["managed_output"])
                const doneOversized =
                  doneDescriptor !== null && doneDescriptor.bytes > CODE_MODE_INLINE_MAX_BYTES
                if (!doneOversized) {
                  const candidate = captured.offered?.()
                  if (
                    candidate !== undefined &&
                    Buffer.byteLength(JSON.stringify(candidate), "utf8") <=
                      CODE_MODE_INLINE_MAX_BYTES
                  ) {
                    captured.fields = candidate
                  }
                }
                const checkpoint =
                  browserObservations === undefined
                    ? undefined
                    : checkpointBrowserObservation({
                        observations: browserObservations,
                        args: call.args,
                        result: doneOversized ? done : (captured.result ?? done),
                        fields: captured.fields,
                        previousRef: before
                      })
                const scriptFieldKeys =
                  captured.fields === undefined ? [] : Object.keys(captured.fields)
                return {
                  ...done,
                  ...(captured.fields === undefined
                    ? {}
                    : { data: { ...done.data, ...captured.fields } }),
                  ...(checkpoint === undefined && scriptFieldKeys.length === 0
                    ? {}
                    : {
                        host: {
                          ...done.host,
                          ...(checkpoint === undefined ? {} : { browser_observation: checkpoint }),
                          ...(scriptFieldKeys.length === 0
                            ? {}
                            : { script_field_keys: scriptFieldKeys })
                        }
                      })
                }
              })
              .catch((cause: unknown) => {
                if (
                  request.approvalContinuation === APPROVAL_CONTINUATION.caller &&
                  cause instanceof PauseRequested &&
                  cause.reason === PAUSE_REASON.approval
                ) {
                  throw toolRefusal(
                    `${toolName} requires approval. Make this call directly with the same arguments; the browser worker cannot safely replay its earlier actions.`,
                    "Approval required"
                  )
                }
                throw cause
              })
          }
        })
      } finally {
        pending.delete(toolCallId)
        if (settled !== undefined) {
          const sources = settled.result.data?.["source_refs"]
          const facts: NestedCallFacts = {
            ...(Array.isArray(sources) ? { source_refs: sources.slice(0, 50) } : {}),
            ...(settled.result.data?.["change_evidence"] === undefined
              ? {}
              : { change_evidence: settled.result.data["change_evidence"] })
          }
          request.onSettled?.(facts)
        }
      }
      const { args, result } = settled
      if (result.is_error === true) {
        if (typeof args["tab_ref"] === "string")
          browserObservations?.forget(args["tab_ref"], toolCallId)
        throw toolOutcomeError(result.content, result.preview, result.retryable === true)
      }
      if (captured.result === undefined && browserObservations !== undefined)
        restoreBrowserObservation(browserObservations, result)
      const descriptor = readManagedOutputDescriptor(result.host?.["managed_output"])
      const outputRef = descriptor === null ? undefined : managedOutputHandle(descriptor)
      const oversized = descriptor !== null && descriptor.bytes > CODE_MODE_INLINE_MAX_BYTES
      const hydrated =
        !oversized && captured.result === undefined && options.hydrateResult !== undefined
          ? await options.hydrateResult(result)
          : result
      let fields: ScriptFields | undefined
      if (!oversized) {
        fields = captured.result === undefined ? extractScriptFields(result) : captured.fields
      }
      const structured = oversized ? result : (captured.result ?? hydrated)
      request.onResult?.(structured)
      return {
        content: structured.content,
        preview: result.preview,
        data:
          structured.data == null && fields === undefined
            ? null
            : { ...structured.data, ...fields },
        ...(outputRef === undefined ? {} : { output_ref: outputRef })
      }
    }
  }
}

const declaredOutput = (tool: ServerTool): unknown => {
  if ("outputSchema" in tool.definition && tool.definition.outputSchema !== undefined) {
    return tool.definition.outputSchema
  }
  if ("outputSchema" in tool.meta && tool.meta.outputSchema !== undefined) {
    return tool.meta.outputSchema
  }
  return undefined
}

const outputSchemaOf = (tool: ServerTool): unknown => {
  const declared = declaredOutput(tool)
  if (tool.meta.kind !== "mcp") return declared
  return {
    type: "object",
    properties: {
      text: { type: "string" },
      json: {},
      structured_content: declared ?? { type: "object" }
    },
    required: ["text"]
  }
}

const scriptSignature = (
  name: string,
  parameters: Readonly<Record<string, unknown>>,
  data: unknown
): string =>
  renderToolSignature({
    name,
    parameters,
    outputSchema: {
      type: "object",
      properties: { content: { type: "string" }, preview: { type: "string" }, data: data ?? {} },
      required: ["content", "preview", "data"]
    }
  })

const toolSummary = (tool: ServerTool, description: string): string => {
  const defined = summaryOf(tool.definition)?.trim()
  if (defined !== undefined && defined.length > 0) return defined
  const firstLine = description.split(/\r?\n/u).find((line) => line.trim().length > 0)
  return (firstLine ?? description).trim()
}

const decodeTab = Schema.decodeUnknownOption(
  Schema.Struct({ tab: Schema.Struct({ tab_ref: Schema.String }) })
)
const decodeSnapshot = Schema.decodeUnknownOption(Schema.Struct({ snapshot_ref: Schema.String }))
const decodeCheckpoint = Schema.decodeUnknownOption(BrowserObservationCheckpointSchema)
const decodeScriptFieldKeys = Schema.decodeUnknownOption(Schema.Array(Schema.String))

const extractScriptFields = (result: ToolResult): ScriptFields | undefined => {
  const keys = Option.getOrUndefined(decodeScriptFieldKeys(result.host?.["script_field_keys"]))
  if (keys === undefined || keys.length === 0 || result.data == null) return undefined
  const fields: Record<string, Schema.Json> = {}
  let count = 0
  for (const key of keys) {
    if (Object.hasOwn(result.data, key)) {
      const value = result.data[key]
      if (value !== undefined) {
        fields[key] = value
        count += 1
      }
    }
  }
  return count === 0 ? undefined : fields
}

const checkpointBrowserObservation = (input: {
  readonly observations: BrowserObservationRegistry
  readonly args: Readonly<Record<string, unknown>>
  readonly result: ToolResult
  readonly fields: ScriptFields | undefined
  readonly previousRef: string | undefined
}): BrowserObservationCheckpoint | undefined => {
  const tabRef =
    typeof input.args["tab_ref"] === "string"
      ? input.args["tab_ref"]
      : Option.getOrUndefined(decodeTab(input.result.data))?.tab.tab_ref
  if (tabRef === undefined) return undefined
  const ref =
    Option.getOrUndefined(decodeSnapshot(input.result.data))?.snapshot_ref ??
    Option.getOrUndefined(decodeSnapshot(input.fields?.["page"]))?.snapshot_ref ??
    input.previousRef
  const checkpoint = input.observations.checkpoint(tabRef)
  return checkpoint.snapshot !== null && checkpoint.snapshot.ref !== ref
    ? { ...checkpoint, snapshot: null }
    : checkpoint
}

const restoreBrowserObservation = (
  observations: BrowserObservationRegistry,
  result: ToolResult
): void => {
  const saved = Option.getOrUndefined(decodeCheckpoint(result.host?.["browser_observation"]))
  if (saved !== undefined) observations.restore(saved)
}
