import { AUTOMATION_EVENT_TYPE } from "@arden-hq/protocol/automations"
import { Clock, Effect, Schema } from "effect"
import { recordApplied } from "../execution/tool-effect.js"
import { pageRunEvents, RUN_EVENTS_SOURCE } from "../persistence/automations/event-batch.js"
import { renderEventPage, SHOWN_EVENTS } from "../persistence/automations/event-text.js"
import { AutomationQueue } from "../persistence/automations/queue.js"
import { automationResource } from "./automation-records.js"
import { appliedReceipt } from "./call-receipt.js"
import { defineServerTool, type ServerTool } from "./define.js"
import { toolFault, toolRefusal } from "./tool-failure.js"
import { defaultInt, opt, params, readToolMeta, runEffect, writeToolMeta } from "./tool-kit.js"

const makeAutomationFollowupTools = ({
  queue
}: {
  readonly queue: AutomationQueue["Service"]
}): ReadonlyArray<ServerTool> => [
  defineServerTool({
    name: "automation_followup",
    summary: "Stops a running automation or sets its next check.",
    discovery: { group: "run_outcome" },
    description:
      "Control only this running Automation's future checks. Use stop when the authorized outcome is confirmed or checking is no longer needed: its job is done, and it is removed with its chat archived. Use check_again with a future ISO timestamp for the next check, including from a one-time run. Only this Automation's own run holds it. Applied when this run, and any agents it started, finish successfully; a later user pause or settings change wins. Does not change instructions, permissions, or other Automations. Do not use automation_update from a scheduled worker.",
    parameters: params({
      followup: Schema.Union([
        Schema.Struct({ action: Schema.Literal("stop") }),
        Schema.Struct({
          action: Schema.Literal("check_again"),
          at: Schema.String.annotate({
            description: "When to check next: a future ISO 8601 timestamp."
          })
        })
      ]).annotate({
        description:
          "stop ends this Automation when this run succeeds. check_again sets its next check to `at`."
      })
    }),
    metadata: writeToolMeta({
      effect: "run_record",
      display_name: "Set follow-up",
      source: "_automations",
      outcome: true,
      actor: "user_automation",
      default_approval: "approve",
      policy_scope: "internal",
      concurrency_group: "automation_followup",
      destructive: true
    }),
    execute: async (input, ctx, effects) => {
      const owner = await recordApplied(
        effects,
        runEffect(
          queue.setFollowup({
            sessionId: ctx.run.sessionId,
            chatRunId: ctx.run.runId,
            followup: input.followup
          }),
          ctx.signal
        )
      )
      const isStop = input.followup.action === "stop"
      return {
        result: isStop
          ? "Saved: this Automation's job is done; it is removed when this run completes successfully."
          : `Saved: this Automation's next check will be at ${input.followup.at} when this run completes successfully.`,
        preview: "Follow-up saved",
        host: appliedReceipt(
          ctx,
          automationResource(
            owner,
            isStop ? `${owner.name}: stops checking` : `${owner.name}: next check scheduled`
          )
        )
      }
    }
  }),
  defineServerTool({
    name: "automation_run_events",
    summary: "Lists the events an automation run woke for.",
    discovery: { group: "run_events" },
    description:
      "List every event this Automation run woke for, newest first and paged, optionally of one type, each with the call that opens it. Use it when the run's event list says more events are not shown; in an Automation's chat after its run, it lists that chat's latest run.",
    parameters: params({
      offset: defaultInt("Zero-based position in the newest-first list. Defaults to 0.", 0, {
        min: 0,
        max: 1_000
      }),
      limit: defaultInt(
        `Events per page, from 1 to 50. Defaults to ${SHOWN_EVENTS}.`,
        SHOWN_EVENTS,
        { min: 1, max: 50 }
      ),
      event_type: opt(
        Schema.Literals(Object.values(AUTOMATION_EVENT_TYPE)).annotate({
          description: "List only events of this type. Omit to list every type."
        })
      )
    }),
    metadata: readToolMeta({
      background: true,
      display_name: "List Run Events",
      approval_preview: "List the events this Automation run woke for.",
      source: "_automations"
    }),
    execute: async (input, ctx) => {
      const [carried, now] = await runEffect(
        Effect.all([
          queue
            .runEvents({ sessionId: ctx.run.sessionId, chatRunId: ctx.run.runId })
            .pipe(
              Effect.mapError((error) =>
                toolFault(
                  `${error.message}. Retry once; it reads saved records.`,
                  "Run events not read"
                )
              )
            ),
          Clock.currentTimeMillis
        ]),
        ctx.signal
      )
      if (carried === undefined)
        throw toolRefusal(
          "This chat has no Automation run, so no events woke it. To see an Automation's past runs, use automation_list_runs.",
          "Not an Automation chat"
        )
      const page = pageRunEvents(carried.events, {
        offset: input.offset,
        limit: input.limit,
        eventType: input.event_type
      })
      const pageText = renderEventPage(page, { now, eventType: input.event_type })
      return {
        result:
          carried.run === RUN_EVENTS_SOURCE.thisRun
            ? pageText
            : `This turn is not an Automation run. These are the events of this chat's latest Automation run, started ${carried.startedAt}.\n\n${pageText}`,
        preview: `${page.events.length} of ${page.total} events`,
        data: { total: page.total, offset: page.offset, next_offset: page.nextOffset ?? null }
      }
    }
  })
]

export const automationFollowupTools = Effect.gen(function* () {
  return makeAutomationFollowupTools({ queue: yield* AutomationQueue })
})
