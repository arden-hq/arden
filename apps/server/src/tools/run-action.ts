import { ToolExecutionError } from "@arden-hq/loop"
import { Effect, Schema } from "effect"

import { RUN_ACTION_TOOL } from "../persistence/tools/tool-roles.js"
import { ACTION_MODE } from "./action-host.js"
import { defineServerTool, type ServerTool } from "./define.js"
import { optDesc, params, readToolMeta } from "./tool-kit.js"

const runActionTool: ServerTool = defineServerTool({
  name: RUN_ACTION_TOOL,
  summary: "Runs one action that is not in the tool list and cannot run in a script.",
  discovery: "direct",
  description:
    'Run one direct action: a tool outside your tool list that cannot run inside code_mode, such as payments, keys, browser permissions, uploads and tasks, saved scripts, workflows, archiving a Space or composing an email. The runtime context lists them under Direct actions. Pass `action` with its name and `input` with its arguments. Use `mode: "describe"` to read its input type first. Each action keeps its own approval card, permission rules and receipt.',
  parameters: params({
    action: Schema.String.annotate({ description: "The action's name, like vault_pay." }),
    mode: optDesc(
      Schema.Literals(Object.values(ACTION_MODE)),
      'Use "describe" to read the input type without running it. Default "run".'
    ),
    input: optDesc(
      Schema.Record(Schema.String, Schema.Json),
      "The action's arguments, matching its input type."
    )
  }),
  metadata: readToolMeta({
    action: "execute",
    display_name: "Action",
    source: "_code",
    scopes: ["agent_research"],
    code_mode: false,
    foreground_budget_ms: 60_000,
    destructive: false,
    approval_preview: "Run one action outside the tool list."
  }),
  execute: async (input, ctx) => {
    if (input.mode === ACTION_MODE.describe)
      return {
        result: await ctx.run.actions.describe(input.action),
        preview: `Described ${input.action}`
      }
    const { action, result } = await ctx.run.actions.call({
      parentToolCallId: ctx.toolCallId,
      action: input.action,
      input: input.input ?? {},
      signal: ctx.signal,
      messages: ctx.messages,
      beforeExecute: ctx.beforeExecute
    })
    const host = { action_call: action }
    if (result.is_error === true)
      throw new ToolExecutionError(result.content, {
        preview: result.preview,
        retryable: result.retryable ?? false,
        host: { ...host, action_data: result.data }
      })
    return {
      result: `${result.content}\n\nCite tool_call_id ${JSON.stringify(action.tool_call_id)} as Task evidence for this action.`,
      preview: result.preview,
      host,
      ...(result.data == null ? {} : { data: result.data }),
      ...(result.model_content === undefined ? {} : { model_content: result.model_content }),
      ...(result.message_extras === undefined ? {} : { message_extras: result.message_extras })
    }
  }
})

export const runActionTools = Effect.succeed([runActionTool])
