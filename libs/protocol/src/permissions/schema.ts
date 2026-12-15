import { Schema } from "effect"
import { AutomationToolScopeSchema } from "../automations/schema.js"
import { nonRelativePathSegment } from "../common/routes.js"
import { withExtras } from "../common/schema.js"
import { SpaceApprovalModeSchema } from "../spaces/schema.js"
import { APPROVAL_MODE, type ApprovalMode } from "./modes.js"

export const COMMAND_SANDBOX_STATUS = {
  notLinux: "not_linux",
  ready: "ready",
  missing: "missing",
  noNamespaces: "no_namespaces",
  failed: "failed"
} as const
export type CommandSandboxStatus =
  (typeof COMMAND_SANDBOX_STATUS)[keyof typeof COMMAND_SANDBOX_STATUS]
export const LOCKED_CATEGORIES = ["move_money", "passwords", "delete_account"] as const
export type LockedCategory = (typeof LOCKED_CATEGORIES)[number]
export const PERMISSION_RULE_DECISION = { allow: "allow", ask: "ask", never: "never" } as const
export const PERMISSION_RULE_LIST = {
  global: "global",
  system: "system",
  space: "space",
  automation: "automation"
} as const
export const PERMISSION_RULE_SUBJECT = {
  tool: "tool",
  site: "site",
  connector: "connector",
  command: "command",
  hostCommands: "host_commands",
  words: "words",
  path: "path",
  vaultKey: "vault_key"
} as const
export const PERMISSION_TOOL_OWNER = { arden: "arden", connector: "connector" } as const
export const PERMISSION_RULE_ORIGIN = { standalone: "standalone", words: "words" } as const
export const PERMISSION_PATH_ACCESS = { read: "read", change: "change" } as const
export const DEFAULT_APPROVAL_MODE: ApprovalMode = APPROVAL_MODE.safe
export const SESSION_PERMISSION = {
  chat: "chat",
  automation: "automation",
  inherited: "inherited"
} as const
export const AUTOMATION_APPROVAL = { space: "space", own: "own" } as const
export const INHERITED_MODE = { set: "set", unset: "unset" } as const
export const WORDS_RULE_REPLACES = { nothing: "nothing", rule: "rule" } as const

const boundedNonEmpty = (maximum: number) =>
  Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(maximum))
export const PermissionIdSchema = boundedNonEmpty(128).check(nonRelativePathSegment)

const RuleDecisionSchema = Schema.Literals(Object.values(PERMISSION_RULE_DECISION))
const PathAccessSchema = Schema.Literals(Object.values(PERMISSION_PATH_ACCESS))

const RuleListSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(PERMISSION_RULE_LIST.global) }),
  Schema.Struct({ kind: Schema.Literal(PERMISSION_RULE_LIST.system) }),
  Schema.Struct({
    kind: Schema.Literal(PERMISSION_RULE_LIST.space),
    space_id: boundedNonEmpty(256)
  }),
  Schema.Struct({
    kind: Schema.Literal(PERMISSION_RULE_LIST.automation),
    automation_id: boundedNonEmpty(256)
  })
])

const PermissionToolOwnerSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(PERMISSION_TOOL_OWNER.arden) }),
  Schema.Struct({
    kind: Schema.Literal(PERMISSION_TOOL_OWNER.connector),
    server: boundedNonEmpty(256),
    title: boundedNonEmpty(512)
  })
])

const PermissionRuleSubjectSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal(PERMISSION_RULE_SUBJECT.tool),
    tool: boundedNonEmpty(256),
    title: boundedNonEmpty(512),
    owner: PermissionToolOwnerSchema
  }),
  Schema.Struct({
    kind: Schema.Literal(PERMISSION_RULE_SUBJECT.site),
    tool: boundedNonEmpty(256),
    origin: boundedNonEmpty(512),
    title: boundedNonEmpty(512)
  }),
  Schema.Struct({
    kind: Schema.Literal(PERMISSION_RULE_SUBJECT.connector),
    server: boundedNonEmpty(256),
    title: boundedNonEmpty(512)
  }),
  Schema.Struct({
    kind: Schema.Literal(PERMISSION_RULE_SUBJECT.command),
    words: boundedNonEmpty(512)
  }),
  Schema.Struct({ kind: Schema.Literal(PERMISSION_RULE_SUBJECT.hostCommands) }),
  Schema.Struct({
    kind: Schema.Literal(PERMISSION_RULE_SUBJECT.words),
    text: boundedNonEmpty(2000)
  }),
  Schema.Struct({
    kind: Schema.Literal(PERMISSION_RULE_SUBJECT.path),
    path: boundedNonEmpty(1000),
    access: PathAccessSchema
  }),
  Schema.Struct({
    kind: Schema.Literal(PERMISSION_RULE_SUBJECT.vaultKey),
    name: boundedNonEmpty(64),
    key_id: boundedNonEmpty(64)
  })
])

const PermissionRuleOriginSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(PERMISSION_RULE_ORIGIN.standalone) }),
  Schema.Struct({
    kind: Schema.Literal(PERMISSION_RULE_ORIGIN.words),
    rule_id: PermissionIdSchema
  })
])

const PermissionRuleItemSchema = withExtras({
  id: PermissionIdSchema,
  list: RuleListSchema,
  decision: RuleDecisionSchema,
  from: PermissionRuleOriginSchema,
  subject: PermissionRuleSubjectSchema
})

export const PermissionRuleListResponseSchema = withExtras({
  rules: Schema.Array(PermissionRuleItemSchema)
})

export const ScopedPermissionRulesSchema = withExtras({
  rules: Schema.Array(PermissionRuleItemSchema),
  inherited: Schema.Array(PermissionRuleItemSchema),
  read_only: Schema.Struct({
    blocked: Schema.Array(PermissionIdSchema),
    limited: Schema.Array(PermissionIdSchema)
  }),
  requires_approval: Schema.Array(PermissionIdSchema),
  stricter: Schema.Array(Schema.Struct({ rule_id: PermissionIdSchema, by: PermissionIdSchema }))
})

export type ScopedPermissionRules = typeof ScopedPermissionRulesSchema.Type

const CompiledSubjectSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(PERMISSION_RULE_SUBJECT.tool), tool: boundedNonEmpty(256) }),
  Schema.Struct({
    kind: Schema.Literal(PERMISSION_RULE_SUBJECT.connector),
    server: boundedNonEmpty(256)
  }),
  Schema.Struct({
    kind: Schema.Literal(PERMISSION_RULE_SUBJECT.command),
    command: boundedNonEmpty(512)
  }),
  Schema.Struct({
    kind: Schema.Literal(PERMISSION_RULE_SUBJECT.path),
    path: boundedNonEmpty(1000),
    access: PathAccessSchema
  })
])

export const NewPermissionRuleSchema = Schema.Struct({
  list: RuleListSchema,
  decision: RuleDecisionSchema,
  subject: Schema.Union([
    ...CompiledSubjectSchema.members,
    Schema.Struct({ kind: Schema.Literal(PERMISSION_RULE_SUBJECT.hostCommands) }),
    Schema.Struct({
      kind: Schema.Literal(PERMISSION_RULE_SUBJECT.words),
      text: boundedNonEmpty(2000)
    })
  ])
})

export const PermissionRuleDecisionPatchSchema = Schema.Struct({ decision: RuleDecisionSchema })

export const ApprovalModeSchema = SpaceApprovalModeSchema

export const DefaultApprovalModeSchema = Schema.Struct({ approval_mode: ApprovalModeSchema })

export const SessionPermissionPatchRequestSchema = Schema.Struct({
  approval_mode: ApprovalModeSchema
})

export const SessionPermissionSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal(SESSION_PERMISSION.chat),
    approval_mode: ApprovalModeSchema
  }),
  Schema.Struct({
    kind: Schema.Literal(SESSION_PERMISSION.automation),
    automation_id: Schema.String,
    tool_scope: AutomationToolScopeSchema,
    approval: Schema.Union([
      Schema.Struct({
        kind: Schema.Literal(AUTOMATION_APPROVAL.space),
        approval_mode: ApprovalModeSchema
      }),
      Schema.Struct({ kind: Schema.Literal(AUTOMATION_APPROVAL.own), auto_approve: Schema.Boolean })
    ])
  }),
  Schema.Struct({
    kind: Schema.Literal(SESSION_PERMISSION.inherited),
    mode: Schema.Union([
      Schema.Struct({
        kind: Schema.Literal(INHERITED_MODE.set),
        approval_mode: ApprovalModeSchema
      }),
      Schema.Struct({ kind: Schema.Literal(INHERITED_MODE.unset) })
    ])
  })
])

export type SessionPermission = typeof SessionPermissionSchema.Type

const CompiledRuleSchema = withExtras({
  decision: RuleDecisionSchema,
  subject: CompiledSubjectSchema
})

export const CommandSandboxResponseSchema = Schema.Struct({
  status: Schema.Literals(Object.values(COMMAND_SANDBOX_STATUS))
})

export const PermissionWordsSchema = Schema.Struct({
  text: boundedNonEmpty(2000),
  list: RuleListSchema
})

export const PermissionWordsCompiledSchema = Schema.Struct({
  decision: RuleDecisionSchema,
  rules: Schema.Array(
    Schema.Struct({
      decision: RuleDecisionSchema,
      subject: CompiledSubjectSchema,
      shown: PermissionRuleSubjectSchema
    })
  ),
  dropped: Schema.Array(Schema.String)
})

export type PermissionWordsCompiled = typeof PermissionWordsCompiledSchema.Type

const WordsRuleReplacesSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(WORDS_RULE_REPLACES.nothing) }),
  Schema.Struct({ kind: Schema.Literal(WORDS_RULE_REPLACES.rule), rule_id: PermissionIdSchema })
])

export const NewWordsRuleSchema = withExtras({
  list: RuleListSchema,
  text: boundedNonEmpty(2000),
  decision: RuleDecisionSchema,
  rules: Schema.Array(CompiledRuleSchema).check(Schema.isMaxLength(16)),
  replaces: WordsRuleReplacesSchema
})
export type PermissionRuleSubjectKind =
  (typeof PERMISSION_RULE_SUBJECT)[keyof typeof PERMISSION_RULE_SUBJECT]
export type PermissionRuleDecision = typeof RuleDecisionSchema.Type
export type PermissionRuleList = typeof RuleListSchema.Type
export type PermissionRuleSubject = typeof PermissionRuleSubjectSchema.Type
export type PermissionRuleItem = typeof PermissionRuleItemSchema.Type
export type PermissionRuleListResponse = typeof PermissionRuleListResponseSchema.Type
export type NewPermissionRule = typeof NewPermissionRuleSchema.Type
export type PermissionPathAccess = typeof PathAccessSchema.Type
export type DefaultApprovalMode = typeof DefaultApprovalModeSchema.Type
export type CompiledRule = typeof CompiledRuleSchema.Type
export type WordsRuleReplaces = typeof WordsRuleReplacesSchema.Type
export type NewWordsRule = typeof NewWordsRuleSchema.Type

const ALL_RULE_DECISIONS: ReadonlyArray<PermissionRuleDecision> = [
  PERMISSION_RULE_DECISION.allow,
  PERMISSION_RULE_DECISION.ask,
  PERMISSION_RULE_DECISION.never
]

const ALLOWED_RULE_DECISIONS: Record<
  PermissionRuleSubjectKind,
  ReadonlyArray<PermissionRuleDecision>
> = {
  [PERMISSION_RULE_SUBJECT.tool]: ALL_RULE_DECISIONS,
  [PERMISSION_RULE_SUBJECT.site]: ALL_RULE_DECISIONS,
  [PERMISSION_RULE_SUBJECT.connector]: ALL_RULE_DECISIONS,
  [PERMISSION_RULE_SUBJECT.command]: ALL_RULE_DECISIONS,
  [PERMISSION_RULE_SUBJECT.hostCommands]: [PERMISSION_RULE_DECISION.ask],
  [PERMISSION_RULE_SUBJECT.words]: ALL_RULE_DECISIONS,
  [PERMISSION_RULE_SUBJECT.path]: [PERMISSION_RULE_DECISION.allow, PERMISSION_RULE_DECISION.never],
  [PERMISSION_RULE_SUBJECT.vaultKey]: ALL_RULE_DECISIONS
}

export const allowedRuleDecisions = (subject: {
  readonly kind: PermissionRuleSubjectKind
}): ReadonlyArray<PermissionRuleDecision> => ALLOWED_RULE_DECISIONS[subject.kind]

export const isAllowedRuleDecision = (
  subject: { readonly kind: PermissionRuleSubjectKind },
  decision: PermissionRuleDecision
): boolean => ALLOWED_RULE_DECISIONS[subject.kind].includes(decision)

export const sessionApprovalMode = (permission: SessionPermission): ApprovalMode | null => {
  if (permission.kind === SESSION_PERMISSION.chat) return permission.approval_mode
  if (permission.kind === SESSION_PERMISSION.automation)
    return permission.approval.kind === AUTOMATION_APPROVAL.space
      ? permission.approval.approval_mode
      : null
  return permission.mode.kind === INHERITED_MODE.set ? permission.mode.approval_mode : null
}
