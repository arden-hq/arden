import { parseJsonTextOrUndefined } from "@arden-hq/protocol/common"
import { quoted } from "@arden-hq/std/count"
import { Option, Schema } from "effect"

import type { BrowserProcedures } from "../browser/procedures/service.js"
import {
  BROWSER_ACT_ACTION,
  BROWSER_TOOL,
  type BrowserClient,
  type BrowserOutput,
  type BrowserStepItem
} from "../browser/service.js"
import { CALL_IMPACT } from "../execution/impact.js"
import type { JsonObject } from "../persistence/json.js"
import {
  StepsParametersSchema,
  type ActParametersSchema,
  type StepInput
} from "./browser-parameters.js"
import {
  afterSnapshotForAction,
  browserOutput,
  browserWriteMeta,
  claimObservedRevision,
  learningOption,
  OUTCOME_UNKNOWN_PREVIEW,
  requireObservedRevision,
  runBrowserForRun,
  withPageAfter
} from "./browser-support.js"
import { defineServerTool, type ServerTool } from "./define.js"
import { actImpact, stepsImpact } from "./input-impact.js"
import { approvalPresentation, opt } from "./tool-kit.js"
import { resolveRef, splitUiTarget, UI_TARGET, uiTargetData } from "./ui-target.js"

type ActInput = typeof ActParametersSchema.Type
type StepsInput = typeof StepsParametersSchema.Type
type StepLike = Pick<ActInput, "action" | "target" | "value" | "values" | "direction" | "amount">

const isStepsApproval = Schema.is(
  Schema.Struct({
    tab_ref: Schema.String,
    profile_ref: Schema.String,
    origin: Schema.String,
    step_count: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 20 })),
    actions: Schema.Array(Schema.String),
    expected_revision: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
  })
)

const decodeStepsOutcome = Schema.decodeUnknownOption(
  Schema.Struct({
    completed_steps: opt(Schema.Int),
    total_steps: opt(Schema.Int),
    stopped_reason: opt(Schema.String),
    failed_step: opt(Schema.Int),
    failed_error: opt(Schema.String),
    outcome_unknown: opt(Schema.Boolean)
  })
)

const TargetSeenSchema = Schema.Struct({
  context: Schema.NullOr(Schema.String),
  crop: Schema.NullOr(
    Schema.Struct({
      src: Schema.String,
      width: Schema.Number,
      height: Schema.Number,
      ring: opt(
        Schema.Struct({
          x: Schema.Number,
          y: Schema.Number,
          width: Schema.Number,
          height: Schema.Number
        })
      )
    })
  )
})
export type TargetSeen = typeof TargetSeenSchema.Type
export const decodeTargetSeen = Schema.decodeUnknownOption(TargetSeenSchema)

export const targetLabel = (
  described: string | undefined
): { readonly role: string; readonly name: string } | undefined => {
  if (described === undefined) return undefined
  const space = described.indexOf(" ")
  const role = space < 0 ? described : described.slice(0, space)
  const parsed = space < 0 ? undefined : parseJsonTextOrUndefined(described.slice(space + 1))
  return { role, name: typeof parsed === "string" ? parsed.trim() : "" }
}

const SIMPLE_ACT_VERB: Readonly<Record<string, string>> = {
  click: "Click",
  dblclick: "Double-click",
  hover: "Point at",
  focus: "Focus",
  select: "Choose in",
  check: "Tick",
  uncheck: "Untick"
}

export const actApprovalTitle = (
  input: StepLike,
  label: { readonly role: string; readonly name: string } | undefined
): string => {
  const name = label?.name || input.target?.name || input.target?.value || ""
  const unnamed = label === undefined ? "this" : `this ${label.role}`
  const what = name.length > 0 ? quoted(name, 80) : unnamed
  if (input.action === BROWSER_ACT_ACTION.fill || input.action === BROWSER_ACT_ACTION.type)
    return name.length > 0 ? `Type into ${what}?` : "Type into this field?"
  if (input.action === BROWSER_ACT_ACTION.press) return `Press ${input.value ?? "a key"}?`
  if (input.action === BROWSER_ACT_ACTION.scroll) return `Scroll ${input.direction ?? "down"}?`
  return `${SIMPLE_ACT_VERB[input.action] ?? input.action} ${what}?`
}

const stepEntryCount = (input: StepLike): number => {
  if (input.action === BROWSER_ACT_ACTION.press) return 0
  return input.values !== undefined && input.values.length > 0
    ? input.values.length
    : Number(input.value !== undefined && input.value.length > 0)
}

const withheldNoticeForCount = (entries: number) => {
  if (entries === 0) return undefined
  return {
    label: "Text to enter",
    text:
      entries === 1
        ? "Withheld: a typed value can be a password. Check the field in the browser tab before you allow this."
        : `Withheld: ${entries} typed values, which can include passwords. Check the fields in the browser tab before you allow this.`
  }
}

export const withheldTextNotice = (
  input: StepLike
): { readonly label: string; readonly text: string } | undefined =>
  withheldNoticeForCount(stepEntryCount(input))

const stepsWithheldTextNotice = (steps: ReadonlyArray<StepInput>) =>
  withheldNoticeForCount(steps.reduce((total, step) => total + stepEntryCount(step), 0))

const stepApprovalSummary = (
  step: StepInput,
  label: { readonly role: string; readonly name: string } | undefined
): string => actApprovalTitle(step, label).replace(/\?$/u, "")

const primaryStepOf = (steps: ReadonlyArray<StepInput>): StepInput | undefined =>
  steps.findLast(
    (step) => actImpact(step).kind === CALL_IMPACT.outward && step.target !== undefined
  ) ?? steps.find((step) => step.target !== undefined)

export const toBrowserTarget = (target: StepLike["target"]): BrowserStepItem["target"] =>
  target === undefined
    ? undefined
    : {
        ...(target.node_ref === undefined ? {} : { nodeRef: target.node_ref }),
        ...(target.kind === undefined ? {} : { kind: target.kind }),
        ...(target.value === undefined ? {} : { value: target.value }),
        ...(target.name === undefined ? {} : { name: target.name }),
        exact: target.exact ?? false
      }

const toStepItem = (step: StepInput): BrowserStepItem => {
  const target = toBrowserTarget(step.target)
  return {
    action: step.action,
    ...(target === undefined ? {} : { target }),
    ...(step.value === undefined ? {} : { value: step.value }),
    ...(step.values === undefined ? {} : { values: step.values }),
    ...(step.direction === undefined ? {} : { direction: step.direction }),
    ...(step.amount === undefined ? {} : { amount: step.amount })
  }
}

const stepsSummaryOutput = (
  output: BrowserOutput,
  totalSteps: number
): { readonly output: BrowserOutput; readonly stopped: boolean } => {
  const outcome = Option.getOrUndefined(decodeStepsOutcome(output.data))
  const outcomeUnknown =
    outcome?.stopped_reason === "outcome_unknown" || outcome?.outcome_unknown === true
  if (outcome?.stopped_reason === undefined && !outcomeUnknown) return { output, stopped: false }
  const total = outcome?.total_steps ?? totalSteps
  const stepLabel = outcome?.failed_step === undefined ? "A step" : `Step ${outcome.failed_step}`
  const unknownWarning = outcomeUnknown
    ? `${stepLabel} was dispatched with an unknown outcome. Do not repeat it blindly: inspect the page first before deciding whether to continue.`
    : undefined
  const parts = [
    outcome?.completed_steps === undefined
      ? undefined
      : `Completed ${outcome.completed_steps} of ${total} steps.`,
    outcome?.stopped_reason === undefined ? undefined : `Stopped: ${outcome.stopped_reason}.`,
    outcome?.failed_step === undefined ? undefined : `Step ${outcome.failed_step} stopped.`,
    outcome?.failed_error === undefined ? undefined : outcome.failed_error,
    unknownWarning
  ].filter((part): part is string => part !== undefined)
  const needsDetails =
    (unknownWarning !== undefined && !output.result.includes("Do not repeat it blindly")) ||
    (outcome?.stopped_reason !== undefined && !output.result.includes(outcome.stopped_reason)) ||
    (outcome?.failed_error !== undefined && !output.result.includes(outcome.failed_error))
  const result = needsDetails ? `${output.result}\n${parts.join(" ")}` : output.result
  return {
    stopped: true,
    output: {
      ...output,
      result,
      ...(outcomeUnknown ? { preview: OUTCOME_UNKNOWN_PREVIEW } : {}),
      ...(outcomeUnknown
        ? { data: { ...output.data, outcome_unknown: true, retryable: false } }
        : {})
    }
  }
}

export const approvalTarget = (
  input: Pick<StepLike, "target">,
  described: string | undefined,
  seen: TargetSeen | undefined
): { readonly ui_target?: JsonObject } => {
  const target = input.target
  if (target === undefined) return {}
  if (target.node_ref === undefined)
    return target.kind === undefined || target.value === undefined
      ? {}
      : uiTargetData({
          kind: "selector",
          by: target.kind,
          value: target.value,
          name: target.name ?? null
        })
  return uiTargetData(
    resolveRef({
      ref: target.node_ref,
      label: described,
      near: seen?.context ?? undefined,
      why: "it is not in this run's latest interactive snapshot of this tab"
    })
  )
}

export const mayNavigate = (input: Pick<StepLike, "action" | "value">): boolean =>
  input.action === BROWSER_ACT_ACTION.click ||
  input.action === BROWSER_ACT_ACTION.dblclick ||
  input.action === BROWSER_ACT_ACTION.select ||
  (input.action === BROWSER_ACT_ACTION.press && /enter$/iu.test(input.value ?? ""))

export const makeBrowserStepsTool = (
  browser: BrowserClient["Service"],
  procedures: BrowserProcedures["Service"]
): ServerTool =>
  defineServerTool({
    name: BROWSER_TOOL.steps,
    summary: "Runs several actions in order on one browser page.",
    discovery: { group: "web_browser" },
    description:
      "Run 1 to 20 browser actions in order on one page in a single call, authorized by the latest interactive snapshot of that tab. Prefer this over separate browser_act calls when doing two or more actions on one page (such as filling fields, ticking boxes, and clicking a button). Stops immediately if the page navigates, a target detaches, or a step fails, and returns a fresh interactive snapshot with the new Snapshot ref so you can continue right away. Does not accept secret; use browser_act with secret for a saved password, and vault_checkout for a saved card.",
    parameters: Schema.toStandardSchemaV1(StepsParametersSchema),
    impact: stepsImpact,
    site: (input) => input.origin,
    metadata: browserWriteMeta({
      display_name: "Use browser",
      approval_preview: "Perform these browser actions.",
      default_approval: "ask",
      refuse_unattended: true,
      idempotent: false
    }),
    approvalPrompt: async (input: StepsInput, ctx) => {
      const state = ctx.run.browserObservations
      const summaries = input.steps.map((step) => {
        const nodeRef = step.target?.node_ref
        const described = nodeRef === undefined ? undefined : state.describe(input.tab_ref, nodeRef)
        return stepApprovalSummary(step, targetLabel(described))
      })
      const primary = primaryStepOf(input.steps)
      const primaryNodeRef = primary?.target?.node_ref
      const primaryDescribed =
        primaryNodeRef === undefined ? undefined : state.describe(input.tab_ref, primaryNodeRef)
      const [only] = input.steps
      const title =
        input.steps.length === 1 && only !== undefined
          ? actApprovalTitle(only, targetLabel(primaryDescribed))
          : `Run ${input.steps.length} browser actions?`
      return {
        presentation: approvalPresentation({
          title,
          subject: new URL(input.origin).host,
          fields: [input.steps.length > 1 && ["Actions", summaries.join("; ")]],
          body: stepsWithheldTextNotice(input.steps)
        }),
        data: {
          tab_ref: input.tab_ref,
          profile_ref: input.profile_ref,
          origin: input.origin,
          step_count: input.steps.length,
          actions: input.steps.map((step) => step.action),
          summaries,
          expected_revision: claimObservedRevision(
            state,
            input.tab_ref,
            input.snapshot_ref,
            ctx.toolCallId
          ),
          ...(primary === undefined ? {} : approvalTarget(primary, primaryDescribed, undefined))
        }
      }
    },
    enrichApprovalCard: async (input: StepsInput, ctx, prompt) => {
      const primary = primaryStepOf(input.steps)
      const nodeRef = primary?.target?.node_ref
      if (primary === undefined || nodeRef === undefined) return prompt
      const expectedRevision = isStepsApproval(prompt.data)
        ? prompt.data.expected_revision
        : undefined
      const seen = await runBrowserForRun(
        browser,
        ctx,
        {
          type: "target",
          tabRef: input.tab_ref,
          nodeRef,
          ...(expectedRevision === undefined ? {} : { expectedRevision })
        },
        ctx.signal
      ).then(
        (output) => Option.getOrUndefined(decodeTargetSeen(output.data)),
        () => undefined
      )
      if (seen === undefined) return prompt
      const crop = seen.crop ?? undefined
      const near = seen.context ?? undefined
      const carded = splitUiTarget(prompt.data).target
      const described = carded?.kind === UI_TARGET.element ? carded.label : undefined
      const rawSummaries = prompt.data?.["summaries"]
      const summaries = Array.isArray(rawSummaries)
        ? rawSummaries.filter((item): item is string => typeof item === "string")
        : []
      const [only] = input.steps
      const title =
        input.steps.length === 1 && only !== undefined
          ? actApprovalTitle(only, targetLabel(described))
          : `Run ${input.steps.length} browser actions?`
      return {
        ...prompt,
        presentation: approvalPresentation({
          title,
          subject: new URL(input.origin).host,
          fields: [
            input.steps.length > 1 && summaries.length > 0 && ["Actions", summaries.join("; ")],
            crop === undefined && near !== undefined && ["On the page", near]
          ],
          body: stepsWithheldTextNotice(input.steps),
          image: crop
        }),
        data: {
          ...prompt.data,
          ...approvalTarget(primary, described, seen)
        }
      }
    },
    execute: async (input, ctx, effects) => {
      const approved = ctx.approval?.data
      const approvedRevision =
        isStepsApproval(approved) &&
        approved.tab_ref === input.tab_ref &&
        approved.profile_ref === input.profile_ref &&
        approved.origin === input.origin &&
        approved.step_count === input.steps.length &&
        approved.actions.length === input.steps.length &&
        approved.actions.every((action, index) => action === input.steps[index]?.action)
          ? approved.expected_revision
          : undefined
      const expectedRevision =
        ctx.approval === undefined
          ? claimObservedRevision(
              ctx.run.browserObservations,
              input.tab_ref,
              input.snapshot_ref,
              ctx.toolCallId
            )
          : requireObservedRevision(approvedRevision)
      const navigates = input.steps.some(mayNavigate)
      const after = afterSnapshotForAction(ctx, {
        tabRef: input.tab_ref,
        after: input.snapshot,
        navigates
      })
      const learning = await learningOption(procedures)
      const stepped = await runBrowserForRun(
        browser,
        ctx,
        {
          type: "steps",
          tabRef: input.tab_ref,
          profileRef: input.profile_ref,
          origin: input.origin,
          expectedRevision,
          steps: input.steps.map(toStepItem),
          ...(after === undefined ? {} : { after }),
          ...learning
        },
        ctx.signal,
        { effects }
      )
      const summary = stepsSummaryOutput(stepped, input.steps.length)
      const withAfter = await withPageAfter(browser, ctx, summary.output, {
        tabRef: input.tab_ref,
        after:
          summary.stopped && summary.output.data?.["after_page"] !== undefined
            ? undefined
            : input.snapshot,
        navigates,
        captureLearning: learning.captureLearning
      }).catch((cause: unknown) => {
        if (ctx.signal.aborted) return summary.output
        throw cause
      })
      return browserOutput(withAfter)
    }
  })
