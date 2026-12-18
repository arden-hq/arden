import {
  renderJsonSchemaToTs,
  type ChatMessage,
  type ToolCallRequest,
  type ToolLock,
  type ToolResult,
  type Toolset
} from "@arden-hq/loop"
import { actionToolCallId, type ActionCallView } from "@arden-hq/protocol/views"

import type { ServerToolRun } from "../chat/runner-contract.js"
import { NESTING, RUN_ACTION_TOOL } from "../persistence/tools/tool-roles.js"
import type { ServerTool } from "./define.js"
import { runNestedCall } from "./nested-call.js"
import type { BrowserObservationRegistry } from "./run-context.js"
import { toolRefusal } from "./tool-failure.js"
import { toolParametersJsonSchema } from "./tool-json-schema.js"

export const ACTION_MODE = { run: "run", describe: "describe" } as const

interface ActionCall {
  readonly parentToolCallId: string
  readonly action: string
  readonly input: Readonly<Record<string, unknown>>
  readonly signal: AbortSignal
  readonly messages: ReadonlyArray<ChatMessage>
  readonly beforeExecute: ToolCallRequest["beforeExecute"]
}

export interface ActionHost {
  readonly describe: (action: string) => Promise<string>
  readonly call: (
    request: ActionCall
  ) => Promise<{ readonly action: ActionCallView; readonly result: ToolResult }>
  readonly activityId: (toolCallId: string) => string
  readonly lockFor: (args: Readonly<Record<string, unknown>>) => ToolLock | undefined
}

export const makeActionHost = (options: {
  readonly run: ServerToolRun
  readonly actions: ReadonlyArray<ServerTool>
  readonly deniedTools: () => Promise<ReadonlySet<string>>
  readonly toolset: () => Toolset | undefined
  readonly browserObservations: BrowserObservationRegistry
}): ActionHost => {
  const byName = new Map(options.actions.map((tool) => [tool.definition.name, tool] as const))
  const parentIds = new Map<string, string>()
  const resolve = async (action: string): Promise<ServerTool> => {
    const denied = await options.deniedTools()
    const available = [...byName.keys()].filter((name) => !denied.has(name)).sort()
    const wanted = action.trim()
    const tool = available.includes(wanted) ? byName.get(wanted) : undefined
    if (tool !== undefined) return tool
    throw toolRefusal(
      available.length === 0
        ? `${action} is not an action in this run, and this run has none.`
        : `${action} is not an action in this run. Actions: ${available.join(", ")}.`,
      "Unknown action"
    )
  }
  return {
    activityId: (toolCallId) => parentIds.get(toolCallId) ?? toolCallId,
    lockFor: (args) => {
      const action = args["action"]
      const tool =
        args["mode"] === ACTION_MODE.describe || typeof action !== "string"
          ? undefined
          : byName.get(action.trim())
      return tool === undefined
        ? undefined
        : {
            group: tool.meta.concurrency_group ?? tool.definition.name,
            changes_state: tool.meta.changes_state
          }
    },
    describe: async (action) => describeAction(await resolve(action)),
    call: async (request) => {
      const tool = await resolve(request.action)
      const name = tool.definition.name
      const toolset = options.toolset()
      if (toolset === undefined) throw toolRefusal("Actions are unavailable", "Action unavailable")
      const toolCallId = actionToolCallId(request.parentToolCallId, name)
      options.browserObservations.nest(toolCallId, request.parentToolCallId)
      parentIds.set(toolCallId, request.parentToolCallId)
      try {
        const { result } = await runNestedCall({
          run: options.run,
          tool: {
            name,
            changesState: tool.meta.changes_state,
            effect: tool.meta.effect,
            source: tool.meta.source
          },
          toolCallId,
          parent: { toolCallId: request.parentToolCallId, nesting: { kind: NESTING.task } },
          args: request.input,
          detached: false,
          signal: request.signal,
          messages: request.messages,
          beforeExecute: request.beforeExecute,
          validate: async (args) => {
            const checked = await tool.definition.parameters["~standard"].validate(args)
            if (checked.issues !== undefined)
              throw toolRefusal(
                [
                  `The ${name} input does not match its schema: ${checked.issues.map((issue) => issue.message).join("; ")}.`,
                  `Fix the input and call ${RUN_ACTION_TOOL} again. ${describeAction(tool)}`
                ].join("\n"),
                "Invalid action input"
              )
          },
          send: (call) => toolset.execute(call)
        })
        return {
          action: { tool_call_id: toolCallId, name, display_name: tool.meta.display_name },
          result
        }
      } finally {
        parentIds.delete(toolCallId)
      }
    }
  }
}

const describeAction = (tool: ServerTool): string => {
  const entry = tool.entry(toolParametersJsonSchema)
  return `${tool.definition.name}: ${entry.description}\ninput: ${renderJsonSchemaToTs(entry.parameters)}`
}
