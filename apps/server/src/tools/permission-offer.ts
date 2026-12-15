import { TOOL_APPROVAL_DECISION, type ToolApprovalDecision } from "@arden-hq/loop"
import { quoted } from "@arden-hq/std/count"
import { collapseHome } from "@arden-hq/std/paths"
import { homedir } from "node:os"
import { canonicalRulePath, tooWide } from "../fs/protected-paths.js"
import { namedPublicRef } from "../persistence/public-ref.js"
import type { CompiledWords } from "./rule-compile.js"
import { ruleDecision } from "../execution/rules.js"
import { PERSON_CARD, personCard, waivesRequirement } from "../execution/decide.js"
import { TOOL_EFFECT } from "../execution/tool-effect.js"
import {
  DECISION_WORD,
  PATH_ACTION,
  PATH_DOING,
  PERMISSION_RULE_DECISION,
  allowedRuleDecisions,
  guidanceDetail,
  isAllowedRuleDecision,
  PERMISSION_RULE_LIST,
  PERMISSION_RULE_SUBJECT,
  RULE_ACTION,
  RULE_DECISION_WORD,
  STANDING_DECISION_WORD,
  type ApprovalMode
} from "@arden-hq/protocol/permissions"
import { TOOL_APPROVAL_OVERRIDE } from "@arden-hq/protocol/tools"
import { parseMcpSource } from "../mcp/naming.js"
import {
  OFFER_SOURCE,
  PERMISSION_CHANGE,
  OFFER_HISTORY,
  offerChoiceList,
  type OfferChoice,
  type OfferHolders,
  type OfferSource,
  type PermissionChange
} from "../persistence/permissions/offer.js"
import {
  COMMAND_TOOL,
  commandWords,
  type CommandPolicyRule
} from "../persistence/permissions/command-policy.js"
import type { PermissionStore } from "../persistence/permissions/store.js"
import type { WorkStore } from "../persistence/work/store.js"
import { toolFacts } from "./approval-decision.js"
import { toolRule, type LiveRead } from "./approval-policy.js"
import { ACTOR, type RunAuthority } from "../execution/authority.js"
import {
  RULE_CHANGE,
  settingOfRule,
  type PermissionRule,
  type RuleDecision,
  type RuleSubject
} from "../persistence/permissions/rules.js"
import type { HostCommandGrantPlan } from "./bash-permissions.js"

import type { ServerTool } from "./define.js"
import { APPROVAL_MODE_LABEL } from "./onboarding.js"
import type { ServerToolRun } from "../chat/runner-contract.js"
import { type OfferFacts, type OfferRefusal, type OfferRequest } from "./permission-offer-facts.js"
import { runEffect } from "./tool-kit.js"

const OFFER_PLAN = { offer: "offer", refuse: "refuse" } as const

type OfferPlan =
  | {
      readonly kind: typeof OFFER_PLAN.offer
      readonly change: PermissionChange
      readonly choices: ReadonlyArray<OfferChoice>
    }
  | { readonly kind: typeof OFFER_PLAN.refuse; readonly reason: OfferRefusal }

const refuse = (reason: OfferRefusal): OfferPlan => ({ kind: "refuse", reason })

const settingOf = (rule: RuleDecision | undefined): ToolApprovalDecision | undefined =>
  rule === undefined ? undefined : settingOfRule(rule)

const offer = (change: PermissionChange, choices: ReadonlyArray<OfferChoice>): OfferPlan => ({
  kind: "offer",
  change,
  choices
})

const ruleChoices = (holders: OfferHolders): ReadonlyArray<OfferChoice> => [
  ...(holders.shared === null
    ? []
    : [
        {
          id: "space" as const,
          principal: holders.shared.principal,
          label: "This Space",
          detail: ""
        }
      ]),
  { id: "everywhere", principal: null, label: "Everywhere", detail: "" }
]

const setByPerson = (rule: ToolApprovalDecision | undefined): boolean =>
  rule === TOOL_APPROVAL_DECISION.ask || rule === TOOL_APPROVAL_DECISION.deny

const allowRefusal = (
  tool: { readonly always_ask: boolean; readonly default_approval: string },
  rule: ToolApprovalDecision | undefined
): OfferRefusal | undefined => {
  if (tool.always_ask) return "always_asks"
  if (setByPerson(rule)) return "your_setting"
  if (rule === TOOL_APPROVAL_DECISION.approve) return "already_allowed"
  if (tool.default_approval === TOOL_APPROVAL_OVERRIDE.approve) return "does_not_ask"
  return undefined
}

const SYSTEM_CHOICE: OfferChoice = {
  id: "system",
  principal: null,
  label: "Arden's own jobs",
  detail: ""
}

const planCommand = (
  facts: Extract<OfferFacts, { kind: typeof PERMISSION_CHANGE.command }>
): OfferPlan => {
  if (
    setByPerson(facts.rule) ||
    facts.alwaysAsk ||
    facts.grant.rule === PERMISSION_RULE_DECISION.ask ||
    facts.grant.rule === PERMISSION_RULE_DECISION.never
  )
    return refuse("your_setting")
  const chatRules =
    facts.grant.rule === PERMISSION_RULE_DECISION.allow ? undefined : facts.grant.offer?.rules
  const key = (rule: CommandPolicyRule) =>
    JSON.stringify([rule.executable_path, rule.argument_prefix])
  const sameRules = (a: ReadonlyArray<CommandPolicyRule>, b: ReadonlyArray<CommandPolicyRule>) =>
    a.length === b.length && a.every((r) => b.some((o) => key(o) === key(r)))
  const jobsRules = facts.system.rule === undefined ? facts.system.offer?.rules : undefined
  const systemRules =
    chatRules !== undefined && jobsRules !== undefined && !sameRules(chatRules, jobsRules)
      ? undefined
      : jobsRules
  if (chatRules === undefined && systemRules === undefined)
    return refuse(
      facts.grant.rule === PERMISSION_RULE_DECISION.allow ? "already_allowed" : "no_rule"
    )
  return offer({ kind: PERMISSION_CHANGE.command, rules: chatRules ?? systemRules ?? [] }, [
    ...(chatRules === undefined ? [] : ruleChoices(facts.holders)),
    ...(systemRules === undefined ? [] : [SYSTEM_CHOICE])
  ])
}

export const planPermissionOffer = (facts: OfferFacts): OfferPlan => {
  switch (facts.kind) {
    case PERMISSION_CHANGE.tool: {
      if (facts.decision === TOOL_APPROVAL_DECISION.approve) {
        if (facts.tool.name === COMMAND_TOOL) return refuse("own_rule")
        const denied = allowRefusal(facts.tool, facts.rule)
        return denied !== undefined
          ? refuse(denied)
          : offer(
              {
                kind: PERMISSION_CHANGE.tool,
                tool: facts.tool.name,
                decision: TOOL_APPROVAL_DECISION.approve
              },
              ruleChoices(facts.holders)
            )
      }
      if (facts.rule === facts.decision) return refuse("already_set")
      if (facts.tool.effect === TOOL_EFFECT.runRecord) return refuse("own_record")
      if (facts.decision === TOOL_APPROVAL_DECISION.ask && facts.tool.always_ask)
        return refuse("always_asks")
      return offer(
        { kind: PERMISSION_CHANGE.tool, tool: facts.tool.name, decision: facts.decision },
        ruleChoices(facts.holders)
      )
    }
    case PERMISSION_CHANGE.site: {
      const denied = allowRefusal(facts.tool, facts.rule)
      return denied !== undefined
        ? refuse(denied)
        : offer(
            { kind: PERMISSION_CHANGE.site, tool: facts.tool.name, origin: facts.origin },
            ruleChoices(facts.holders)
          )
    }
    case PERMISSION_CHANGE.connector:
      if (facts.tools === 0) return refuse("no_connector")
      if (setByPerson(facts.rule)) return refuse("your_setting")
      if (facts.rule === TOOL_APPROVAL_DECISION.approve) return refuse("already_allowed")
      return offer(
        { kind: PERMISSION_CHANGE.connector, server: facts.server },
        ruleChoices(facts.holders)
      )
    case PERMISSION_CHANGE.mode:
      if (facts.holder === undefined) return refuse("mode_elsewhere")
      if (facts.holder.mode === facts.requested) return refuse("already_set")
      return offer({ kind: PERMISSION_CHANGE.mode, mode: facts.requested }, [
        {
          id: "chat",
          principal: facts.holder.principal,
          label: facts.holder.own ? "In this chat" : `In ${facts.holder.name}`,
          detail: facts.holder.own ? facts.holder.name : ""
        }
      ])
    case PERMISSION_CHANGE.command:
      return planCommand(facts)
    case PERMISSION_CHANGE.words:
      if (facts.text.length === 0) return refuse("no_words")
      return offer(
        {
          kind: PERMISSION_CHANGE.words,
          text: facts.text,
          decision: facts.decision,
          rules: facts.rules
        },
        ruleChoices(facts.holders)
      )
    case PERMISSION_CHANGE.path:
      if (facts.path === undefined) return refuse("no_path")
      if (facts.tooWide) return refuse("too_wide")
      return offer(
        {
          kind: PERMISSION_CHANGE.path,
          path: facts.path,
          access: facts.access,
          decision: facts.decision
        },
        ruleChoices(facts.holders)
      )
    case PERMISSION_CHANGE.rule: {
      const { rule, decision } = facts
      if (rule === undefined) return refuse("no_rule_ref")
      if (rule.decision === decision) return refuse("already_set")
      if (decision !== RULE_CHANGE.remove && !isAllowedRuleDecision(rule.subject, decision))
        return refuse(
          rule.subject.kind === PERMISSION_RULE_SUBJECT.hostCommands
            ? "host_commands"
            : "unsupported_decision"
        )
      if (
        rule.subject.kind === PERMISSION_RULE_SUBJECT.path &&
        decision === RULE_CHANGE.allow &&
        facts.tooWide
      )
        return refuse("too_wide")
      const label = decision === RULE_CHANGE.remove ? "Remove" : "Change"
      switch (rule.list.kind) {
        case PERMISSION_RULE_LIST.system:
        case PERMISSION_RULE_LIST.automation:
          return refuse("system_list")
        case PERMISSION_RULE_LIST.global:
          return offer({ kind: PERMISSION_CHANGE.rule, ruleId: rule.id, decision }, [
            { id: "everywhere", principal: null, label, detail: "" }
          ])
        case PERMISSION_RULE_LIST.space:
          return offer({ kind: PERMISSION_CHANGE.rule, ruleId: rule.id, decision }, [
            { id: "space", principal: `space:${rule.list.spaceId}`, label, detail: "" }
          ])
      }
    }
  }
}

export interface PermissionOffers {
  readonly offer: (input: {
    readonly run: ServerToolRun
    readonly toolCallId: string
    readonly request: OfferRequest
    readonly tools: ReadonlyArray<ServerTool>
    readonly source: OfferSource
  }) => Promise<OfferOutcome>
  readonly read: (
    run: ServerToolRun,
    tools: ReadonlyArray<ServerTool>
  ) => Promise<{
    mode: string
    modeSetBy: string
    rules: {
      ref: string
      list: string
      decision: "ask" | "allow" | "never"
      allowed_decisions: ReadonlyArray<"ask" | "allow" | "never" | "remove">
      rule: string
    }[]
    ownChecks: string[]
  }>
}

const LIST_WORDS: Record<"global" | "system", string> = {
  global: "Everywhere",
  system: "Arden's own jobs"
}

const OFFER_REFUSAL: Record<OfferRefusal, string> = {
  always_asks: "This tool always asks the person; no permission changes that.",
  your_setting:
    "The person set this themselves in Settings; their setting stays. Tell them where it is if they want it changed.",
  already_allowed: "This already runs without asking here.",
  already_set: "This is already set that way.",
  own_rule:
    "A command's own rule judges each call: offer its prefix with permission_offer (permission.command).",
  own_record: "The person can manage rules for this tool in Settings.",
  does_not_ask: "This tool already runs without asking.",
  mode_elsewhere:
    "This run's approval mode is set by its Space or job, not by a chat; the person changes it there.",
  no_rule:
    "Arden keeps no lasting rule for this command (a shell, an interpreter, rm or sudo, or a command it cannot read). Each call asks.",
  no_connector: "This chat has no connector by that name.",
  no_tool: "This chat has no tool by that name.",
  too_wide:
    "That folder is too wide to allow (home, a folder above it, or one holding secrets). Name the project folder.",
  not_compiled:
    "Arden couldn't read those words into rules just now. Say what you need, or try the words again.",
  no_path: "Name the folder by its full path, or from ~.",
  no_words: "The rule has no words. Write what Arden may or may not do.",
  no_rule_ref: "No rule this chat reads has that ref. Read the rules with permissions_read.",
  host_commands:
    "The rule for commands on your Mac can only ask, or be removed. Offer a command's prefix with permission_offer (permission.command) instead.",
  unsupported_decision:
    "This rule does not support that decision. Check allowed_decisions from permissions_read, or use remove to go back to asking.",
  system_list:
    "That rule is on the list for Arden's own jobs; the person changes it in Settings, Permissions.",
  no_holder: "Nothing here can hold a lasting permission.",
  not_the_person:
    "Only the person's own turn offers a lasting permission. Say what you need in your report."
}

const offerRaisedByPerson = (actor: RunAuthority["actor"]): boolean => actor.kind === ACTOR.person

const offerTarget = (
  request: OfferRequest,
  tools: ReadonlyArray<ServerTool>,
  titles: ReadonlyMap<string, string>
): {
  readonly request: OfferRequest
  readonly tools: ReadonlyArray<ServerTool>
  readonly label: string
} => {
  switch (request.kind) {
    case PERMISSION_CHANGE.tool:
    case PERMISSION_CHANGE.site: {
      const named = tools.filter((tool) => tool.definition.name === request.tool)
      const tool = named[0]
      return {
        request,
        tools: named,
        label: tool?.definition.metadata.display_name ?? tool?.definition.name ?? ""
      }
    }
    case PERMISSION_CHANGE.connector: {
      const serverOf = (tool: ServerTool) =>
        parseMcpSource(tool.definition.metadata.source)?.serverName
      const servers = [...new Set(tools.flatMap((tool) => serverOf(tool) ?? []))]
      const wanted = request.server.trim().toLowerCase()
      const server =
        servers.find((name) => name === request.server) ??
        servers.find((name) => name.toLowerCase() === wanted) ??
        servers.find((name) => titles.get(name)?.toLowerCase() === wanted)
      if (server === undefined) return { request, tools: [], label: request.server }
      return {
        request: { kind: "connector", server },
        tools: tools.filter((tool) => serverOf(tool) === server),
        label: titles.get(server) ?? server
      }
    }
    case PERMISSION_CHANGE.mode:
    case PERMISSION_CHANGE.command:
    case PERMISSION_CHANGE.words:
    case PERMISSION_CHANGE.rule:
    case PERMISSION_CHANGE.path:
      return { request, tools: [], label: "" }
  }
}

const offerServer = (change: PermissionChange, tool: ServerTool | undefined): string | null => {
  switch (change.kind) {
    case PERMISSION_CHANGE.tool:
      return parseMcpSource(tool?.definition.metadata.source)?.serverName ?? null
    case PERMISSION_CHANGE.connector:
      return change.server
    case PERMISSION_CHANGE.site:
    case PERMISSION_CHANGE.mode:
    case PERMISSION_CHANGE.command:
    case PERMISSION_CHANGE.words:
    case PERMISSION_CHANGE.rule:
    case PERMISSION_CHANGE.path:
      return null
  }
}

export const OFFER_OUTCOME = { offered: "offered", refused: "refused", skipped: "skipped" } as const

export type OfferOutcome =
  | {
      readonly kind: typeof OFFER_OUTCOME.offered
      readonly questionId: string
      readonly prompt: string
    }
  | { readonly kind: typeof OFFER_OUTCOME.refused; readonly reason: string }
  | { readonly kind: typeof OFFER_OUTCOME.skipped }

const APPROVALS_BEFORE_OFFER = 3
const HELPER_LOW_RISK_ALLOWS_BEFORE_OFFER = 5

const TOOL_PROMPT: Record<ToolApprovalDecision, (label: string) => string> = {
  approve: (label) => `${STANDING_DECISION_WORD.allow} ${label}?`,
  ask: (label) => `${STANDING_DECISION_WORD.ask} ${label}?`,
  deny: (label) => `${STANDING_DECISION_WORD.never} ${label}?`
}

const offerPrompt = (
  change: PermissionChange,
  label: string,
  held: PermissionRule | undefined
): string => {
  switch (change.kind) {
    case PERMISSION_CHANGE.tool:
      return TOOL_PROMPT[change.decision](label)
    case PERMISSION_CHANGE.site:
      return `${DECISION_WORD.alwaysAllow} ${label} on ${new URL(change.origin).host}?`
    case PERMISSION_CHANGE.connector:
      return `${DECISION_WORD.alwaysAllow} ${label}?`
    case PERMISSION_CHANGE.mode:
      return `Switch to ${APPROVAL_MODE_LABEL[change.mode]}?`
    case PERMISSION_CHANGE.command:
      return `${DECISION_WORD.alwaysAllow} ${change.rules.map((rule) => rule.display_prefix).join(", ")}?`
    case PERMISSION_CHANGE.path:
      return `${STANDING_DECISION_WORD[change.decision]} ${PATH_DOING[change.access]} ${collapseHome(change.path)}?`
    case PERMISSION_CHANGE.words:
      return change.rules?.length
        ? `${STANDING_DECISION_WORD[change.decision]} ${quoted(change.text)}?`
        : `Save ${quoted(change.text)} as guidance for ${APPROVAL_MODE_LABEL.safe}?`
    case PERMISSION_CHANGE.rule: {
      if (held === undefined) return ""
      const rule = `${quoted(label)} ${held.list.kind === PERMISSION_RULE_LIST.space ? "in this Space" : "everywhere"}`
      return change.decision === RULE_CHANGE.remove
        ? `Remove the rule ${rule}?`
        : `Change ${rule} from ${RULE_DECISION_WORD[held.decision]} to ${RULE_DECISION_WORD[change.decision]}?`
    }
  }
}

const wordsDetail = (
  change: Extract<PermissionChange, { kind: "words" }>,
  tools: ReadonlyArray<ServerTool>
): string | null => {
  const rules = change.rules ?? []
  if (rules.length === 0) return guidanceDetail(change.decision)
  return rules
    .map((rule) => `- ${RULE_DECISION_WORD[rule.decision]}: ${subjectWords(rule.subject, tools)}`)
    .join("\n")
}

export const permissionRuleRef = (
  rule: { readonly id: string; readonly subject: RuleSubject },
  tools: ReadonlyArray<ServerTool>
): string => namedPublicRef(subjectWords(rule.subject, tools), rule.id)

const subjectWords = (subject: RuleSubject, tools: ReadonlyArray<ServerTool>): string => {
  const toolName = (name: string) =>
    tools.find((tool) => tool.definition.name === name)?.definition.metadata.display_name ?? name
  switch (subject.kind) {
    case PERMISSION_RULE_SUBJECT.tool:
      return toolName(subject.tool)
    case PERMISSION_RULE_SUBJECT.site:
      return `${toolName(subject.tool)} on ${new URL(subject.origin).host}`
    case PERMISSION_RULE_SUBJECT.connector:
      return `${RULE_ACTION.use} ${subject.server}`
    case PERMISSION_RULE_SUBJECT.command:
      return `${RULE_ACTION.run} ${commandWords(subject.executable, subject.argumentPrefix)}`
    case PERMISSION_RULE_SUBJECT.hostCommands:
      return RULE_ACTION.hostCommands
    case PERMISSION_RULE_SUBJECT.words:
      return subject.text
    case PERMISSION_RULE_SUBJECT.path:
      return `${PATH_ACTION[subject.access]} ${collapseHome(subject.path)}`
    case PERMISSION_RULE_SUBJECT.vaultKey:
      return `${RULE_ACTION.use} the ${subject.name} key`
  }
}

export const makePermissionOffers = (services: {
  readonly permissions: PermissionStore["Service"]
  readonly work: WorkStore["Service"]
  readonly live: (run: ServerToolRun) => Promise<LiveRead>
  readonly modeHolder: (
    run: ServerToolRun
  ) => Promise<
    { readonly sessionId: string; readonly name: string; readonly mode: ApprovalMode } | undefined
  >
  readonly commandGrant: (
    run: ServerToolRun,
    command: string
  ) => Promise<{
    readonly grant: HostCommandGrantPlan
    readonly system: HostCommandGrantPlan
    readonly alwaysAsk: boolean
  }>
  readonly connectorTitles: () => Promise<ReadonlyMap<string, string>>
  readonly compileWords: (input: {
    readonly text: string
    readonly decision: RuleDecision
    readonly sessionId: string
  }) => Promise<CompiledWords>
}): PermissionOffers => {
  const factsOf = async (
    run: ServerToolRun,
    request: OfferRequest,
    tools: ReadonlyArray<ServerTool>,
    live: LiveRead,
    holders: OfferHolders
  ): Promise<OfferFacts | undefined> => {
    switch (request.kind) {
      case PERMISSION_CHANGE.tool: {
        const tool = tools[0]
        return tool === undefined
          ? undefined
          : {
              kind: "tool",
              decision: request.decision,
              tool: toolFacts(tool.definition),
              rule: settingOf(toolRule(live, tool.definition)),
              holders
            }
      }
      case PERMISSION_CHANGE.site: {
        const tool = tools[0]
        return tool === undefined
          ? undefined
          : {
              kind: "site",
              tool: toolFacts(tool.definition),
              origin: request.origin,
              rule: settingOf(toolRule(live, tool.definition, request.origin)),
              holders
            }
      }
      case PERMISSION_CHANGE.connector:
        return {
          kind: "connector",
          server: request.server,
          tools: tools.length,
          rule: settingOf(
            ruleDecision(
              live.rules,
              (subject) =>
                subject.kind === PERMISSION_RULE_SUBJECT.connector &&
                subject.server === request.server
            )
          ),
          holders
        }
      case PERMISSION_CHANGE.mode: {
        const holder = await services.modeHolder(run)
        return {
          kind: "mode",
          requested: request.mode,
          holder:
            holder === undefined
              ? undefined
              : {
                  principal: `chat:${holder.sessionId}`,
                  name: holder.name,
                  own: holder.sessionId === run.sessionId,
                  mode: holder.mode
                }
        }
      }
      case PERMISSION_CHANGE.command: {
        const { grant, system, alwaysAsk } = await services.commandGrant(run, request.command)
        return {
          kind: "command",
          grant,
          system,
          alwaysAsk,
          rule: settingOf(toolRule(live, { name: COMMAND_TOOL, metadata: { source: "_shell" } })),
          holders
        }
      }
      case PERMISSION_CHANGE.words:
        return {
          kind: "words",
          text: request.text,
          decision: request.decision,
          rules: request.rules ?? [],
          holders
        }
      case PERMISSION_CHANGE.path: {
        const path = await canonicalRulePath(request.path)
        return {
          kind: "path",
          path,
          access: request.access,
          decision: request.decision,
          tooWide:
            path !== undefined &&
            request.decision === PERMISSION_RULE_DECISION.allow &&
            tooWide(path, { stateRoots: [], home: homedir() }),
          holders
        }
      }
      case PERMISSION_CHANGE.rule: {
        const rule = live.rules.rules.find(
          (entry) => permissionRuleRef(entry, tools) === request.ruleRef
        )
        return {
          kind: "rule",
          rule,
          decision: request.decision,
          tooWide:
            rule?.subject.kind === PERMISSION_RULE_SUBJECT.path &&
            request.decision === RULE_CHANGE.allow &&
            tooWide(rule.subject.path, { stateRoots: [], home: homedir() })
        }
      }
    }
  }

  const offer = async (input: {
    readonly run: ServerToolRun
    readonly toolCallId: string
    readonly request: OfferRequest
    readonly tools: ReadonlyArray<ServerTool>
    readonly source: OfferSource
  }): Promise<OfferOutcome> => {
    const { run, source } = input
    const refused = (reason: OfferRefusal): OfferOutcome =>
      source.kind === OFFER_SOURCE.approvals
        ? { kind: "skipped" }
        : { kind: "refused", reason: OFFER_REFUSAL[reason] }
    if (!offerRaisedByPerson(run.authority.actor)) return refused("not_the_person")
    const live = await services.live(run)
    if (source.kind === OFFER_SOURCE.approvals && personCard(live.mode) !== PERSON_CARD.ask)
      return { kind: "skipped" }
    const compiled =
      input.request.kind === PERMISSION_CHANGE.words
        ? await services
            .compileWords({
              text: input.request.text,
              decision: input.request.decision,
              sessionId: run.sessionId
            })
            .catch(() => undefined)
        : undefined
    if (input.request.kind === PERMISSION_CHANGE.words && compiled === undefined)
      return refused("not_compiled")
    const request: OfferRequest =
      input.request.kind === PERMISSION_CHANGE.words && compiled !== undefined
        ? {
            kind: "words",
            text: input.request.text,
            decision: input.request.decision,
            rules: compiled.rules.map((rule) => ({
              subject: rule.subject,
              decision: rule.decision
            }))
          }
        : input.request
    const titles =
      input.request.kind === PERMISSION_CHANGE.connector
        ? await services.connectorTitles()
        : new Map<string, string>()
    const target = offerTarget(request, input.tools, titles)
    const tool =
      target.request.kind === PERMISSION_CHANGE.tool ||
      target.request.kind === PERMISSION_CHANGE.site
        ? target.tools[0]
        : undefined
    const holders = await runEffect(services.permissions.offerHolders(run.runId))
    const facts =
      holders === null ? undefined : await factsOf(run, target.request, target.tools, live, holders)
    const plan =
      facts === undefined
        ? refuse(holders === null ? "no_holder" : "no_tool")
        : planPermissionOffer(facts)
    if (plan.kind === OFFER_PLAN.refuse) return refused(plan.reason)
    const held = facts?.kind === PERMISSION_CHANGE.rule ? facts.rule : undefined
    const label = held === undefined ? target.label : subjectWords(held.subject, input.tools)
    const serverName = offerServer(plan.change, tool)
    const kept = await Promise.all(
      plan.choices.map(async (choice) => {
        const list = offerChoiceList(choice)
        return (
          list === undefined ||
          (await runEffect(services.permissions.allowSaves(plan.change, serverName, list)))
        )
      })
    )
    const choices = plan.choices.filter((_, index) => kept[index] === true)
    if (choices.length === 0) return refused("your_setting")
    const history = await runEffect(services.permissions.offerHistory(run.runId, plan.change))
    const enoughEvidence =
      history.approvals >= APPROVALS_BEFORE_OFFER ||
      (plan.change.kind === PERMISSION_CHANGE.site &&
        (history.helperLowRiskAllows ?? 0) >= HELPER_LOW_RISK_ALLOWS_BEFORE_OFFER)
    if (
      source.kind === OFFER_SOURCE.approvals &&
      (!enoughEvidence || history.offer !== OFFER_HISTORY.none)
    )
      return { kind: "skipped" }
    if (source.kind === OFFER_SOURCE.message && history.offer === OFFER_HISTORY.open)
      return { kind: "refused", reason: "This permission is already offered; wait for the answer." }
    const question = await runEffect(
      services.work.askQuestion({
        runId: run.runId,
        toolCallId: input.toolCallId,
        content: {
          prompt: offerPrompt(plan.change, label, held),
          detail:
            plan.change.kind === PERMISSION_CHANGE.words
              ? wordsDetail(plan.change, input.tools)
              : null,
          choices: choices.map(({ id, label: choice, detail }) => ({
            id,
            label: choice,
            ...(detail.trim().length > 0 ? { detail } : {})
          }))
        },
        permissionOffer: { change: plan.change, serverName, source, choices }
      })
    )
    return { kind: "offered", questionId: question.question_id, prompt: question.content.prompt }
  }

  const read = async (run: ServerToolRun, tools: ReadonlyArray<ServerTool>) => {
    const [live, holder, holders] = await Promise.all([
      services.live(run),
      services.modeHolder(run),
      runEffect(services.permissions.offerHolders(run.runId))
    ])
    const space = holders?.shared?.name ?? null
    return {
      mode: APPROVAL_MODE_LABEL[live.mode],
      modeSetBy: modeSetter(holder, run.sessionId),
      rules: live.rules.rules.map((rule) => ({
        ref: permissionRuleRef(rule, tools),
        list: ruleListLabel(rule.list, space),
        decision: rule.decision,
        allowed_decisions: [...allowedRuleDecisions(rule.subject), RULE_CHANGE.remove],
        rule: subjectWords(rule.subject, tools)
      })),
      ownChecks: tools.flatMap((tool) => {
        const facts = toolFacts(tool.definition)
        return facts.always_ask || (facts.per_call && !waivesRequirement(live.mode, facts))
          ? [tool.definition.metadata.display_name]
          : []
      })
    }
  }

  return { offer, read }
}

const ruleListLabel = (list: PermissionRule["list"], space: string | null): string => {
  switch (list.kind) {
    case PERMISSION_RULE_LIST.space:
      return `Space ${space ?? ""}`.trim()
    case PERMISSION_RULE_LIST.automation:
      return "This Automation"
    case PERMISSION_RULE_LIST.global:
    case PERMISSION_RULE_LIST.system:
      return LIST_WORDS[list.kind]
  }
}

const modeSetter = (
  holder: { readonly sessionId: string; readonly name: string } | undefined,
  sessionId: string
): string => {
  if (holder === undefined) return "its Space or job"
  return holder.sessionId === sessionId ? "this chat" : `the chat ${quoted(holder.name, 80)}`
}

export type PermissionsView = Awaited<ReturnType<ReturnType<typeof makePermissionOffers>["read"]>>
