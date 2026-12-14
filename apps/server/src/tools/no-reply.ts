import { normalizeReactionEmoji, REACTION_ACTOR } from "@arden-hq/protocol/chat"
import { Effect, Schema } from "effect"
import {
  MessageReactionStore,
  NO_REPLY_TARGET,
  type MessageReactionStoreError
} from "../persistence/reactions/store.js"
import { SILENT_COMPLETION_EXTRA } from "../persistence/transcript/delivered-messages.js"
import { defineServerTool, type ServerTool } from "./define.js"
import { toolFailure, toolRefusal } from "./tool-failure.js"
import { opt, params, runTool, writeToolMeta } from "./tool-kit.js"

export const NO_REPLY_TOOL_NAME = "no_reply"

export const NO_REPLY_TEXT = {
  silent: "No reply sent.",
  reacted: (emoji: string) => `Reacted ${emoji} to the user's message. No reply sent.`
} as const

const DESCRIPTION = [
  "End your turn without sending a message.",
  'Use it when the user\'s latest message or reaction needs no answer, such as thanks, "ok", "got it", a sign-off, or a 👍 or ❤️ on your message.',
  "Pass `reaction` to leave one emoji on the user's latest message instead of replying, and leave it out when the user reacted rather than wrote.",
  "Call it by itself without other tools.",
  "Never use it to skip a question, a request, or a report of finished work."
].join(" ")

const REACTION_DESCRIPTION =
  "One emoji to leave on the user's latest message, like 👍, ❤️, 😂, or 🎉. It replaces your earlier reaction on that message. Leave it out when the user reacted rather than wrote."

const reactionFailure = (error: MessageReactionStoreError) =>
  toolFailure(error, "Reaction not saved")

const makeNoReplyTool = (store: MessageReactionStore["Service"]): ServerTool =>
  defineServerTool({
    name: NO_REPLY_TOOL_NAME,
    summary: "Ends Arden's turn without a message.",
    discovery: "always_loaded",
    description: DESCRIPTION,
    parameters: params({
      reaction: opt(
        Schema.String.annotate({ description: REACTION_DESCRIPTION }).check(
          Schema.makeFilter((value) =>
            normalizeReactionEmoji(value) === undefined ? "Use one emoji, like 👍" : undefined
          )
        )
      )
    }),
    metadata: writeToolMeta({
      display: [{ fact: "trail", value: "hidden" }],
      effect: "run_record",
      display_name: "No reply",
      approval_preview: "End the turn without a message.",
      source: "_chat",
      destructive: false,
      permissions: ["session"],
      idempotent: true,
      ends_turn: true,
      ends_turn_text: "none"
    }),
    execute: async (input, ctx, effects) => {
      const target = await runTool(
        store.noReplyTarget({ sessionId: ctx.run.sessionId, runId: ctx.run.runId }),
        ctx.signal,
        reactionFailure
      )
      switch (target.kind) {
        case NO_REPLY_TARGET.none:
          throw toolRefusal(
            "Not run: nothing in this turn came from the user, so it needs a written answer. Write your reply.",
            "Needs a written answer"
          )
        case NO_REPLY_TARGET.commandLine:
          throw toolRefusal(
            "Not run: this message came from the command line, which needs a written answer. Write your reply.",
            "Needs a written answer"
          )
        case NO_REPLY_TARGET.reaction:
          if (input.reaction !== undefined)
            throw toolRefusal(
              "Not run: the user reacted rather than wrote, and a reaction back adds nothing. Call `no_reply` again without `reaction`.",
              "No reaction to a reaction"
            )
          effects.unchanged()
          return {
            result: NO_REPLY_TEXT.silent,
            preview: "No reply",
            message_extras: { [SILENT_COMPLETION_EXTRA]: NO_REPLY_TOOL_NAME }
          }
        case NO_REPLY_TARGET.message: {
          if (input.reaction === undefined) {
            effects.unchanged()
            return {
              result: NO_REPLY_TEXT.silent,
              preview: "No reply",
              message_extras: { [SILENT_COMPLETION_EXTRA]: NO_REPLY_TOOL_NAME }
            }
          }
          const saved = await runTool(
            store.setAssistant({
              sessionId: ctx.run.sessionId,
              messageId: target.messageId,
              emoji: input.reaction
            }),
            ctx.signal,
            reactionFailure
          )
          const emoji =
            saved.reactions.find((reaction) => reaction.actor === REACTION_ACTOR.assistant)
              ?.emoji ?? input.reaction
          effects.applied()
          return {
            result: NO_REPLY_TEXT.reacted(emoji),
            preview: emoji,
            message_extras: { [SILENT_COMPLETION_EXTRA]: NO_REPLY_TOOL_NAME }
          }
        }
      }
    }
  })

export const noReplyTools = Effect.gen(function* () {
  return [makeNoReplyTool(yield* MessageReactionStore)]
})
