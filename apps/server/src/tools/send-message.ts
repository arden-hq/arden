import { previewLine } from "@arden-hq/protocol/chat"
import { Effect } from "effect"
import { answerBlockCorrection, seenToolResult } from "../lib/answer-block-check.js"
import { SEND_MESSAGE_TOOL_NAME } from "../persistence/transcript/delivered-messages.js"
import { defineServerTool, type ServerTool } from "./define.js"
import { toolFault } from "./tool-failure.js"
import { optBool, params, trimField, writeToolMeta } from "./tool-kit.js"

const MAX_MESSAGE_CHARS = 100_000

const DESCRIPTION = [
  "Send one chat bubble to the user.",
  "Plain assistant text is private, so every message meant for the user goes through `send_message`.",
  "Set `end_turn: true` on your final `send_message` call to finish the turn immediately (you may batch multiple `send_message` calls in one step with `end_turn: true` on the last; never combine `end_turn: true` with other tools).",
  "If no reply is needed (such as thanks or a reaction), call `no_reply` instead."
].join(" ")

const makeSendMessageTool = (): ServerTool =>
  defineServerTool({
    name: SEND_MESSAGE_TOOL_NAME,
    summary: "Sends a message to the user in this chat.",
    discovery: "always_loaded",
    description: DESCRIPTION,
    parameters: params({
      text: trimField("Markdown for this chat bubble.", 1, MAX_MESSAGE_CHARS),
      end_turn: optBool(
        "Set true on your final send_message call to end the turn immediately without another step. Leave out or false on earlier bubbles, progress updates, or when you still have work to do."
      )
    }),
    metadata: writeToolMeta({
      display: [{ fact: "trail", value: "hidden" }],
      effect: "run_record",
      display_name: "Send message",
      approval_preview: "Send a message to the user in this chat.",
      source: "_chat",
      concurrency_group: "communication",
      destructive: false,
      permissions: ["session"],
      idempotent: true,
      code_mode: false,
      ends_turn: { argument: "end_turn", equals: true },
      ends_turn_text: "none",
      batch_ends_turn: true
    }),
    execute: async (input, ctx, effects) => {
      const messages = ctx.messages ?? []
      const blockProblem = answerBlockCorrection(
        input.text,
        (callId) => seenToolResult(messages, callId),
        "Call `send_message` again with these fixed. Keep everything else as it was, and do not mention the fix."
      )
      if (blockProblem !== undefined) {
        throw toolFault(blockProblem, "Broken answer block")
      }
      effects.applied()
      const endTurn = input.end_turn === true
      return {
        result: endTurn ? "Delivered to the user. Turn ended." : "Delivered to the user.",
        preview: previewLine(input.text) ?? "Message sent",
        data: { delivered_text: input.text, end_turn: endTurn },
        message_extras: { delivered_message: { text: input.text, end_turn: endTurn } }
      }
    }
  })

export const sendMessageTools = Effect.succeed<ReadonlyArray<ServerTool>>([makeSendMessageTool()])
