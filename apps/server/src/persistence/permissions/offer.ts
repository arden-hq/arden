import { ApprovalModeSchema } from "@arden-hq/protocol/effect/permissions"
import {
  PERMISSION_PATH_ACCESS,
  PERMISSION_RULE_DECISION,
  PERMISSION_RULE_LIST,
  PERMISSION_RULE_SUBJECT
} from "@arden-hq/protocol/permissions"
import { TOOL_APPROVAL_OVERRIDE } from "@arden-hq/protocol/tools"
import { Schema } from "effect"
import { CommandPolicyRuleSchema, type CommandPolicyRule } from "./command-policy.js"
import { RULE_REMOVAL, RuleSubjectSchema, type RuleList, type RuleSubject } from "./rules.js"

const S = Schema
const str = (max: number) => S.String.check(S.isMinLength(1), S.isMaxLength(max))
const Decision = S.Literals(Object.values(PERMISSION_RULE_DECISION))

export const OfferChoiceSchema = S.Struct({
  id: S.Literals(["chat", "space", "automation", "system", "everywhere"] as const),
  principal: S.NullOr(S.String),
  label: S.String,
  detail: S.String
})
export type OfferChoice = typeof OfferChoiceSchema.Type

export const PERMISSION_CHANGE = {
  tool: "tool",
  site: "site",
  connector: "connector",
  mode: "mode",
  command: "command",
  words: "words",
  path: "path",
  rule: "rule"
} as const
const C = PERMISSION_CHANGE

export const PermissionChangeSchema = S.Union([
  S.Struct({
    kind: S.Literal(C.tool),
    tool: str(256),
    decision: S.Literals(Object.values(TOOL_APPROVAL_OVERRIDE))
  }),
  S.Struct({ kind: S.Literal(C.site), tool: str(256), origin: str(512) }),
  S.Struct({ kind: S.Literal(C.connector), server: str(256) }),
  S.Struct({ kind: S.Literal(C.mode), mode: ApprovalModeSchema }),
  S.Struct({
    kind: S.Literal(C.command),
    rules: S.Array(CommandPolicyRuleSchema).check(S.isMinLength(1), S.isMaxLength(16))
  }),
  S.Struct({
    kind: S.Literal(C.words),
    text: str(2000),
    decision: Decision,
    rules: S.optionalKey(
      S.Array(S.Struct({ subject: RuleSubjectSchema, decision: Decision })).check(S.isMaxLength(16))
    )
  }),
  S.Struct({
    kind: S.Literal(C.path),
    path: str(1000),
    access: S.Literals(Object.values(PERMISSION_PATH_ACCESS)),
    decision: S.Literals([PERMISSION_RULE_DECISION.allow, PERMISSION_RULE_DECISION.never])
  }),
  S.Struct({
    kind: S.Literal(C.rule),
    ruleId: S.NonEmptyString,
    decision: S.Literals([...Object.values(PERMISSION_RULE_DECISION), RULE_REMOVAL])
  })
])
export type PermissionChange = typeof PermissionChangeSchema.Type

export const changeJson = (c: PermissionChange): string => {
  switch (c.kind) {
    case C.tool:
      return JSON.stringify({ kind: c.kind, tool: c.tool, decision: c.decision })
    case C.site:
      return JSON.stringify({ kind: c.kind, tool: c.tool, origin: c.origin })
    case C.connector:
      return JSON.stringify({ kind: c.kind, server: c.server })
    case C.mode:
      return JSON.stringify({ kind: c.kind, mode: c.mode })
    case C.command:
      return JSON.stringify({
        kind: c.kind,
        rules: c.rules.map(({ executable_path, argument_prefix, display_prefix }) => ({
          executable_path,
          argument_prefix,
          display_prefix
        }))
      })
    case C.words:
      return JSON.stringify({ kind: c.kind, text: c.text, decision: c.decision, rules: c.rules })
    case C.rule:
      return JSON.stringify({ kind: c.kind, ruleId: c.ruleId, decision: c.decision })
    case C.path:
      return JSON.stringify({ kind: c.kind, path: c.path, access: c.access, decision: c.decision })
  }
}

export const commandSubjects = (
  rules: ReadonlyArray<CommandPolicyRule>
): ReadonlyArray<RuleSubject> =>
  rules.map((r) => ({
    kind: PERMISSION_RULE_SUBJECT.command,
    executable: r.executable_path,
    argumentPrefix: r.argument_prefix
  }))

export const allowSubjects = (
  c: PermissionChange,
  server: string | null
): ReadonlyArray<RuleSubject> | undefined => {
  switch (c.kind) {
    case C.tool:
      return c.decision === TOOL_APPROVAL_OVERRIDE.approve
        ? [{ kind: PERMISSION_RULE_SUBJECT.tool, tool: c.tool, server }]
        : undefined
    case C.site:
      return [{ kind: PERMISSION_RULE_SUBJECT.site, tool: c.tool, origin: c.origin }]
    case C.connector:
      return [{ kind: PERMISSION_RULE_SUBJECT.connector, server: c.server }]
    case C.command:
      return commandSubjects(c.rules)
    case C.path:
      return c.decision === PERMISSION_RULE_DECISION.allow
        ? [{ kind: PERMISSION_RULE_SUBJECT.path, path: c.path, access: c.access }]
        : undefined
    case C.mode:
    case C.words:
    case C.rule:
      return undefined
  }
}

export const offerChoiceList = (choice: OfferChoice): RuleList | undefined => {
  switch (choice.id) {
    case "everywhere":
      return { kind: PERMISSION_RULE_LIST.global }
    case "system":
      return { kind: PERMISSION_RULE_LIST.system }
    case "space":
      return choice.principal?.startsWith("space:") === true
        ? { kind: PERMISSION_RULE_LIST.space, spaceId: choice.principal.slice(6) }
        : undefined
    case "chat":
    case "automation":
      return undefined
  }
}

export const OFFER_SOURCE = { message: "message", approvals: "approvals" } as const
export type OfferSource =
  | { readonly kind: typeof OFFER_SOURCE.message }
  | { readonly kind: typeof OFFER_SOURCE.approvals }
export interface PermissionOfferRecord {
  readonly change: PermissionChange
  readonly serverName: string | null
  readonly source: OfferSource
  readonly choices: ReadonlyArray<OfferChoice>
}
export interface OfferHolders {
  readonly shared: {
    readonly kind: "space"
    readonly principal: string
    readonly name: string
  } | null
}
export const OFFER_HISTORY = {
  none: "none",
  open: "open",
  declined: "declined",
  saved: "saved"
} as const
export interface OfferHistory {
  readonly approvals: number
  readonly helperLowRiskAllows?: number
  readonly offer: (typeof OFFER_HISTORY)[keyof typeof OFFER_HISTORY]
}
