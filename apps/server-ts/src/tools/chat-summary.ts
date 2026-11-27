import { DateTime, Effect, Schema } from "effect"

import { sessionForkOriginFromMetadata } from "../persistence/sessions/fork-origin.js"
import { SessionQueries } from "../persistence/sessions/queries.js"
import { SummaryStore, type ChatSummary } from "../persistence/summaries/store.js"
import { appliedReceipt, chatTarget } from "./call-receipt.js"
import { defineServerTool, type ServerTool } from "./define.js"
import { toolFault, toolRefusal } from "./tool-failure.js"
import { opt, params, runEffect, writeToolMeta } from "./tool-kit.js"

export const chatSummaryText = (summary: ChatSummary): string =>
  `Summary (through message ${summary.throughSequence}): ${summary.summary}${
    summary.topics.length === 0 ? "" : ` Topics: ${summary.topics.join("; ")}.`
  }`

const MAX_SUMMARY_CHARS = 280
const words = (text: string) => text.trim().split(/\s+/u).filter(Boolean).length

export const chatSummaryTools = Effect.gen(function* () {
  const sessions = yield* SessionQueries
  const summaries = yield* SummaryStore
  return [
    defineServerTool({
      name: "set_chat_summary",
      discovery: { group: "chat_summary" },
      description:
        "Save the summary of the chat this run was forked from: a short title, one or two sentences, and its topics, or say it holds nothing worth recalling. Used only by the Chat summaries Automation.",
      parameters: params({
        outcome: Schema.Literals(["summary", "nothing_to_recall"]).annotate({
          description:
            '"summary" saves the fields below. "nothing_to_recall" means the chat holds nothing worth coming back to (a quick one-off question, a greeting, a test); nothing is saved and any earlier summary stays.'
        }),
        title: opt(
          Schema.String.annotate({
            description:
              "Required with summary. At most 7 words naming what this chat is about: concrete nouns."
          }).check(
            Schema.makeFilter((title) =>
              title.trim().length > 0 && words(title) <= 7 ? undefined : "a title of 1 to 7 words"
            )
          )
        ),
        summary: opt(
          Schema.String.annotate({
            description: `Required with summary. One or two sentences, at most ${MAX_SUMMARY_CHARS} characters (about 45 words): what the chat covered, what was decided or produced, what is still open.`
          }).check(
            Schema.isMaxLength(MAX_SUMMARY_CHARS),
            Schema.makeFilter((summary) =>
              summary.trim().length > 0 ? undefined : "a summary that is not blank"
            )
          )
        ),
        topics: opt(
          Schema.Array(Schema.String).check(Schema.isMaxLength(5)).annotate({
            description:
              "Up to 5 short phrases (6 words or fewer) for the distinct subjects over the chat's whole life, most recent first."
          })
        )
      }),
      metadata: writeToolMeta({
        effect: "arden_db",
        display_name: "Save Chat Summary",
        approval_preview: "Save this chat's summary.",
        source: "_summaries",
        destructive: false,
        ends_turn: true,
        internal_catalog: true,
        private_scope: "chat_summary"
      }),
      execute: async (input, ctx, effects) => {
        const snapshot = await runEffect(sessions.loadHeaderSnapshot(ctx.run.sessionId), ctx.signal)
        const fork =
          snapshot === null
            ? undefined
            : sessionForkOriginFromMetadata(
                snapshot.metadata,
                DateTime.formatIso(snapshot.header.startedAt)
              )
        if (fork === undefined)
          throw toolRefusal(
            "This run is not a fork of a chat, so there is no chat to summarize.",
            "Not a chat fork"
          )
        if (input.outcome === "nothing_to_recall")
          return { result: "Nothing saved.", preview: "Nothing to recall" }
        if (input.title === undefined || input.summary === undefined)
          throw toolFault('A "summary" outcome needs a title and a summary.', "Missing summary")
        const title = input.title.trim()
        const saved = await runEffect(
          summaries.setChat({
            sessionId: fork.sourceSessionId,
            title,
            summary: input.summary.trim(),
            topics: (input.topics ?? []).map((topic) => topic.trim()).filter(Boolean),
            throughSequence: fork.throughSequence,
            runId: ctx.run.runId
          }),
          ctx.signal
        )
        if (!saved) {
          effects.unchanged()
          return {
            result: "Not saved: the stored summary of this chat already reaches further.",
            preview: "Newer summary kept"
          }
        }
        effects.applied()
        const source = await runEffect(
          sessions.loadHistoryHeader(fork.sourceSessionId).pipe(Effect.orElseSucceed(() => null)),
          ctx.signal
        )
        return {
          result: "Summary saved.",
          preview: title,
          ...(source === null
            ? {}
            : { host: appliedReceipt(ctx, chatTarget(source, source.name?.trim() || title)) })
        }
      }
    })
  ] satisfies ReadonlyArray<ServerTool>
})
