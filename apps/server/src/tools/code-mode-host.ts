import {
  PAUSE_REASON,
  PauseRequested,
  callEndsTurn,
  renderToolSignature,
  searchToolCatalog,
  splitToolArguments,
  type ToolCallRequest,
  type ToolEntry,
  type ToolResult,
  type Toolset
} from "@arden-hq/loop"
import { Option, Schema } from "effect"
import { SPAWN_AGENT_TOOL } from "../persistence/tools/tool-roles.js"

import {
  BrowserObservationCheckpointSchema,
  type BrowserObservationCheckpoint
} from "../browser/observation.js"
import type { ServerToolRun } from "../chat/runner-contract.js"
import { TOOL_DISPLAY_TITLE } from "../execution/tool-call-presentation.js"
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
import { groupOf, inputSourcesOf, inToolCatalog, type AgentToolCatalog } from "./tool-catalog.js"
import { toolOutcomeError, toolRefusal } from "./tool-failure.js"
import { toolParametersJsonSchema } from "./tool-json-schema.js"
import { TOOL_SOURCE } from "./tool-scopes.js"

const resolveToolName = (requested: string, known: ReadonlySet<string>): string | undefined => {
  const name = requested.trim()
  if (known.has(name)) return name
  if (name.startsWith("mcp__")) return undefined
  for (let index = 0; index < name.length; index += 1) {
    let separator = 0
    if (name.startsWith("__", index)) separator = 2
    else if (name[index] === ".") separator = 1
    if (separator === 0) continue
    const rest = name.slice(index + separator)
    if (known.has(rest)) return rest
    if (rest.startsWith("mcp__")) return undefined
  }
  return undefined
}

const refusalReason = (tool: ServerTool, inScope: boolean): string | undefined => {
  const { name } = tool.definition
  if (!inScope) return `${name} is not available in this chat`
  if (!tool.meta.code_mode) {
    return tool.meta.source === TOOL_SOURCE.agents
      ? `${name} cannot be called from a script. Use agent() inside the script to start a child agent.`
      : `${name} cannot be called from a script. Call it directly, outside code_mode.`
  }
  if (tool.meta.hosted === true) {
    return `${name} cannot be called from a script. It is a hosted tool; call it directly, outside code_mode.`
  }
  if (tool.meta.ends_turn !== undefined && tool.meta.ends_turn !== false) {
    return `${name} ends the turn, so a script cannot call it. Call it directly, by itself.`
  }
  return undefined
}

const comparable = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]/g, "")

const unknownToolMessage = (requested: string, callable: ReadonlyArray<string>): string => {
  const needle = comparable(requested.split(".").at(-1) ?? requested)
  const close =
    needle.length === 0
      ? []
      : callable
          .filter((name) => {
            const candidate = comparable(name)
            return (
              candidate.length > 0 && (candidate.includes(needle) || needle.includes(candidate))
            )
          })
          .slice(0, 5)
  if (close.length > 0) return `Unknown tool ${requested}. Did you mean ${close.join(", ")}?`
  if (callable.length > 0 && callable.length <= 20) {
    return `Unknown tool ${requested}. Available: ${callable.join(", ")}.`
  }
  return `Unknown tool ${requested}.`
}

interface PendingCall {
  result: ToolResult | undefined
  offered: (() => ScriptFields) | undefined
  fields: ScriptFields | undefined
}

export const makeCodeModeHost = (options: {
  readonly run: ServerToolRun
  readonly tools: ReadonlyArray<ServerTool>
  readonly scope: ReadonlySet<string>
  readonly agentModes?: AgentToolCatalog["agentModes"]
  readonly toolset: () => Toolset | undefined
  readonly hydrateResult?: (result: ToolResult) => Promise<ToolResult>
  readonly deniedTools?: () => Promise<ReadonlySet<string>>
  readonly validateCall?: (request: CodeModeCallRequest) => Promise<void>
  readonly browserObservations?: BrowserObservationRegistry
}): CodeModeHost & {
  readonly describe: (name: string) => Promise<ScriptToolDescription | undefined>
  readonly search: (query: string, limit?: number) => Promise<ReadonlyArray<ScriptToolSearchEntry>>
  readonly list: (
    group?: string
  ) => Promise<ReadonlyArray<ScriptToolGroupSummary | ScriptToolListEntry>>
  readonly captureResult: (request: ToolCallRequest, result: ToolResult) => void
} => {
  const { run, tools } = options
  const pending = new Map<string, PendingCall>()
  const entries = new Map<string, ToolEntry>()
  const knownNames = new Set(tools.map((tool) => tool.definition.name))
  const refusalFor = (tool: ServerTool) =>
    refusalReason(tool, options.scope.has(tool.definition.name))
  const isDiscoverable = (tool: ServerTool): boolean =>
    inToolCatalog(tool) && refusalFor(tool) === undefined
  const discoverable = tools.filter(isDiscoverable)
  const availableDiscoverable = async (): Promise<ReadonlyArray<ServerTool>> => {
    const denied = await options.deniedTools?.()
    return denied === undefined
      ? discoverable
      : discoverable.filter((candidate) => !denied.has(candidate.definition.name))
  }
  const entryFor = (tool: ServerTool): ToolEntry => {
    const cached = entries.get(tool.definition.name)
    if (cached !== undefined) return cached
    const created = tool.entry(toolParametersJsonSchema)
    entries.set(tool.definition.name, created)
    return created
  }
  const find = (requested: string): ServerTool | undefined => {
    const resolved = resolveToolName(requested, knownNames)
    return resolved === undefined
      ? undefined
      : tools.find((candidate) => candidate.definition.name === resolved)
  }
  return {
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
      const entry = entryFor(tool)
      const outputSchema = outputSchemaOf(tool)
      const outputShape = outputShapeOf(tool.definition.name, outputSchema)
      const sources = inputSourcesOf(tool.definition.name)
      const agentModes =
        options.scope.has(SPAWN_AGENT_TOOL) && !denied?.has(SPAWN_AGENT_TOOL)
          ? (options.agentModes?.(tool) ?? [])
          : []
      return {
        name: tool.definition.name,
        agent_modes: agentModes,
        signature: scriptSignature(tool.definition.name, entry.parameters, outputSchema),
        description: entry.description,
        input_schema: entry.parameters as Schema.Json,
        ...(sources !== undefined && sources.length > 0
          ? { input_sources: sources.map(({ input, tools: from }) => ({ input, tools: from })) }
          : {}),
        ...(outputShape === undefined ? {} : { output_shape: outputShape }),
        returns: SCRIPT_RETURNS,
        changes_state: tool.meta.changes_state
      }
    },
    search: async (query, limit): Promise<ReadonlyArray<ScriptToolSearchEntry>> => {
      const available = await availableDiscoverable()
      if (available.length === 0) return []
      const records = new Map(
        available.map((tool) => {
          const entry = entryFor(tool)
          const group = groupOf(tool)
          return [
            tool.definition.name,
            {
              tool,
              entry,
              group,
              catalog: {
                name: tool.definition.name,
                description: entry.description,
                parameters: entry.parameters,
                ...(group === undefined ? {} : { group })
              }
            }
          ] as const
        })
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
            ...(record.group === undefined ? {} : { group: record.group }),
            signature: scriptSignature(name, record.entry.parameters, outputSchema),
            summary: toolSummary(record.tool, record.entry.description),
            changes_state: record.tool.meta.changes_state,
            ...(outputShape === undefined ? {} : { output_shape: outputShape })
          }
        ]
      })
    },
    list: async (group): Promise<ReadonlyArray<ScriptToolGroupSummary | ScriptToolListEntry>> => {
      const available = await availableDiscoverable()
      const requested = group?.trim().toLowerCase()
      if (requested === undefined || requested === "") {
        const grouped = new Map<string, string[]>()
        for (const tool of available) {
          const label = groupOf(tool) ?? "other"
          const names = grouped.get(label) ?? []
          names.push(tool.definition.name)
          grouped.set(label, names)
        }
        return [...grouped.entries()]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([label, names]) => {
            const sorted = [...names].sort((a, b) => a.localeCompare(b))
            return { group: label, count: sorted.length, tools: sorted }
          })
      }
      return available
        .filter((tool) => (groupOf(tool) ?? "other").toLowerCase() === requested)
        .sort((a, b) => a.definition.name.localeCompare(b.definition.name))
        .map((tool) => {
          const entry = entryFor(tool)
          const outputSchema = outputSchemaOf(tool)
          return {
            name: tool.definition.name,
            group: groupOf(tool) ?? "other",
            signature: scriptSignature(tool.definition.name, entry.parameters, outputSchema),
            summary: toolSummary(tool, entry.description),
            changes_state: tool.meta.changes_state
          }
        })
    },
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
      await options.validateCall?.({ ...request, name: toolName })
      const { args } = splitToolArguments(request.args, undefined, TOOL_DISPLAY_TITLE)
      if (callEndsTurn(metadata, args)) {
        throw toolRefusal(
          `This ${toolName} call ends the run; call it directly, by itself`,
          "Call it directly"
        )
      }
      const execute = request.detached ? run.executeDetachedTool : run.executeTool
      const captured: PendingCall = { result: undefined, offered: undefined, fields: undefined }
      const browserObservations =
        metadata.source === TOOL_SOURCE.browser ? options.browserObservations : undefined
      const previousRef =
        typeof args["tab_ref"] === "string"
          ? browserObservations?.latest(args["tab_ref"])?.ref
          : undefined
      pending.set(toolCallId, captured)
      let result: ToolResult | undefined
      try {
        result = await execute(
          {
            toolCallId,
            name: toolName,
            args,
            changesState: metadata.changes_state,
            source: metadata.source,
            plan: { kind: "call", ...request.parent }
          },
          (context) =>
            Promise.resolve(
              toolset.execute({
                toolCallId,
                name: toolName,
                args,
                signal: request.signal,
                messages: request.messages,
                beforeExecute: async () =>
                  (await request.beforeExecute?.()) ?? (await context?.admit()),
                ...(context?.approval === undefined ? {} : { approval: { ...context.approval } })
              })
            )
              .then((settled) => {
                if (settled.is_error === true) return settled
                captured.fields = captured.offered?.()
                const checkpoint =
                  browserObservations === undefined
                    ? undefined
                    : checkpointBrowserObservation({
                        observations: browserObservations,
                        args,
                        result: captured.result ?? settled,
                        fields: captured.fields,
                        previousRef
                      })
                const scriptFieldKeys =
                  captured.fields === undefined ? [] : Object.keys(captured.fields)
                return {
                  ...settled,
                  ...(captured.fields === undefined
                    ? {}
                    : { data: { ...settled.data, ...captured.fields } }),
                  ...(checkpoint === undefined && scriptFieldKeys.length === 0
                    ? {}
                    : {
                        host: {
                          ...settled.host,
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
        )
      } finally {
        pending.delete(toolCallId)
        if (result !== undefined) {
          const sources = result.data?.["source_refs"]
          const facts: NestedCallFacts = {
            ...(Array.isArray(sources) ? { source_refs: sources.slice(0, 50) } : {}),
            ...(result.data?.["change_evidence"] === undefined
              ? {}
              : { change_evidence: result.data["change_evidence"] })
          }
          request.onSettled?.(facts)
        }
      }
      if (result.is_error === true) {
        if (typeof args["tab_ref"] === "string")
          browserObservations?.forget(args["tab_ref"], toolCallId)
        throw toolOutcomeError(result.content, result.preview, result.retryable === true)
      }
      if (captured.result === undefined && browserObservations !== undefined)
        restoreBrowserObservation(browserObservations, result)
      const hydrated =
        captured.result === undefined && options.hydrateResult !== undefined
          ? await options.hydrateResult(result)
          : result
      const fields = captured.result === undefined ? extractScriptFields(result) : captured.fields
      const structured = captured.result ?? hydrated
      request.onResult?.(structured)
      return {
        content: structured.content,
        preview: result.preview,
        data:
          structured.data == null && fields === undefined ? null : { ...structured.data, ...fields }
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
