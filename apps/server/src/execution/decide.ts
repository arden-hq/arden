import {
  APPROVAL_MODE,
  PERMISSION_RULE_DECISION,
  type ApprovalMode
} from "@arden-hq/protocol/permissions"
import {
  TOOL_ACTION,
  TOOL_APPROVAL_OVERRIDE,
  type ToolAction,
  type ToolDefaultApproval
} from "@arden-hq/protocol/tools"
import { SYSTEM_HANDLER } from "../persistence/automations/model.js"
import type { RuleDecision } from "../persistence/permissions/rules.js"
import {
  ACTOR,
  actsAsPerson,
  isUserAutomation,
  rootOf,
  type Actor,
  type RunAuthority
} from "./authority.js"
import { CALL_IMPACT, readsOnly, type CallImpact } from "./impact.js"
import { TOOL_EFFECT, type ToolEffect } from "./tool-effect.js"

export interface ToolFacts {
  readonly name: string
  readonly effect: ToolEffect
  readonly action: Exclude<ToolAction, typeof TOOL_ACTION.draft>
  readonly changes_state: boolean
  readonly read_only_mode: "self_gated" | undefined
  readonly default_approval: ToolDefaultApproval
  readonly always_ask: boolean
  readonly approval_bypass: boolean
  readonly refuse_unattended: boolean
  readonly per_call: boolean
  readonly standing: "always" | "requirement" | undefined
}

export interface CallFacts {
  readonly tool: ToolFacts
  readonly available: boolean
  readonly unattended_scope: boolean
  readonly floor: "destructive_command" | undefined
  readonly target: Target | undefined
  readonly requirement: boolean
  readonly user_only: boolean
  readonly impact: CallImpact
  readonly reads_only: boolean
  readonly approved: boolean
}

export interface LiveSettings {
  readonly state: "active" | "settling" | "revoked"
  readonly mode: ApprovalMode
  readonly rule: RuleDecision | undefined
}

export const CHAT_BROWSE_SCOPE = { space: "space", allSpaces: "all_spaces" } as const
type ChatBrowseScope = (typeof CHAT_BROWSE_SCOPE)[keyof typeof CHAT_BROWSE_SCOPE]

export type Target =
  | {
      readonly kind: "space_work"
      readonly requested_space_id: string | undefined
      readonly chat_space_id: string | undefined
      readonly op: "create" | "change"
    }
  | { readonly kind: "space_control" }
  | { readonly kind: "directives" }
  | { readonly kind: "memory_forget" }
  | { readonly kind: "chat_browse"; readonly scope: ChatBrowseScope }
  | {
      readonly kind: "chat"
      readonly verb: "message" | "change" | "open"
      readonly other_space: boolean
      readonly handed: boolean
    }

export const PATH = { tool: "tool", askUser: "ask_user", report: "report" } as const

export type Path =
  | { readonly kind: typeof PATH.tool; readonly name: string }
  | { readonly kind: typeof PATH.askUser }
  | { readonly kind: typeof PATH.report }

const ASK_USER: Path = { kind: PATH.askUser }
const REPORT: Path = { kind: PATH.report }

export type DenyRule =
  | "revoked"
  | "settling"
  | "user_deny"
  | "floor"
  | "reach"
  | "boundary"
  | "read_only"

export const ASK_REASON = {
  alwaysAsk: "always_ask",
  standing: "standing",
  boundary: "boundary",
  override: "override",
  requirement: "requirement",
  locked: "locked",
  default: "default"
} as const
export type AskReason = (typeof ASK_REASON)[keyof typeof ASK_REASON]

export const ASK_DELIVERY = { pause: "pause", chat: "chat", refuse: "refuse" } as const
type AskDelivery = (typeof ASK_DELIVERY)[keyof typeof ASK_DELIVERY]

export const ALLOW_BY = {
  rule: "rule",
  mode: "mode",
  grant: "grant",
  user: "user",
  default: "default"
} as const
type AllowBy = (typeof ALLOW_BY)[keyof typeof ALLOW_BY]

export const VERDICT = { allow: "allow", ask: "ask", deny: "deny" } as const
export type Verdict = (typeof VERDICT)[keyof typeof VERDICT]

export type Decision =
  | { readonly kind: typeof VERDICT.allow; readonly by: AllowBy }
  | {
      readonly kind: typeof VERDICT.ask
      readonly reason: AskReason
      readonly presentation: { readonly helper: boolean; readonly delivery: AskDelivery }
    }
  | {
      readonly kind: typeof VERDICT.deny
      readonly rule: DenyRule
      readonly instead: ReadonlyArray<Path>
    }

type Answer =
  | Exclude<Decision, { readonly kind: typeof VERDICT.ask }>
  | { readonly kind: typeof VERDICT.ask; readonly reason: AskReason; readonly helper: boolean }

const allow = (by: AllowBy): Answer => ({ kind: VERDICT.allow, by })
const ask = (reason: AskReason, helper: boolean): Answer => ({ kind: VERDICT.ask, reason, helper })
const deny = (
  rule: DenyRule,
  instead: ReadonlyArray<Path>
): Extract<Decision, { kind: typeof VERDICT.deny }> => ({ kind: VERDICT.deny, rule, instead })

export type ReadOnlyAccess = "full" | "limited" | "blocked"

export const readOnlyAccess = (tool: ToolFacts): ReadOnlyAccess => {
  if (tool.effect === TOOL_EFFECT.runRecord || readsOnly(tool)) return "full"
  return tool.read_only_mode === "self_gated" ? "limited" : "blocked"
}

const evaluate = (authority: RunAuthority, live: LiveSettings, call: CallFacts): Answer => {
  const runRecord = call.tool.effect === TOOL_EFFECT.runRecord
  const helper =
    live.mode === APPROVAL_MODE.safe &&
    live.rule !== PERMISSION_RULE_DECISION.ask &&
    !(call.requirement && call.user_only)
  if (live.state === "revoked") return deny("revoked", [])
  if (live.state === "settling" && !runRecord) return deny("settling", [])
  if (live.rule === PERMISSION_RULE_DECISION.never) return deny("user_deny", [ASK_USER])
  if (call.floor !== undefined) return deny("floor", [ASK_USER])
  if (!call.available) return deny("reach", refusalPath(authority.actor))
  const bounded = call.target === undefined ? undefined : boundary(authority, call.target)
  if (bounded?.kind === VERDICT.deny) return deny("boundary", bounded.instead)
  if (runRecord)
    return live.state === "active" && live.rule === PERMISSION_RULE_DECISION.ask
      ? ask("override", false)
      : allow("rule")
  if (live.mode === APPROVAL_MODE.readOnly) {
    const access = readOnlyAccess(call.tool)
    if (access === "blocked" || (access === "limited" && !call.reads_only))
      return deny("read_only", refusalPath(authority.actor))
  }
  if (call.tool.always_ask) return ask("always_ask", false)
  const standingChange =
    call.tool.standing === "always" || (call.tool.standing === "requirement" && call.requirement)
  if (isUserAutomation(authority.actor) && standingChange) return ask("standing", false)
  if (bounded?.kind === VERDICT.ask && !skipsCards(live.mode)) return ask("boundary", false)
  if (call.impact.kind === CALL_IMPACT.locked) return ask("locked", false)
  if (live.mode === APPROVAL_MODE.readOnly) {
    if (call.requirement) return ask("requirement", helper)
    return live.rule === PERMISSION_RULE_DECISION.ask ? ask("override", helper) : allow("rule")
  }
  if (call.requirement && !waivesRequirement(live.mode, call.tool))
    return ask("requirement", helper)
  if (live.rule === PERMISSION_RULE_DECISION.ask) return ask("override", helper)
  if (live.rule === PERMISSION_RULE_DECISION.allow) return allow("grant")
  if (live.mode === APPROVAL_MODE.allow) return allow("mode")
  if (call.unattended_scope) return allow("grant")
  if (
    call.impact.kind === CALL_IMPACT.inert ||
    (call.impact.kind === CALL_IMPACT.contained && live.mode === APPROVAL_MODE.safe)
  )
    return allow("mode")
  return call.tool.default_approval === TOOL_APPROVAL_OVERRIDE.ask
    ? ask("default", helper)
    : allow("default")
}

const delivery = (authority: RunAuthority, call: CallFacts): AskDelivery => {
  if (authority.unattended)
    return call.tool.refuse_unattended ? ASK_DELIVERY.refuse : ASK_DELIVERY.chat
  return authority.actor.kind === ACTOR.agent && !call.tool.refuse_unattended
    ? ASK_DELIVERY.chat
    : ASK_DELIVERY.pause
}

export const decide = (authority: RunAuthority, live: LiveSettings, call: CallFacts): Decision => {
  const answer = evaluate(authority, live, call)
  if (answer.kind !== VERDICT.ask) return answer
  if (call.approved) return { kind: VERDICT.allow, by: "user" }
  return {
    kind: VERDICT.ask,
    reason: answer.reason,
    presentation: { helper: answer.helper, delivery: delivery(authority, call) }
  }
}

export const skipsCards = (mode: ApprovalMode): boolean => mode === APPROVAL_MODE.allow

export const waivesRequirement = (
  mode: ApprovalMode,
  tool: { readonly approval_bypass?: boolean; readonly always_ask?: boolean }
): boolean => skipsCards(mode) && tool.approval_bypass === true && tool.always_ask !== true

export const PERSON_CARD = { ask: "ask", neverAsk: "never_ask", readOnly: "read_only" } as const
type PersonCardOutcome = (typeof PERSON_CARD)[keyof typeof PERSON_CARD]

export const personCard = (mode: ApprovalMode): PersonCardOutcome => {
  if (mode === APPROVAL_MODE.readOnly) return PERSON_CARD.readOnly
  return skipsCards(mode) ? PERSON_CARD.neverAsk : PERSON_CARD.ask
}

export const boundaryReach = (
  authority: RunAuthority,
  target: Target,
  input: { readonly mode: ApprovalMode; readonly approved: boolean }
): Verdict => {
  const verdict = boundary(authority, target)
  if (verdict.kind !== VERDICT.ask) return verdict.kind
  return input.approved || skipsCards(input.mode) ? VERDICT.allow : VERDICT.ask
}

export const refusalPath = (actor: Actor): ReadonlyArray<Path> => {
  switch (actor.kind) {
    case ACTOR.person:
      return [ASK_USER]
    case ACTOR.agent:
    case ACTOR.unrecorded:
      return [REPORT]
    case ACTOR.automation:
      return [ASK_USER, REPORT]
    case ACTOR.taskWorker:
      return [{ kind: PATH.tool, name: "task_comment" }, ASK_USER, REPORT]
  }
}

export const WORK_REACH = { full: "full", job: "job", delegate: "delegate" } as const
type WorkReach = (typeof WORK_REACH)[keyof typeof WORK_REACH]

export type BoundaryVerdict =
  | { readonly kind: typeof VERDICT.allow; readonly reach: WorkReach | undefined }
  | { readonly kind: typeof VERDICT.ask }
  | { readonly kind: typeof VERDICT.deny; readonly instead: ReadonlyArray<Path> }

const ALLOW: BoundaryVerdict = { kind: VERDICT.allow, reach: undefined }
const deniedTo = (instead: ReadonlyArray<Path>): BoundaryVerdict => ({
  kind: VERDICT.deny,
  instead
})

export const boundary = (authority: RunAuthority, target: Target): BoundaryVerdict => {
  switch (target.kind) {
    case "space_work": {
      if (actsAsPerson(authority.actor)) return { kind: VERDICT.allow, reach: WORK_REACH.full }
      if (rootOf(authority.actor) === ACTOR.unrecorded) return deniedTo([REPORT])
      if (target.op === "create") return deniedTo(refusalPath(authority.actor))
      const own = authority.owns.space_id ?? target.chat_space_id
      const otherSpace =
        target.requested_space_id !== undefined &&
        own !== undefined &&
        target.requested_space_id !== own
      if (rootOf(authority.actor) === ACTOR.person) {
        return otherSpace ? deniedTo([REPORT]) : { kind: VERDICT.allow, reach: WORK_REACH.delegate }
      }
      if (otherSpace && target.op === "change") return deniedTo(refusalPath(authority.actor))
      return { kind: VERDICT.allow, reach: WORK_REACH.job }
    }
    case "space_control":
    case "directives":
    case "memory_forget":
      return actsAsPerson(authority.actor) ? ALLOW : deniedTo([ASK_USER])
    case "chat_browse":
      return actsAsPerson(authority.actor) ||
        target.scope === CHAT_BROWSE_SCOPE.space ||
        (authority.actor.kind === ACTOR.automation &&
          authority.actor.handler === SYSTEM_HANDLER.checkIn)
        ? ALLOW
        : deniedTo([{ kind: PATH.tool, name: "session_read" }])
    case "chat": {
      if (!target.other_space) return ALLOW
      if (isUserAutomation(authority.actor) && target.verb !== "open") return ALLOW
      if (authority.actor.kind === ACTOR.person && target.verb === "message") {
        return target.handed ? ALLOW : { kind: VERDICT.ask }
      }
      if (authority.actor.kind === ACTOR.person && target.verb === "open") return ALLOW
      return deniedTo(refusalPath(authority.actor))
    }
  }
}
