import {
  ScopedPermissionRulesSchema,
  CommandSandboxResponseSchema,
  DefaultApprovalModeSchema,
  NewPermissionRuleSchema,
  NewWordsRuleSchema,
  PermissionIdSchema,
  PermissionRuleDecisionPatchSchema,
  PermissionRuleListResponseSchema,
  PermissionWordsCompiledSchema,
  PermissionWordsSchema,
  SessionPermissionPatchRequestSchema,
  SessionPermissionSchema
} from "@arden-hq/protocol/effect/permissions"
import {
  PERMISSION_RULE_LIST,
  PERMISSION_RULE_ORIGIN,
  PERMISSION_RULE_SUBJECT,
  PERMISSION_TOOL_OWNER,
  type PermissionRuleItem,
  type PermissionRuleList,
  type PermissionRuleSubject
} from "@arden-hq/protocol/permissions"
import { Effect, Schema } from "effect"
import { automationPermissionChat } from "@arden-hq/protocol/automations"
import { caseFoldingDisk } from "../../storage/local-paths.js"
import { sameList, stricterRules, type RunRules } from "../../execution/rules.js"
import { AutomationCatalog } from "../../persistence/automations/catalog.js"
import { AutomationId } from "../../persistence/automations/model.js"
import { ApprovalPolicyStore } from "../../persistence/permissions/approval-policy.js"
import { commandWords } from "../../persistence/permissions/command-policy.js"
import {
  PermissionRules,
  PermissionRulesError,
  wordsRuleText,
  type PermissionRule,
  type RuleInput,
  type RuleList,
  type RuleSubject
} from "../../persistence/permissions/rules.js"
import { SessionQueries } from "../../persistence/sessions/queries.js"
import { SpaceStore } from "../../persistence/spaces/store.js"
import { resolveCommandSandbox } from "../../runtime/command-sandbox.js"
import { ServerToolRegistry } from "../../tools/registry.js"
import type { RuleNames } from "../../tools/registry-profile.js"
import { checkCompiled } from "../../tools/rule-compile.js"
import { defineRoutes } from "../route.js"

const RULE_PAGE = { settings: "settings", space: "space", automation: "automation" } as const
type RulePage =
  | { readonly kind: typeof RULE_PAGE.settings }
  | { readonly kind: typeof RULE_PAGE.space; readonly spaceId: string }
  | { readonly kind: typeof RULE_PAGE.automation; readonly automationId: string }

const pageOf = (list: RuleList): RulePage => {
  if (list.kind === PERMISSION_RULE_LIST.space)
    return { kind: RULE_PAGE.space, spaceId: list.spaceId }
  if (list.kind === PERMISSION_RULE_LIST.automation)
    return { kind: RULE_PAGE.automation, automationId: list.automationId }
  return { kind: RULE_PAGE.settings }
}

const onPage = (list: RuleList, page: RulePage): boolean => {
  if (page.kind === RULE_PAGE.settings)
    return list.kind === PERMISSION_RULE_LIST.global || list.kind === PERMISSION_RULE_LIST.system
  if (page.kind === RULE_PAGE.space)
    return list.kind === PERMISSION_RULE_LIST.space && list.spaceId === page.spaceId
  return list.kind === PERMISSION_RULE_LIST.automation && list.automationId === page.automationId
}

const listItem = (list: RuleList): PermissionRuleList => {
  if (list.kind === PERMISSION_RULE_LIST.space)
    return { kind: PERMISSION_RULE_LIST.space, space_id: list.spaceId }
  if (list.kind === PERMISSION_RULE_LIST.automation)
    return { kind: PERMISSION_RULE_LIST.automation, automation_id: list.automationId }
  return list
}

const subjectItem = (subject: RuleSubject, names: RuleNames): PermissionRuleSubject => {
  switch (subject.kind) {
    case PERMISSION_RULE_SUBJECT.tool:
      return {
        kind: "tool",
        tool: subject.tool,
        title: names.tool(subject.tool)?.title ?? subject.tool,
        owner:
          subject.server === null
            ? { kind: PERMISSION_TOOL_OWNER.arden }
            : {
                kind: PERMISSION_TOOL_OWNER.connector,
                server: subject.server,
                title: names.connector(subject.server) ?? subject.server
              }
      }
    case PERMISSION_RULE_SUBJECT.site:
      return {
        kind: "site",
        tool: subject.tool,
        origin: subject.origin,
        title: names.tool(subject.tool)?.title ?? subject.tool
      }
    case PERMISSION_RULE_SUBJECT.connector:
      return {
        kind: "connector",
        server: subject.server,
        title: names.connector(subject.server) ?? subject.server
      }
    case PERMISSION_RULE_SUBJECT.command:
      return { kind: "command", words: commandWords(subject.executable, subject.argumentPrefix) }
    case PERMISSION_RULE_SUBJECT.vaultKey:
      return { kind: "vault_key", name: subject.name, key_id: subject.keyId }
    case PERMISSION_RULE_SUBJECT.hostCommands:
    case PERMISSION_RULE_SUBJECT.words:
    case PERMISSION_RULE_SUBJECT.path:
      return subject
  }
}

const ruleItems = (
  rules: ReadonlyArray<PermissionRule>,
  names: RuleNames,
  page: RulePage
): ReadonlyArray<PermissionRuleItem> =>
  rules
    .filter((rule) => onPage(rule.list, page))
    .map((rule) => ({
      id: rule.id,
      list: listItem(rule.list),
      decision: rule.decision,
      subject: subjectItem(rule.subject, names),
      from:
        rule.fromRuleId === null
          ? { kind: PERMISSION_RULE_ORIGIN.standalone }
          : { kind: PERMISSION_RULE_ORIGIN.words, rule_id: rule.fromRuleId }
    }))

const ruleLimits = (run: RunRules, names: RuleNames) => {
  const blocked: string[] = []
  const limited: string[] = []
  const requires_approval: string[] = []
  for (const { id, subject } of run.rules) {
    if (subject.kind === "path" && subject.access === "change") {
      blocked.push(id)
      continue
    }
    if (
      subject.kind === "command" ||
      subject.kind === "connector" ||
      subject.kind === "host_commands"
    ) {
      limited.push(id)
      continue
    }
    if (subject.kind !== "tool" && subject.kind !== "site") continue
    const tool = names.tool(subject.tool)
    if (tool?.readOnly === "blocked") blocked.push(id)
    else if (tool?.readOnly === "limited") limited.push(id)
    if (tool?.alwaysAsk || (run.automation && tool?.standing)) requires_approval.push(id)
  }
  return {
    stricter: stricterRules(run, caseFoldingDisk),
    read_only: { blocked, limited },
    requires_approval
  }
}

const ruleNotFound = (message: string) =>
  new PermissionRulesError({ operation: "save", reason: "not_found", message })

const BatchPermissionRulesSchema = Schema.Struct({
  rules: Schema.Array(NewPermissionRuleSchema)
})

const BatchPermissionRulesResponseSchema = Schema.Struct({
  skipped: Schema.Array(Schema.Int)
})

const sessionIdParam = { sessionId: Schema.NonEmptyString }
const ruleIdParam = { ruleId: PermissionIdSchema }

export const permissionRoutes = defineRoutes(
  Effect.gen(function* () {
    const policy = yield* ApprovalPolicyStore
    const rules = yield* PermissionRules
    const tools = yield* ServerToolRegistry
    const sessions = yield* SessionQueries
    const spaces = yield* SpaceStore
    const automations = yield* AutomationCatalog

    const listed = Effect.fn("PermissionRoutes.listed")(function* (page: RulePage) {
      const [saved, names] = yield* Effect.all([rules.list(), tools.ruleNames()])
      return { rules: ruleItems(saved, names, page) }
    })

    const listOf = Effect.fn("PermissionRoutes.listOf")(function* (
      list: PermissionRuleList
    ): Effect.fn.Return<RuleList, PermissionRulesError> {
      switch (list.kind) {
        case PERMISSION_RULE_LIST.global:
        case PERMISSION_RULE_LIST.system:
          return list
        case PERMISSION_RULE_LIST.space: {
          const space = yield* spaces.get(list.space_id).pipe(Effect.orElseSucceed(() => null))
          if (space === null) return yield* ruleNotFound("That Space was not found")
          return { kind: PERMISSION_RULE_LIST.space, spaceId: list.space_id }
        }
        case PERMISSION_RULE_LIST.automation: {
          const automation = yield* automations
            .get(AutomationId.make(list.automation_id))
            .pipe(Effect.orElseSucceed(() => null))
          if (automation?.kind !== "user")
            return yield* ruleNotFound("That Automation was not found")
          return { kind: PERMISSION_RULE_LIST.automation, automationId: list.automation_id }
        }
      }
    })

    const spaceRules = Effect.fn("PermissionRoutes.spaceRules")(function* (spaceId: string) {
      const own = yield* listOf({ kind: "space", space_id: spaceId })
      const [saved, names] = yield* Effect.all([
        rules.inLists([own, { kind: "global" }]),
        tools.ruleNames()
      ])
      return {
        rules: ruleItems(saved, names, { kind: "space", spaceId }),
        inherited: ruleItems(saved, names, { kind: "settings" }),
        ...ruleLimits({ own, rules: saved }, names)
      }
    })

    const automationRules = Effect.fn("PermissionRoutes.automationRules")(function* (
      automationId: string
    ) {
      const automation = yield* automations.get(AutomationId.make(automationId))
      if (automation?.kind !== "user") return yield* ruleNotFound("That Automation was not found")
      const chatId = automationPermissionChat(automation)
      const chat = chatId === null ? null : yield* sessions.loadHistoryHeader(chatId)
      const spaceId = chat?.spaceId ?? null
      const [saved, names] = yield* Effect.all([
        rules.inLists([
          { kind: "global" },
          { kind: "automation", automationId },
          ...(spaceId === null ? [] : [{ kind: "space" as const, spaceId }])
        ]),
        tools.ruleNames()
      ])
      const run: RunRules = {
        rules: saved,
        own: spaceId === null ? undefined : { kind: "space", spaceId },
        automation: { kind: "automation", automationId }
      }
      return {
        rules: ruleItems(saved, names, { kind: "automation", automationId }),
        inherited: [
          ...ruleItems(saved, names, { kind: "settings" }),
          ...(spaceId === null ? [] : ruleItems(saved, names, { kind: "space", spaceId }))
        ],
        ...ruleLimits(run, names)
      }
    })

    const saveRule = Effect.fn("PermissionRoutes.saveRule")(function* (
      payload: typeof NewPermissionRuleSchema.Type
    ) {
      const list = yield* listOf(payload.list)
      const subjects = yield* tools.settingsRuleSubjects(payload.subject)
      const held = (yield* rules.list()).filter((rule) => sameList(rule.list, list))
      const same = (subject: RuleSubject) =>
        held.some((rule) => JSON.stringify(rule.subject) === JSON.stringify(subject))
      if (subjects.some(same))
        return yield* new PermissionRulesError({
          operation: "save",
          reason: "conflict",
          message: "That rule is already on the list"
        })
      for (const subject of subjects)
        yield* rules.save({
          subject,
          list,
          decision: payload.decision,
          source: { kind: "settings" }
        })
      return yield* listed(pageOf(list))
    })

    const saveBatch = Effect.fn("PermissionRoutes.saveBatch")(function* (
      payload: typeof BatchPermissionRulesSchema.Type
    ) {
      const toSave: Array<RuleInput> = []
      const skipped: Array<number> = []
      for (const [index, item] of payload.rules.entries()) {
        const list = yield* listOf(item.list)
        const subjects = yield* tools.settingsRuleSubjects(item.subject).pipe(
          Effect.catchIf(
            (cause) => cause.reason === "invalid",
            () => Effect.succeed(undefined)
          )
        )
        if (subjects === undefined) {
          skipped.push(index)
          continue
        }
        for (const subject of subjects) {
          toSave.push({
            subject,
            list,
            decision: item.decision,
            source: { kind: "settings" }
          })
        }
      }
      yield* rules.saveMany(toSave)
      return { skipped }
    })

    const compileWords = Effect.fn("PermissionRoutes.compileWords")(function* (
      payload: typeof PermissionWordsSchema.Type
    ) {
      yield* listOf(payload.list)
      const compiled = yield* tools.compileWords({
        text: wordsRuleText(payload.text),
        sessionId: null
      })
      const names = yield* tools.ruleNames()
      return {
        decision: compiled.decision,
        rules: compiled.rules.map((rule) => ({
          decision: rule.decision,
          subject: rule.wire,
          shown: subjectItem(rule.subject, names)
        })),
        dropped: compiled.dropped
      }
    })

    const saveWords = Effect.fn("PermissionRoutes.saveWords")(function* (
      payload: typeof NewWordsRuleSchema.Type
    ) {
      const list = yield* listOf(payload.list)
      const { kept, dropped } = yield* checkCompiled(
        payload.rules.map((rule) => ({ decision: rule.decision, wire: rule.subject })),
        tools.settingsRuleSubjects
      )
      if (dropped.length > 0)
        return yield* new PermissionRulesError({
          operation: "save",
          reason: "invalid",
          message: dropped.join("; ")
        })
      yield* rules.saveWords({
        text: payload.text,
        list,
        decision: payload.decision,
        rules: kept.map((rule) => ({ subject: rule.subject, decision: rule.decision })),
        source: { kind: "settings" },
        replaces: payload.replaces
      })
      return yield* listed(pageOf(list))
    })

    return {
      policy,
      rules,
      listed,
      listOf,
      automationRules,
      spaceRules,
      saveRule,
      saveBatch,
      compileWords,
      saveWords
    }
  }),
  (r) => [
    r.get(
      "/permissions/sessions/:sessionId",
      { success: SessionPermissionSchema, params: sessionIdParam },
      ({ params }, { policy }) => policy.session(params.sessionId)
    ),
    r.patch(
      "/permissions/sessions/:sessionId",
      {
        success: SessionPermissionSchema,
        params: sessionIdParam,
        payload: SessionPermissionPatchRequestSchema
      },
      ({ params, payload }, { policy }) =>
        policy.setSession({ sessionId: params.sessionId, mode: payload.approval_mode })
    ),
    r.get("/permissions/default-mode", { success: DefaultApprovalModeSchema }, (_req, { policy }) =>
      policy.defaultMode().pipe(Effect.map((mode) => ({ approval_mode: mode })))
    ),
    r.put(
      "/permissions/default-mode",
      { success: DefaultApprovalModeSchema, payload: DefaultApprovalModeSchema },
      ({ payload }, { policy }) =>
        policy
          .setDefaultMode(payload.approval_mode)
          .pipe(Effect.map((mode) => ({ approval_mode: mode })))
    ),
    r.get("/permissions/rules", { success: PermissionRuleListResponseSchema }, (_req, { listed }) =>
      listed({ kind: "settings" })
    ),
    r.get(
      "/permissions/rules/spaces/:spaceId",
      { success: ScopedPermissionRulesSchema, params: { spaceId: PermissionIdSchema } },
      ({ params }, { spaceRules }) => spaceRules(params.spaceId)
    ),
    r.get(
      "/permissions/rules/automations/:automationId",
      { success: ScopedPermissionRulesSchema, params: { automationId: PermissionIdSchema } },
      ({ params }, { automationRules }) => automationRules(params.automationId)
    ),
    r.post(
      "/permissions/rules",
      { success: PermissionRuleListResponseSchema, payload: NewPermissionRuleSchema },
      ({ payload }, { saveRule }) => saveRule(payload)
    ),
    r.post(
      "/permissions/rules/batch",
      { success: BatchPermissionRulesResponseSchema, payload: BatchPermissionRulesSchema },
      ({ payload }, { saveBatch }) => saveBatch(payload)
    ),
    r.post(
      "/permissions/rules/compile",
      { success: PermissionWordsCompiledSchema, payload: PermissionWordsSchema },
      ({ payload }, { compileWords }) => compileWords(payload)
    ),
    r.post(
      "/permissions/rules/words",
      { success: PermissionRuleListResponseSchema, payload: NewWordsRuleSchema },
      ({ payload }, { saveWords }) => saveWords(payload)
    ),
    r.patch(
      "/permissions/rules/:ruleId",
      {
        success: PermissionRuleListResponseSchema,
        params: ruleIdParam,
        payload: PermissionRuleDecisionPatchSchema
      },
      ({ params, payload }, { rules, listed }) =>
        rules
          .change({
            ruleId: params.ruleId,
            decision: payload.decision,
            source: { kind: "settings" }
          })
          .pipe(Effect.flatMap((rule) => listed(pageOf(rule.list))))
    ),
    r.delete(
      "/permissions/rules/:ruleId",
      { success: PermissionRuleListResponseSchema, params: ruleIdParam },
      ({ params }, { rules, listed }) =>
        rules
          .change({ ruleId: params.ruleId, decision: "remove", source: { kind: "settings" } })
          .pipe(Effect.flatMap((rule) => listed(pageOf(rule.list))))
    ),
    r.get("/permissions/command-sandbox", { success: CommandSandboxResponseSchema }, () =>
      Effect.promise(resolveCommandSandbox).pipe(Effect.map((status) => ({ status })))
    )
  ]
)
