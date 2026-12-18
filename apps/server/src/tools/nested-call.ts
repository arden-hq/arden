import {
  splitToolArguments,
  type ChatMessage,
  type ToolCallRequest,
  type ToolResult
} from "@arden-hq/loop"

import type { ChatRunnerToolRequest, ServerToolRun } from "../chat/runner-contract.js"
import { TOOL_DISPLAY_TITLE } from "../execution/tool-call-presentation.js"
import type { CallParent } from "../persistence/tools/tool-roles.js"

type ToolArgs = Readonly<Record<string, unknown>>

export interface NestedCall {
  readonly run: Pick<ServerToolRun, "executeTool" | "executeDetachedTool">
  readonly tool: Pick<ChatRunnerToolRequest, "name" | "changesState" | "effect" | "source">
  readonly toolCallId: string
  readonly parent: CallParent
  readonly args: ToolArgs
  readonly detached: boolean
  readonly signal: AbortSignal
  readonly messages?: ReadonlyArray<ChatMessage>
  readonly beforeExecute: ToolCallRequest["beforeExecute"]
  readonly validate?: (args: ToolArgs) => Promise<void> | void
  readonly send: (request: ToolCallRequest) => ToolResult | PromiseLike<ToolResult>
}

export const runNestedCall = async (
  call: NestedCall
): Promise<{ readonly args: ToolArgs; readonly result: ToolResult }> => {
  const { args } = splitToolArguments(call.args, undefined, TOOL_DISPLAY_TITLE)
  await call.validate?.(args)
  const execute = call.detached ? call.run.executeDetachedTool : call.run.executeTool
  const result = await execute(
    { ...call.tool, toolCallId: call.toolCallId, args, plan: { kind: "call", ...call.parent } },
    (context) =>
      call.send({
        toolCallId: call.toolCallId,
        name: call.tool.name,
        args,
        signal: call.signal,
        ...(call.messages === undefined ? {} : { messages: call.messages }),
        beforeExecute: async () => (await call.beforeExecute?.()) ?? (await context?.admit()),
        ...(context?.approval === undefined ? {} : { approval: { ...context.approval } })
      })
  )
  return { args, result }
}
