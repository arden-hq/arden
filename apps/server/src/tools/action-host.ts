import {
  makeFairReadWriteLock,
  renderJsonSchemaToTs,
  type ChatMessage,
  type ToolCallRequest,
  type ToolResult,
  type Toolset
} from "@arden-hq/loop"
import { actionToolCallId, type ActionCallView } from "@arden-hq/protocol/views"

import type { ServerToolRun } from "../chat/runner-contract.js"
import { NESTING, RUN_ACTION_TOOL } from "../persistence/tools/tool-roles.js"
import type { ServerTool } from "./define.js"
import type { BrowserObservationRegistry } from "./run-context.js"
import { toolRefusal } from "./tool-failure.js"
import { toolParametersJsonSchema } from "./tool-json-schema.js"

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
  const locks = new Map<string, ReturnType<typeof makeFairReadWriteLock>>()
  const lockFor = (group: string) => {
    const lock = locks.get(group) ?? makeFairReadWriteLock()
    locks.set(group, lock)
    return lock
  }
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
    describe: async (action) => describeAction(await resolve(action)),
    call: async (request) => {
      const tool = await resolve(request.action)
      const name = tool.definition.name
      const checked = await tool.definition.parameters["~standard"].validate(request.input)
      if (checked.issues !== undefined)
        throw toolRefusal(
          [
            `The ${name} input does not match its schema: ${checked.issues.map((issue) => issue.message).join("; ")}.`,
            `Fix the input and call ${RUN_ACTION_TOOL} again. ${describeAction(tool)}`
          ].join("\n"),
          "Invalid action input"
        )
      const toolset = options.toolset()
      if (toolset === undefined) throw toolRefusal("Actions are unavailable", "Action unavailable")
      const toolCallId = actionToolCallId(request.parentToolCallId, name)
      options.browserObservations.nest(toolCallId, request.parentToolCallId)
      const release = await lockFor(tool.meta.concurrency_group ?? name).acquire(
        tool.meta.changes_state
      )
      try {
        request.signal.throwIfAborted()
        parentIds.set(toolCallId, request.parentToolCallId)
        const result = await options.run.executeTool(
          {
            toolCallId,
            name,
            args: request.input,
            changesState: tool.meta.changes_state,
            effect: tool.meta.effect,
            source: tool.meta.source,
            plan: {
              kind: "call",
              toolCallId: request.parentToolCallId,
              nesting: { kind: NESTING.task }
            }
          },
          (context) =>
            toolset.execute({
              toolCallId,
              name,
              args: request.input,
              signal: request.signal,
              messages: request.messages,
              beforeExecute: async () =>
                (await request.beforeExecute?.()) ?? (await context?.admit()),
              ...(context?.approval === undefined ? {} : { approval: { ...context.approval } })
            })
        )
        return {
          action: { tool_call_id: toolCallId, name, display_name: tool.meta.display_name },
          result
        }
      } finally {
        parentIds.delete(toolCallId)
        release()
      }
    }
  }
}

const describeAction = (tool: ServerTool): string => {
  const entry = tool.entry(toolParametersJsonSchema)
  return `${tool.definition.name}: ${entry.description}\ninput: ${renderJsonSchemaToTs(entry.parameters)}`
}
