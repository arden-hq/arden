import {
  PERMISSION_PATH_ACCESS,
  PERMISSION_RULE_DECISION,
  PERMISSION_RULE_LIST,
  PERMISSION_RULE_SUBJECT,
  type PermissionPathAccess
} from "@arden-hq/protocol/permissions"
import { isWithin } from "@arden-hq/std/paths"
import { Effect } from "effect"
import type {
  PermissionRule,
  PermissionRules,
  PermissionRulesError,
  RuleDecision,
  RuleList,
  RuleSubject
} from "../persistence/permissions/rules.js"
import { ACTOR, isUserAutomation, rootOf, type RunAuthority } from "./authority.js"
import { APPROVAL_SOURCE, approvalSources } from "./approval-source.js"

export type AutomationRuleList = Extract<
  RuleList,
  { readonly kind: typeof PERMISSION_RULE_LIST.automation }
>

export const automationRuleList = (authority: RunAuthority): AutomationRuleList | undefined => {
  const { actor, owns, approval } = authority
  if (owns.automation_id === null) return undefined
  const delegated =
    actor.kind === ACTOR.agent &&
    actor.root === ACTOR.automation &&
    !approvalSources(approval.follows).some(
      (source) =>
        source.kind === APPROVAL_SOURCE.automation && source.automation_id === owns.automation_id
    )
  return isUserAutomation(actor) || delegated
    ? { kind: PERMISSION_RULE_LIST.automation, automationId: owns.automation_id }
    : undefined
}

export const ownRuleList = (authority: RunAuthority): RuleList | undefined => {
  if (authority.owns.space_id !== null)
    return { kind: PERMISSION_RULE_LIST.space, spaceId: authority.owns.space_id }
  const systemJob = approvalSources(authority.approval.follows).some(
    (source) => source.kind === APPROVAL_SOURCE.automation
  )
  return systemJob ? { kind: PERMISSION_RULE_LIST.system } : undefined
}

export const isSystemJobRun = (authority: RunAuthority): boolean =>
  rootOf(authority.actor) === ACTOR.automation &&
  ownRuleList(authority)?.kind === PERMISSION_RULE_LIST.system

const holdsSystemCommandAllow = (run: RunRules): boolean =>
  run.rules.some(
    (rule) =>
      rule.list.kind === PERMISSION_RULE_LIST.system &&
      rule.decision === PERMISSION_RULE_DECISION.allow &&
      rule.subject.kind === PERMISSION_RULE_SUBJECT.command
  )

export const jobHoldsShell = (authority: RunAuthority, run: RunRules): boolean =>
  authority.actor.kind === ACTOR.automation &&
  isSystemJobRun(authority) &&
  holdsSystemCommandAllow(run)

const readListRules = (
  store: PermissionRules["Service"],
  list: RuleList
): Effect.Effect<RunRules, PermissionRulesError> =>
  store.inLists([list]).pipe(Effect.map((rules) => ({ own: list, rules })))

export const readCommandViews = Effect.fn("PermissionRules.readCommandViews")(function* (
  store: PermissionRules["Service"],
  authority: RunAuthority
) {
  const run = yield* readRunRules(store, authority)
  const system = yield* readListRules(store, { kind: PERMISSION_RULE_LIST.system })
  return {
    run,
    system,
    alwaysAsk: ruleDecision(run, matchesHostCommands) === PERMISSION_RULE_DECISION.ask
  }
})

export const readJobShell = (
  store: PermissionRules["Service"],
  authority: RunAuthority
): Effect.Effect<boolean> =>
  readRunRules(store, authority).pipe(
    Effect.map((read) => jobHoldsShell(authority, read)),
    Effect.orElseSucceed(() => false)
  )

export const ruleListsOf = (authority: RunAuthority): ReadonlyArray<RuleList> => {
  const automation = automationRuleList(authority)
  const own = ownRuleList(authority)
  const global: RuleList = { kind: PERMISSION_RULE_LIST.global }
  return [
    ...(automation === undefined ? [] : [automation]),
    ...(own === undefined ? [] : [own]),
    global
  ]
}

export interface RunRules {
  readonly own: RuleList | undefined
  readonly automation?: AutomationRuleList
  readonly rules: ReadonlyArray<PermissionRule>
}

export const sameList = (left: RuleList, right: RuleList): boolean => {
  if (left.kind !== right.kind) return false
  switch (left.kind) {
    case PERMISSION_RULE_LIST.global:
    case PERMISSION_RULE_LIST.system:
      return true
    case PERMISSION_RULE_LIST.space:
      return right.kind === PERMISSION_RULE_LIST.space && left.spaceId === right.spaceId
    case PERMISSION_RULE_LIST.automation:
      return (
        right.kind === PERMISSION_RULE_LIST.automation && left.automationId === right.automationId
      )
  }
}

const RANK: Record<RuleDecision, number> = { allow: 0, ask: 1, never: 2 }

const applies = (run: RunRules, list: RuleList): boolean =>
  list.kind === PERMISSION_RULE_LIST.global ||
  (run.own !== undefined && sameList(list, run.own)) ||
  (run.automation !== undefined && sameList(list, run.automation))

type RuleMatch = (subject: RuleSubject, decision: RuleDecision) => boolean

const decidingRule = (run: RunRules, matches: RuleMatch): PermissionRule | undefined =>
  run.rules.reduce<PermissionRule | undefined>((held, rule) => {
    if (!applies(run, rule.list) || !matches(rule.subject, rule.decision)) return held
    return held === undefined || RANK[rule.decision] > RANK[held.decision] ? rule : held
  }, undefined)

export const ruleDecision = (run: RunRules, matches: RuleMatch): RuleDecision | undefined =>
  decidingRule(run, matches)?.decision

const BROWSER_ACTION_SITE_TOOLS = new Set(["browser_act", "browser_steps"])
export const CANONICAL_BROWSER_SITE_TOOL = "browser_act"

export const canonicalSiteRuleTool = (tool: string): string =>
  BROWSER_ACTION_SITE_TOOLS.has(tool) ? CANONICAL_BROWSER_SITE_TOOL : tool

export const matchesTool =
  (call: {
    readonly tool: string
    readonly server: string | null
    readonly site: string | undefined
  }): ((subject: RuleSubject) => boolean) =>
  (subject: RuleSubject): boolean => {
    switch (subject.kind) {
      case PERMISSION_RULE_SUBJECT.tool:
        return subject.tool === call.tool
      case PERMISSION_RULE_SUBJECT.site:
        return (
          canonicalSiteRuleTool(subject.tool) === canonicalSiteRuleTool(call.tool) &&
          subject.origin === call.site
        )
      case PERMISSION_RULE_SUBJECT.connector:
        return call.server !== null && subject.server === call.server
      case PERMISSION_RULE_SUBJECT.command:
      case PERMISSION_RULE_SUBJECT.hostCommands:
      case PERMISSION_RULE_SUBJECT.words:
      case PERMISSION_RULE_SUBJECT.path:
      case PERMISSION_RULE_SUBJECT.vaultKey:
        return false
    }
  }

export const matchesVaultKey =
  (keyId: string): ((subject: RuleSubject) => boolean) =>
  (subject: RuleSubject): boolean =>
    subject.kind === PERMISSION_RULE_SUBJECT.vaultKey && subject.keyId === keyId

export const matchesCommand =
  (call: {
    readonly executable: string
    readonly arguments: ReadonlyArray<string>
  }): ((subject: RuleSubject) => boolean) =>
  (subject: RuleSubject): boolean =>
    subject.kind === PERMISSION_RULE_SUBJECT.command &&
    subject.executable === call.executable &&
    subject.argumentPrefix.every((part, index) => call.arguments[index] === part)

export const matchesHostCommands = (subject: RuleSubject): boolean =>
  subject.kind === PERMISSION_RULE_SUBJECT.hostCommands

const governsSubject = (subject: RuleSubject, foldCase: boolean): RuleMatch => {
  switch (subject.kind) {
    case "tool":
      return matchesTool({ tool: subject.tool, server: subject.server, site: undefined })
    case "site":
      return matchesTool({ tool: subject.tool, server: null, site: subject.origin })
    case "connector":
      return (held) => held.kind === "connector" && held.server === subject.server
    case "command": {
      const matches = matchesCommand({
        executable: subject.executable,
        arguments: subject.argumentPrefix
      })
      return (held) => matchesHostCommands(held) || matches(held)
    }
    case "vault_key":
      return matchesVaultKey(subject.keyId)
    case "path":
      return matchesPath({ lexical: subject.path, real: subject.path }, subject.access, foldCase)
    case "words":
    case "host_commands":
      return () => false
  }
}

export const stricterRules = (
  run: RunRules,
  foldCase: boolean
): ReadonlyArray<{ readonly rule_id: string; readonly by: string }> =>
  run.rules.flatMap((rule) => {
    if (rule.decision === PERMISSION_RULE_DECISION.never) return []
    const winner = decidingRule(run, governsSubject(rule.subject, foldCase))
    return winner !== undefined && RANK[winner.decision] > RANK[rule.decision]
      ? [{ rule_id: rule.id, by: winner.id }]
      : []
  })

export interface WordsRule {
  readonly text: string
  readonly decision: RuleDecision
}

export const wordsRules = (run: RunRules): ReadonlyArray<WordsRule> => {
  const words = (inList: (list: RuleList) => boolean) =>
    run.rules.flatMap((rule) =>
      rule.subject.kind === PERMISSION_RULE_SUBJECT.words && inList(rule.list)
        ? [{ text: rule.subject.text, decision: rule.decision }]
        : []
    )
  const automation = run.automation
  const own = run.own
  return [
    ...(automation === undefined ? [] : words((list) => sameList(list, automation))),
    ...(own === undefined ? [] : words((list) => sameList(list, own))),
    ...words((list) => list.kind === PERMISSION_RULE_LIST.global)
  ]
}

export const readRunRules = (
  store: PermissionRules["Service"],
  authority: RunAuthority
): Effect.Effect<RunRules, PermissionRulesError> => {
  const own = ownRuleList(authority)
  const automation = automationRuleList(authority)
  return store
    .inLists(ruleListsOf(authority))
    .pipe(
      Effect.map((rules) =>
        automation === undefined ? { own, rules } : { own, automation, rules }
      )
    )
}

export type PathAccess = PermissionPathAccess

export interface PathTarget {
  readonly lexical: string
  readonly real: string
}

const within = (root: string, target: string, foldCase: boolean): boolean =>
  foldCase ? isWithin(root.toLowerCase(), target.toLowerCase()) : isWithin(root, target)

const matchesPath = (target: PathTarget, access: PathAccess, foldCase: boolean): RuleMatch => {
  const governs = (held: PathAccess, decision: RuleDecision) =>
    held === access ||
    (access === PERMISSION_PATH_ACCESS.read &&
      held === PERMISSION_PATH_ACCESS.change &&
      decision === PERMISSION_RULE_DECISION.allow) ||
    (access === PERMISSION_PATH_ACCESS.change &&
      held === PERMISSION_PATH_ACCESS.read &&
      decision === PERMISSION_RULE_DECISION.never)
  return (subject, decision) =>
    subject.kind === PERMISSION_RULE_SUBJECT.path &&
    governs(subject.access, decision) &&
    (decision === PERMISSION_RULE_DECISION.never
      ? within(subject.path, target.lexical, foldCase) ||
        within(subject.path, target.real, foldCase)
      : within(subject.path, target.real, false))
}

export const pathDecision = (
  run: RunRules,
  target: PathTarget,
  access: PathAccess,
  foldCase: boolean
): RuleDecision | undefined => ruleDecision(run, matchesPath(target, access, foldCase))
