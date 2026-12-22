import { groupedCount } from "@arden-hq/std/count"
import { cutText } from "@arden-hq/std/text"
import type { ToolContext } from "@arden-hq/loop"
import {
  SCRIPT_END,
  SCRIPT_FAILURE,
  WORKFLOW_PREVIEW,
  WORKFLOW_RECOVERY,
  WORKFLOW_STATUS,
  type ScriptAgent,
  type ScriptDetail,
  type WorkflowError
} from "@arden-hq/protocol/workflows"
import { Effect, Schema } from "effect"
import { actsAsPerson, sharedResourceSessions } from "../execution/authority.js"
import { recordApplied } from "../execution/tool-effect.js"
import { ScriptJournal } from "../persistence/scripts/journal.js"
import { ScriptResults } from "../persistence/scripts/results.js"
import {
  SCRIPT_STORE_REASON,
  ScriptStore,
  ScriptStoreError,
  type ScriptRecord
} from "../persistence/scripts/store.js"
import { SessionQueries } from "../persistence/sessions/queries.js"
import { WORKFLOW_CANCEL_TOOL, WORKFLOW_RETRY_TOOL } from "../persistence/tools/tool-roles.js"
import { chatHref } from "../sessions/chat-href.js"
import {
  ScriptAccessError,
  readOwnedScript,
  scriptDetail,
  scriptSummary
} from "../workflows/access.js"
import { ScriptRunner, statusLine } from "../workflows/script-runner.js"
import { appliedReceipt } from "./call-receipt.js"
import { defineServerTool, type ServerTool } from "./define.js"
import type { ServerRunContext } from "./run-context.js"
import { toolFailure, toolFault, toolRefusal } from "./tool-failure.js"
import { enc, params, readToolMeta, runEffect, writeToolMeta } from "./tool-kit.js"

const WorkflowRefSchema = enc(
  Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(512)),
  "The script's name (like workflow~a1b2c3) from the code_mode call that moved to the background."
)
const RefParametersSchema = Schema.Struct({ workflow_ref: WorkflowRefSchema })

interface ScriptToolServices {
  readonly store: ScriptStore["Service"]
  readonly journal: ScriptJournal["Service"]
  readonly results: ScriptResults["Service"]
  readonly runner: ScriptRunner["Service"]
  readonly sessions: SessionQueries["Service"]
}

const MAX_RESULT_LENGTH = 4_000

const failure = (error: unknown) => {
  if (error instanceof ScriptAccessError) return toolRefusal(error.message, "Script unavailable")
  if (error instanceof ScriptStoreError)
    return toolFailure(
      error,
      error.reason === SCRIPT_STORE_REASON.unsafe_retry ? "Needs review" : "Script unavailable"
    )
  return toolFault("The script could not be read", "Script unavailable")
}

const run = <A>(effect: Effect.Effect<A, unknown>, signal: AbortSignal): Promise<A> =>
  runEffect(effect.pipe(Effect.mapError(failure)), signal)

const owned = async (
  services: ScriptToolServices,
  ctx: ToolContext<ServerRunContext>,
  ref: string
): Promise<ScriptRecord> => {
  const allowedSessionRefs = (
    await Promise.all(
      sharedResourceSessions(ctx.run.authority, "agent_code").map(
        async (r) =>
          (await runEffect(services.sessions.loadHistoryHeader(r.session_id), ctx.signal))
            ?.publicRef
      )
    )
  ).filter((sessionRef): sessionRef is string => sessionRef !== undefined)
  return run(
    readOwnedScript({
      store: services.store,
      sessions: services.sessions,
      ref,
      sessionId: ctx.run.sessionId,
      allowedSessionRefs
    }),
    ctx.signal
  )
}

const CONTROL_REFUSAL = {
  retry: { verb: "run it again", preview: "Retry not allowed" },
  cancel: { verb: "stop it", preview: "Cancel not allowed" }
} as const

const controlled = async (
  services: ScriptToolServices,
  ctx: ToolContext<ServerRunContext>,
  ref: string,
  control: keyof typeof CONTROL_REFUSAL
): Promise<ScriptRecord> => {
  const record = await owned(services, ctx, ref)
  if (ctx.run.runId === record.originRunId || actsAsPerson(ctx.run.authority.actor)) return record
  const refusal = CONTROL_REFUSAL[control]
  throw toolRefusal(
    `Only the chat run that started this script, or the person, can ${refusal.verb}`,
    refusal.preview
  )
}

const workflowResource = (record: ScriptRecord, state: string) => ({
  kind: "target" as const,
  resourceRef: `workflow:${record.ref}`,
  domain: "other" as const,
  title: `Workflow ${state}`,
  href: chatHref({ publicRef: record.originSessionRef })
})

const modeText: Readonly<Record<ScriptAgent["mode"], string>> = {
  research: "research",
  code: "code",
  work: "work",
  unrecorded: "-"
}

const workflowErrorLine = (error: WorkflowError): string =>
  JSON.stringify({
    code: error.code,
    message: error.message,
    retryable: error.retryable,
    recovery_action: error.recovery.kind === WORKFLOW_RECOVERY.action ? error.recovery.text : null,
    ...(error.preview.kind === WORKFLOW_PREVIEW.line ? { preview: error.preview.text } : {})
  })

const formatScript = (detail: ScriptDetail, result: string | undefined): string => {
  const { script } = detail
  return [
    `Script ${script.workflow_ref}: status=${script.status}; attempt=${script.attempt}; version=${script.version}; started=${script.created_at}; ended=${script.end.kind === SCRIPT_END.ended ? script.end.at : "-"}.`,
    ...(script.failure.kind === SCRIPT_FAILURE.failed
      ? [`Error: ${workflowErrorLine(script.failure.error)}`]
      : []),
    ...detail.agents.map(
      (agent) =>
        `- Agent ${JSON.stringify(agent.label)}: ${agent.status}; mode=${modeText[agent.mode]}; session_ref=${agent.session_ref}`
    ),
    ...(result === undefined
      ? []
      : [`Result of attempt ${script.attempt}:`, cutText(result, MAX_RESULT_LENGTH)])
  ].join("\n")
}

const workflowBase = {
  code_mode: false,
  source: "_agents",
  concurrency_group: "workflow_control",
  idempotent: true
} as const

const makeWorkflowTools = (services: ScriptToolServices): ReadonlyArray<ServerTool> => [
  defineServerTool({
    name: "workflow_get",
    summary: "Checks on a multi-step job Arden started.",
    discovery: { group: "workflows" },
    description: `Read one script that moved to the background: its status, attempt, version, the error that stopped it, each agent's status and session, and its result once it settled. The result is cut to its first ${groupedCount(MAX_RESULT_LENGTH)} characters.`,
    parameters: Schema.toStandardSchemaV1(RefParametersSchema),
    metadata: readToolMeta({
      ...workflowBase,
      display_name: "Get Workflow",
      approval_preview: "Check on a multi-step job.",
      destructive: false
    }),
    execute: async (input, ctx) => {
      const record = await owned(services, ctx, input.workflow_ref)
      const detail = await run(scriptDetail(services.journal, record), ctx.signal)
      const result =
        record.status === WORKFLOW_STATUS.running
          ? undefined
          : await run(
              services.results.text({ workflowRef: record.ref, attempt: record.attempt }),
              ctx.signal
            )
      return { result: formatScript(detail, result), preview: record.status, data: detail }
    }
  }),
  defineServerTool({
    name: WORKFLOW_RETRY_TOOL,
    summary: "Runs a multi-step job again after it stopped.",
    discovery: { group: "workflows" },
    description:
      "Run a settled script again from the start, on the chat run it began on. Only the chat run that started it, or the person, can retry it. Use the version from workflow_get. A retry reuses successful calls and reruns failed steps. If a step changed something outside Arden or its effect is uncertain, Arden blocks the retry. Check what changed and run only the unfinished steps.",
    parameters: params({
      workflow_ref: WorkflowRefSchema,
      expected_version: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).annotate({
        description: "The script's current version, as workflow_get returned it."
      })
    }),
    metadata: writeToolMeta({
      ...workflowBase,
      effect: "arden_db",
      detached: true,
      display_name: "Retry Workflow",
      action: "execute",
      approval_preview: "Run a multi-step job again.",
      destructive: false
    }),
    execute: async (input, ctx, effects) => {
      const record = await controlled(services, ctx, input.workflow_ref, "retry")
      const origin = await ctx.run
        .detachedRun({ sessionId: record.originSessionId, runId: record.originRunId })
        .catch(() => {
          throw toolFault("The script's chat run could not be rebuilt", "Script unavailable")
        })
      const retried = await recordApplied(
        effects,
        run(
          services.runner.retry({
            ref: record.ref,
            expectedVersion: input.expected_version,
            binding: { run: origin, host: ctx.run.scriptHostFor(origin) }
          }),
          ctx.signal
        )
      )
      return {
        result: `Script ${retried.ref} is running again as attempt ${retried.attempt}. Its result arrives here automatically.`,
        preview: "Script running again",
        data: scriptSummary(retried),
        host: appliedReceipt(ctx, workflowResource(retried, "retried"))
      }
    }
  }),
  defineServerTool({
    name: WORKFLOW_CANCEL_TOOL,
    summary: "Stops a multi-step job that is still running.",
    discovery: { group: "workflows" },
    description:
      "Stop a script that is still running, and its agents. Only the chat run that started it, or the person, can cancel it.",
    parameters: Schema.toStandardSchemaV1(RefParametersSchema),
    metadata: writeToolMeta({
      ...workflowBase,
      effect: "arden_db",
      display_name: "Cancel Workflow",
      approval_preview: "Stop a multi-step job.",
      destructive: true
    }),
    execute: async (input, ctx, effects) => {
      const record = await controlled(services, ctx, input.workflow_ref, "cancel")
      const cancelled = await run(
        services.runner.cancel({ ref: record.ref, cancelAgent: ctx.run.cancelAgent }),
        ctx.signal
      )
      const stopped =
        record.status === WORKFLOW_STATUS.running && cancelled.status === WORKFLOW_STATUS.cancelled
      if (stopped) effects.applied()
      else effects.unchanged()
      return {
        result: `Script ${cancelled.ref} is ${cancelled.status}.`,
        preview: statusLine(cancelled.status),
        data: scriptSummary(cancelled),
        ...(stopped ? { host: appliedReceipt(ctx, workflowResource(cancelled, "cancelled")) } : {})
      }
    }
  })
]

export const workflowTools = Effect.gen(function* () {
  return makeWorkflowTools({
    store: yield* ScriptStore,
    journal: yield* ScriptJournal,
    results: yield* ScriptResults,
    runner: yield* ScriptRunner,
    sessions: yield* SessionQueries
  })
})
