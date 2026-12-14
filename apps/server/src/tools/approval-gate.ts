import {
  PauseRequested,
  TOOL_APPROVAL_DECISION,
  ToolExecutionError,
  type ToolApprovalContext,
  type ToolApprovalGate,
  type ToolApprovalPrompt,
  type ToolResult
} from "@arden-hq/loop"
import {
  EDITABLE_KIND,
  TOOL_APPROVAL_ALTERNATIVE,
  type ChatApprovalMode
} from "@arden-hq/protocol/chat"
import { isRecord, sameJson } from "@arden-hq/std/json"
import { Option, Schema } from "effect"
import { linkedMailApproval, type LinkedMailApproval } from "./mail-access.js"
import { RuleSavedInSchema, type RuleSavedIn } from "@arden-hq/protocol/effect/runs"
import { homedir } from "node:os"
import {
  APPROVAL_REVIEW_ASK,
  APPROVAL_REVIEW_VERDICT,
  type ApprovalReview,
  type ApprovalReviewAsk,
  type ApprovalReviewVerdict
} from "./approval-review.js"
import { RUN_CAPABILITY } from "../execution/policy.js"
import { isNonAskingSystemActor } from "./tool-scopes.js"
import { TOOL_APPROVAL_OVERRIDE } from "@arden-hq/protocol/tools"
import { OUTWARD_CATEGORY } from "../execution/review.js"
import {
  ALLOW_BY,
  ASK_DELIVERY,
  ASK_REASON,
  VERDICT,
  decide,
  waivesRequirement,
  type CallFacts,
  type DenyRule
} from "../execution/decide.js"
import { APPROVAL_MODE } from "@arden-hq/protocol/permissions"
import { isRefusal, refusalError, withBreaker } from "./refusal.js"
import { cardGrantSubject, commandFacts, toolFacts } from "./approval-decision.js"
import { TOOL_GRANT, toolGrantData } from "../persistence/permissions/tool-grant.js"
import { toolRule, type LiveRead } from "./approval-policy.js"
import { wordsRules } from "../execution/rules.js"
import type { RuleSubject } from "../persistence/permissions/rules.js"
import { COMMAND_TOOL } from "../persistence/permissions/command-policy.js"
import { withHelperRule } from "./shell-policy.js"
import {
  approvalCardEnricherOf,
  draftToolOf,
  impactOf,
  shellCommandOf,
  siteOf,
  summaryOf,
  type ServerToolMetadataInput
} from "./define.js"
import { CALL_IMPACT, defaultImpact } from "../execution/impact.js"
import { NOT_RUN_HOST } from "../persistence/tools/mutation-receipt.js"
import { taskDirectionReview } from "../persistence/work/task-direction.js"
import { ObservationSnapshotSchema, type ServerRunContext } from "./run-context.js"

type DeferOutcome = "published" | "needs_review" | "failed"
type PlannedState = "current" | "needs_review"

type ApprovalFact =
  | {
      readonly by: "user"
      readonly decision: "approved"
      readonly saved_rule?: true
      readonly saved_in?: RuleSavedIn
      readonly edited?: true
    }
  | { readonly by: "mode"; readonly decision: "approved"; readonly mode: "safe" | "allow" }
  | { readonly by: "helper"; readonly decision: "approved"; readonly reason: string }

export interface ApprovalGatePolicy {
  readonly live: (run: ServerRunContext) => Promise<LiveRead>
  readonly reach: (input: {
    readonly run: ServerRunContext
    readonly name: string
    readonly live: LiveRead
  }) => Pick<CallFacts, "available" | "unattended_scope">
  readonly defer: (input: {
    readonly run: ServerRunContext
    readonly toolCallId: string
    readonly name: string
    readonly args: unknown
    readonly changesState: boolean
    readonly prompt: ToolApprovalPrompt
  }) => Promise<DeferOutcome>
  readonly offer: (input: {
    readonly run: ServerRunContext
    readonly toolCallId: string
    readonly name: string
    readonly site: string | undefined
  }) => Promise<void>
  readonly refusals: (input: {
    readonly run: ServerRunContext
    readonly name: string
  }) => Promise<number>
  readonly planned: (call: {
    readonly runId: string
    readonly toolCallId: string
  }) => Promise<PlannedState>
}

export const makeApprovalGate =
  (services: {
    readonly review: ApprovalReview
    readonly policy: ApprovalGatePolicy
  }): ToolApprovalGate<ServerRunContext, ServerToolMetadataInput> =>
  async (call, execute) => {
    const { definition, input } = call
    const draft = draftToolOf(definition)
    const saving = call.ctx.approval?.alternative === TOOL_APPROVAL_ALTERNATIVE.draft
    if (saving && (draft === undefined || call.ctx.approval?.grantStanding === true))
      throw pausedRefusal("This call cannot be saved as a draft.", "No draft")
    const name = saving && draft !== undefined ? draft : definition.name
    const live = await services.policy.live(call.ctx.run)
    const mode = live.mode
    const ctx = withAdoptedReads({
      ...call.ctx,
      run: { ...call.ctx.run, approvalMode: mode }
    })
    const refused = async (cause: unknown): Promise<never> => {
      if (!isRefusal(cause)) throw cause
      throw withBreaker(cause, await services.policy.refusals({ run: ctx.run, name }))
    }
    const forced = definition.metadata.always_ask === true
    const shell = shellCommandOf(definition)
    const command = await commandFacts(
      shell === undefined ? undefined : await shell(input, ctx).catch(refused),
      homedir(),
      {
        checkReadsOnly:
          mode === APPROVAL_MODE.readOnly && definition.metadata.read_only_mode === "self_gated"
      }
    )
    const requirement = definition.approvalRequirement
    let required: ToolApprovalPrompt | undefined
    const site = siteOf(definition)?.(input)
    const operation = { ...definition, name }
    const rule = toolRule(live, operation, site)
    const facts = toolFacts(operation)
    const impact = impactOf(definition)?.(input, ctx) ?? defaultImpact(facts)
    let linked: LinkedMailApproval | undefined
    const evaluate = (current: LiveRead, target: string) =>
      decide(
        ctx.run.authority,
        {
          state: current.state,
          mode: current.mode,
          rule: toolRule(current, { name: target, metadata: definition.metadata }, site)
        },
        {
          tool: { ...facts, name: target },
          ...services.policy.reach({ run: ctx.run, name: target, live: current }),
          ...command,
          target: undefined,
          requirement: required !== undefined || linked?.reviewer !== undefined,
          user_only:
            linked?.reviewer === "user" || (required !== undefined && userOnlyCard(required)),
          impact,
          approved: ctx.approval !== undefined
        }
      )
    const checked = async (current: LiveRead) => {
      const result = evaluate(current, name)
      if (result.kind !== VERDICT.deny) return result
      return refused(
        refusalError({
          what: `${name} is not allowed in this run: ${DENY_REASON[result.rule]}`,
          rule: result.rule,
          instead: result.instead
        })
      )
    }
    const initial = await checked(live)
    if (draft !== undefined || name === "email_draft")
      linked = await linkedMailApproval(ctx.run, input, name === "email_draft" ? "save" : "send")
    const revalidateAction = async (): Promise<void> => {
      ctx.signal.throwIfAborted()
      const latest = await services.policy.live(ctx.run)
      if (!sameJson(latest, live)) {
        await checked(latest)
        throw pausedRefusal(
          "Your permissions changed. Review this action again.",
          "Permissions changed"
        )
      }
      ctx.signal.throwIfAborted()
    }
    const guarded = { ...ctx, run: { ...ctx.run, revalidateAction } }
    if (requirement !== undefined && !waivesRequirement(mode, definition.metadata)) {
      required = await Promise.resolve()
        .then(() => requirement(input, guarded))
        .catch(refused)
    }
    const decision =
      required === undefined && linked?.reviewer === undefined ? initial : await checked(live)
    if (decision.kind === VERDICT.ask) {
      if (
        definition.metadata.changes_state &&
        ctx.approval === undefined &&
        (await services.policy.planned({ runId: ctx.run.runId, toolCallId: ctx.toolCallId })) ===
          "needs_review"
      )
        throw taskDirectionReview()
      const prompt =
        required ??
        (definition.approvalPrompt === undefined
          ? {
              preview:
                definition.metadata.approval_preview ??
                summaryOf(definition) ??
                definition.description
            }
          : await definition.approvalPrompt(input, guarded))
      const review = decision.presentation.helper
        ? await services
            .review({
              name: definition.name,
              description: definition.description,
              args: input,
              category:
                impact.kind === CALL_IMPACT.outward ? impact.category : OUTWARD_CATEGORY.unknown,
              prompt,
              run: ctx.run,
              toolCallId: ctx.toolCallId,
              rung: decision.reason,
              changesState: definition.metadata.changes_state,
              ownerRules: wordsRules(live.rules),
              messages: ctx.messages,
              signal: ctx.signal
            })
            .catch((): ApprovalReviewVerdict => ({
              verdict: APPROVAL_REVIEW_VERDICT.ask,
              why: { kind: APPROVAL_REVIEW_ASK.failed }
            }))
        : undefined
      const latest = review === undefined ? live : await services.policy.live(ctx.run)
      const changed = !sameJson(latest, live)
      if (changed) await checked(latest)
      if (review?.verdict !== APPROVAL_REVIEW_VERDICT.allow || changed) {
        if (
          ctx.run.policy.capabilities.includes(RUN_CAPABILITY.prep) ||
          isNonAskingSystemActor(ctx.run.authority.actor)
        )
          throw pausedRefusal(
            `${definition.name} requires user approval, which is not allowed in silent background runs. Skip this step and do not ask the user.`,
            "Not allowed in background run"
          )
        if (decision.presentation.delivery === ASK_DELIVERY.refuse) throw liveStateRefusal()
        const enrich = required === undefined ? approvalCardEnricherOf(definition) : undefined
        const enriched = enrich === undefined ? prompt : await enrich(input, ctx, prompt)
        const cardPrompt =
          draft !== undefined &&
          (linked?.canSave === false || evaluate(latest, draft).kind === VERDICT.deny)
            ? withoutDraft(enriched)
            : enriched
        const note = changed
          ? "Your permissions changed. Review this action again."
          : cardNote(
              decision.reason,
              review?.verdict === APPROVAL_REVIEW_VERDICT.ask ? review.why : undefined
            )
        const noted = note === undefined ? cardPrompt : withWhy(cardPrompt, note)
        const rule =
          !changed &&
          review?.verdict === APPROVAL_REVIEW_VERDICT.ask &&
          review.why.kind === APPROVAL_REVIEW_ASK.judged
            ? review.why.rule
            : undefined
        const card = withToolGrant(
          withRunReads(
            definition.name === COMMAND_TOOL && rule !== undefined
              ? withHelperRule(noted, rule)
              : noted,
            ctx.run
          ),
          decision.presentation.delivery === ASK_DELIVERY.pause && !changed
            ? cardGrantSubject({ reason: decision.reason, definition, site })
            : undefined
        )
        if (decision.presentation.delivery === ASK_DELIVERY.chat) {
          const kept = await services.policy
            .defer({
              run: ctx.run,
              toolCallId: ctx.toolCallId,
              name: definition.name,
              args: input,
              changesState: definition.metadata.changes_state,
              prompt: card
            })
            .then(
              (outcome) => outcome,
              () => "failed" as const
            )
          if (kept === "needs_review") throw taskDirectionReview()
          throw kept === "published" ? waitsInChat() : unattendedRefusal()
        }
        const pauseCard =
          definition.metadata.refuse_unattended === true
            ? { ...card, data: { ...card.data, refuse_unattended: true } }
            : card
        throw new PauseRequested("approval", pauseCard.preview, pauseCard)
      }
      ctx.signal.throwIfAborted()
      const result = await execute({ ...guarded, approval: helperApproval(prompt) }).catch(refused)
      if (site !== undefined && review.lowRisk === true)
        await services.policy
          .offer({
            run: ctx.run,
            toolCallId: ctx.toolCallId,
            name: definition.name,
            site
          })
          .catch(() => undefined)
      return withApprovalFact(result, { by: "helper", decision: "approved", reason: review.reason })
    }
    ctx.signal.throwIfAborted()
    if (definition.metadata.changes_state && (requirement !== undefined || shell !== undefined))
      await revalidateAction()
    const result = await execute(guarded).catch(refused)
    if (
      decision.kind === VERDICT.allow &&
      decision.by === ALLOW_BY.user &&
      !saving &&
      !forced &&
      impact.kind !== CALL_IMPACT.locked
    )
      await services.policy
        .offer({
          run: ctx.run,
          toolCallId: ctx.toolCallId,
          name: definition.name,
          site
        })
        .catch(() => undefined)
    const wouldAsk =
      impact.kind !== CALL_IMPACT.inert &&
      (required !== undefined ||
        definition.approvalRequirement !== undefined ||
        rule === TOOL_APPROVAL_DECISION.ask ||
        forced ||
        definition.metadata.default_approval === TOOL_APPROVAL_OVERRIDE.ask)
    return withApprovalFact(result, approvalFact(ctx.approval, mode, wouldAsk))
  }

const DENY_REASON: Record<DenyRule, string> = {
  revoked: "this run no longer has authority",
  settling: "this run's Task is finished; say your closing reply",
  user_deny: "the user turned this tool off",
  floor: "the command could erase the whole machine, the home folder or a disk",
  reach: "it is outside what this run may use",
  boundary: "it reaches outside what this run owns",
  read_only: "this run is read-only"
}

const withoutDraft = (prompt: ToolApprovalPrompt): ToolApprovalPrompt => {
  const p = prompt.presentation
  if (!isRecord(p) || !isRecord(p.editable) || p.editable.kind !== EDITABLE_KIND.mailDraft)
    return prompt
  const { fields, arguments: args } = p.editable
  return {
    ...prompt,
    presentation: { ...p, editable: { kind: EDITABLE_KIND.arguments, fields, arguments: args } }
  }
}

const userOnlyCard = (prompt: ToolApprovalPrompt): boolean => prompt.data?.["reviewer"] === "user"

const UNATTENDED_REFUSAL =
  "This needs the user's approval, and no one can give it during this run, so it did not run. Skip this step, finish the rest of the work, and say in your report that it waits on the user's approval."

const pausedRefusal = (message: string, preview: string): ToolExecutionError =>
  new ToolExecutionError(message, { preview, retryable: false, host: NOT_RUN_HOST })

const waitsInChat = () =>
  pausedRefusal(
    "This needs the user's approval, so it did not run now. Its card waits for them in this run's chat, and approving it there runs this call then. Do not repeat it: finish the rest of the work, and say in your report that it waits on the user's approval.",
    "Waits on the user's approval"
  )

const liveStateRefusal = () =>
  pausedRefusal(
    "This needs the user's approval, and it acts on something that can change before they could give it (a running command, an open page or window), so it did not run and no card was kept. Skip this step, finish the rest of the work, and say in your report that this step must be done while the user is there to approve it.",
    "Not run: no one to approve it"
  )

const unattendedRefusal = () => pausedRefusal(UNATTENDED_REFUSAL, "Waits on the user's approval")

const cardNote = (reason: string, why: ApprovalReviewAsk | undefined): string | undefined => {
  if (why !== undefined) return why.kind === APPROVAL_REVIEW_ASK.judged ? why.reason : undefined
  return reason === ASK_REASON.standing
    ? "Your automations always ask before they change directives, skills, automations or permissions."
    : undefined
}

const withWhy = (prompt: ToolApprovalPrompt, note: string): ToolApprovalPrompt =>
  typeof prompt.presentation === "object" && prompt.presentation !== null
    ? { ...prompt, presentation: { ...prompt.presentation, why: note } }
    : prompt

const RUN_READS = "run_reads"

const withRunReads = (prompt: ToolApprovalPrompt, run: ServerRunContext): ToolApprovalPrompt => ({
  ...prompt,
  data: { ...prompt.data, [RUN_READS]: run.observations.snapshot() }
})

const withToolGrant = (
  prompt: ToolApprovalPrompt,
  subject: RuleSubject | undefined
): ToolApprovalPrompt => {
  const { [TOOL_GRANT]: _own, ...data } = prompt.data ?? {}
  return { ...prompt, data: { ...data, ...(subject === undefined ? {} : toolGrantData(subject)) } }
}

const withAdoptedReads = <
  C extends { readonly run: ServerRunContext; readonly approval?: ToolApprovalContext }
>(
  ctx: C
): C => {
  if (ctx.approval?.data === undefined) return ctx
  const { data, ...approval } = ctx.approval
  const { [RUN_READS]: carried, [TOOL_GRANT]: _grant, ...own } = data
  const reads = Schema.decodeUnknownOption(ObservationSnapshotSchema)(carried)
  if (Option.isSome(reads)) ctx.run.observations.adopt(reads.value)
  return {
    ...ctx,
    approval: Object.keys(own).length === 0 ? approval : { ...approval, data: own }
  }
}

const helperApproval = (prompt: ToolApprovalPrompt): ToolApprovalContext => ({
  approved: true,
  reviewer: true,
  feedback: null,
  ...(prompt.data === undefined ? {} : { data: prompt.data })
})

const approvalFact = (
  approval: ToolApprovalContext | undefined,
  mode: ChatApprovalMode,
  wouldAsk: boolean
): ApprovalFact | undefined => {
  if (approval !== undefined) {
    return {
      by: "user",
      decision: "approved",
      ...(approval.grantStanding === true ? { saved_rule: true } : {}),
      ...Option.match(Schema.decodeUnknownOption(RuleSavedInSchema)(approval.data?.["saved_in"]), {
        onNone: () => ({}),
        onSome: (savedIn) => ({ saved_in: savedIn })
      }),
      ...(approval.edited === undefined ? {} : { edited: true })
    }
  }
  if (wouldAsk && (mode === APPROVAL_MODE.safe || mode === APPROVAL_MODE.allow))
    return { by: "mode", decision: "approved", mode }
  return undefined
}

const withApprovalFact = (
  result: Required<ToolResult>,
  fact: ApprovalFact | undefined
): Required<ToolResult> =>
  fact === undefined ? result : { ...result, data: { ...result.data, approval: fact } }
