import type { ToolContext } from "@arden-hq/loop"
import { Effect, Schema } from "effect"

import { AutomationBlockedKindSchema, AutomationQueue } from "../persistence/automations/queue.js"
import { SessionQueries } from "../persistence/sessions/queries.js"
import { TELL_OUTCOME, TELL_TEXT_LIMIT, WorkStore } from "../persistence/work/store.js"
import { RUN_VERDICT, RUN_VERDICTS } from "../prompts/run-verdicts.js"
import { appliedReceipt, inChatTarget } from "./call-receipt.js"
import { defineServerTool, type ServerTool } from "./define.js"
import type { ServerRunContext } from "./run-context.js"
import { toolFailure, toolRefusal } from "./tool-failure.js"
import { applyTool, enc, params, runEffect, trimField, writeToolMeta } from "./tool-kit.js"

const ReportIssueCategorySchema = Schema.Literals([
  "tool_error",
  "auth",
  "environment",
  "capability",
  "data"
] as const)

const ReportToolInputSchema = Schema.Union([
  Schema.Struct({
    event: Schema.Literal(RUN_VERDICT.blocked),
    kind: AutomationBlockedKindSchema.annotate({
      description:
        "transient: a temporary problem that a later attempt may clear. needs_input: the user must decide or supply something. capability: no available tool can do this. dependency: other work must finish first."
    }),
    line: enc(
      Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(400)),
      "The user reads this. One or two plain sentences addressed to them: what is stuck and what they can do about it. Never name tools, IDs, rules or Arden's internal terms."
    )
  }),
  Schema.Struct({
    event: Schema.Literal(RUN_VERDICT.news),
    line: enc(
      Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(400)),
      "The finding in one plain sentence addressed to the user. Never name tools, IDs, rules or Arden's internal terms."
    )
  }),
  Schema.Struct({
    event: Schema.Literal(RUN_VERDICT.no_change),
    evidence: enc(
      Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(2_000)),
      "Evidence checked and why it adds no meaningful change."
    )
  }),
  Schema.Struct({
    event: Schema.Literal(RUN_VERDICT.issue),
    category: ReportIssueCategorySchema.annotate({
      description:
        "tool_error: a tool failed or behaved unexpectedly. auth: a login, token, or permission was missing or expired. environment: a local, network, or rate-limit snag. capability: a missing tool or workflow gap forced a workaround. data: unexpected or incomplete source data."
    }),
    detail: enc(
      Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(2_000)),
      "Concrete diagnostic note for later inspection: what went wrong, which source or step hit it, and how the run continued."
    )
  })
]).pipe(Schema.toTaggedUnion("event"))

const chatReceipt = async (
  sessions: SessionQueries["Service"],
  ctx: ToolContext<ServerRunContext>,
  chatId: string | undefined,
  resourceRef: string,
  title: string
): Promise<Readonly<Record<string, unknown>>> => {
  const header =
    chatId === undefined
      ? null
      : await runEffect(
          sessions.loadHistoryHeader(chatId).pipe(Effect.orElseSucceed(() => null)),
          ctx.signal
        )
  return appliedReceipt(ctx, inChatTarget({ resourceRef, title, chat: header ?? undefined }))
}

const verdictReceipt = (
  sessions: SessionQueries["Service"],
  ctx: ToolContext<ServerRunContext>,
  title: string
) => chatReceipt(sessions, ctx, ctx.run.sessionId, `run:${ctx.run.runId}`, title)

export const reportTools = Effect.gen(function* () {
  const work = yield* WorkStore
  const queue = yield* AutomationQueue
  const sessions = yield* SessionQueries
  return [
    defineServerTool({
      name: "report",
      summary: "Reports back what a piece of work found, or that it could not finish.",
      discovery: { group: "run_outcome" },
      description: [
        "Record a verdict or non-terminal diagnostic issue on this Run: news, no_change, blocked, or issue. Your final reply is how the user hears what this Run did; a question or approval waiting on the user is its own record and needs no report.",
        RUN_VERDICTS.news,
        RUN_VERDICTS.no_change,
        RUN_VERDICTS.blocked,
        RUN_VERDICTS.issue,
        "A report does not update a Task or settle a question."
      ].join(" "),
      parameters: Schema.toStandardSchemaV1(ReportToolInputSchema),
      metadata: writeToolMeta({
        display: [{ fact: "row", value: "report" }],
        effect: "run_record",
        outcome: true,
        display_name: "Report",
        source: "_runs",
        concurrency_group: "communication",
        destructive: false,
        idempotent: true,
        ends_turn: { argument: "event", equals: "blocked" }
      }),
      execute: async (input, ctx, effects) => {
        if (input.event === RUN_VERDICT.blocked) {
          await applyTool(
            effects,
            queue.reportBlocked({
              sessionId: ctx.run.sessionId,
              chatRunId: ctx.run.runId,
              report: { kind: input.kind, reason: input.line }
            }),
            ctx.signal,
            "Report not recorded"
          )
          return {
            result: `Blocked: ${input.line}`,
            preview: "Reported blocked",
            data: { status: "blocked", kind: input.kind, reason: input.line },
            host: await verdictReceipt(sessions, ctx, `Blocked: ${input.line}`)
          }
        }
        if (input.event === RUN_VERDICT.news) {
          effects.applied()
          return {
            result: "News recorded. Say it in your final reply; the user sees this Run's line.",
            preview: "News recorded",
            host: await verdictReceipt(sessions, ctx, `News: ${input.line}`)
          }
        }
        if (input.event === RUN_VERDICT.issue) {
          effects.applied()
          return {
            result: "Issue recorded for post-run inspection. Continue the run.",
            preview: `Issue noted (${input.category})`,
            data: { status: "issue", category: input.category, detail: input.detail },
            host: await verdictReceipt(sessions, ctx, `Issue (${input.category}): ${input.detail}`)
          }
        }
        const outcome = await applyTool(
          effects,
          work.reportNoChange({
            runId: ctx.run.runId,
            reason: input.evidence,
            requestedToolCallId: ctx.approval?.requestedToolCallId
          }),
          ctx.signal,
          "Report not recorded"
        )
        const host = await verdictReceipt(sessions, ctx, `No change: ${input.evidence}`)
        if (outcome === "finished")
          return {
            host,
            result: `No change recorded after the run finished. ${input.evidence}`,
            preview: "No change recorded"
          }
        const quiet = outcome === "quiet"
        return {
          host,
          result: quiet
            ? "No-change outcome recorded. The Run remains inspectable; its routine completion will stay quiet if no actions or questions follow."
            : "No-change reason recorded. This Run used a tool that may change state, so its result is delivered as usual instead of staying quiet.",
          preview: quiet ? "No change recorded" : "Delivered as usual"
        }
      }
    })
  ] satisfies ReadonlyArray<ServerTool>
})

export const tellTools = Effect.gen(function* () {
  const work = yield* WorkStore
  const sessions = yield* SessionQueries
  return [
    defineServerTool({
      name: "tell",
      summary: "Tells you about progress while it keeps working.",
      discovery: { group: "run_outcome" },
      description:
        "Say something now to the person, or to the agent that started you, while you keep working: a milestone reached or a finding they should hear before you finish. It goes to the same place your final reply goes. Do not use it for the final result: your final reply is delivered by itself. Do not use it to ask a question: use ask_user instead. Use it rarely; only a few are allowed in one job.",
      parameters: params({
        text: trimField(
          "One or two plain sentences addressed to the user: what you found or finished. Never name tools, IDs or Arden's internal terms.",
          1,
          TELL_TEXT_LIMIT
        )
      }),
      metadata: writeToolMeta({
        effect: "run_record",
        scopes: ["worker", "read_only", "reports", "browser", "agent_research", "agent_code"],
        display_name: "Tell you",
        source: "_runs",
        concurrency_group: "communication",
        destructive: false,
        idempotent: true
      }),
      execute: async (input, ctx, effects) => {
        const told = await runEffect(
          work.tell({ runId: ctx.run.runId, toolCallId: ctx.toolCallId, text: input.text }),
          ctx.signal
        ).catch((error) => {
          throw toolFailure(error, "Not told")
        })
        if (told.kind === TELL_OUTCOME.refused) throw toolRefusal(told.reason, "Not told")
        effects.applied()
        return {
          result: "Told the user. Carry on with the work.",
          preview: "Told you",
          host: await chatReceipt(
            sessions,
            ctx,
            told.chatId,
            `tell:${ctx.run.runId}:${told.n}`,
            input.text
          )
        }
      }
    })
  ] satisfies ReadonlyArray<ServerTool>
})
