import { isRecord, sameJson } from "@arden-hq/std/json"
import type { MailAction, MailCard } from "@arden-hq/protocol/sessions/mail"
import { accountReadyFor } from "@arden-hq/protocol/google"
import { Effect } from "effect"
import { RUN_STATUS, isActiveRunStatus } from "@arden-hq/protocol/runs"
import type { ServerToolRun } from "../chat/runner-contract.js"
import type { ServerRunContext } from "./run-context.js"
import { toolRefusal } from "./tool-failure.js"
import { ruleListsOf } from "../execution/rules.js"
import { runPolicyOf } from "../execution/policy.js"
import { decide, VERDICT } from "../execution/decide.js"
import { defaultImpact } from "../execution/impact.js"
import type { GoogleConnections } from "../google/service.js"
import { mailOperation, type Composition, type MailStore } from "../persistence/mail/store.js"
import type { RunQueries } from "../persistence/runs/queries.js"
import { toolFacts } from "./approval-decision.js"
import { reachOf, toolRule, type ToolApprovalPolicy } from "./approval-policy.js"
import type { ServerTool } from "./define.js"
import { bindRunGoogleAccounts } from "./google-accounts.js"
import { scopedToolNames } from "./tool-scopes.js"

export type MailAccess = Pick<MailCard, "accounts" | "actions"> & {
  readonly approval: Partial<Record<MailAction, "user" | "helper">>
}
export type MailAccessLookup = (
  origin: Composition | Pick<Composition, "sessionId" | "ref">,
  caller?: ServerToolRun
) => Effect.Effect<MailAccess>

const localOnly: MailAccess = { accounts: [], actions: [], approval: {} }
const actions: readonly MailAction[] = ["save", "send"]

export const mailAccessFor =
  (services: {
    readonly policy: ToolApprovalPolicy
    readonly runs: RunQueries["Service"]
    readonly drafts: MailStore["Service"]
    readonly google: GoogleConnections["Service"]
    readonly tools: () => readonly ServerTool[]
  }): MailAccessLookup =>
  (origin, caller) =>
    Effect.gen(function* () {
      const record =
        "runId" in origin ? origin : yield* services.drafts.get(origin.sessionId, origin.ref)
      if (caller && record.state !== "draft") return localOnly
      const { runId, sessionId, reply } = record
      const [source, authority, liveness] = yield* Effect.all([
        services.runs.get(runId),
        services.runs.authority(runId),
        services.runs.liveness(runId)
      ])
      if (
        !source ||
        !authority ||
        source.sessionId !== sessionId ||
        (source.status !== RUN_STATUS.completed && !isActiveRunStatus(source.status)) ||
        liveness === undefined ||
        liveness === "revoked"
      )
        return localOnly
      const policy = yield* runPolicyOf(source)
      const locked = reply?.account ?? record.gmail?.account
      const grants = caller?.policy.google_accounts
      const accounts = bindRunGoogleAccounts({
        google: services.google,
        runs: services.runs,
        runId,
        grants: policy.google_accounts
      })
        .accounts()
        .filter(
          (account) =>
            accountReadyFor(account, "gmail") &&
            (!grants ||
              grants.some(
                (grant) => grant.service === "gmail" && grant.account_id === account.id
              )) &&
            (locked === undefined || account.email === locked)
        )
        .map((account) => account.email)
      if (accounts.length === 0) return localOnly
      const live = yield* services.policy.live({ runId, authority })
      const tools = services.tools().filter((tool) => tool.meta.source === "gmail")
      const scopeNames = scopedToolNames(tools)
      const approval: MailAccess["approval"] = {}
      const shared =
        caller !== undefined &&
        sameJson(caller.authority.approval, authority.approval) &&
        sameJson(ruleListsOf(caller.authority), ruleListsOf(authority))
      const allowed = actions.filter((action) => {
        const tool = tools.find((item) => item.definition.name === mailOperation(action, reply))
        if (tool === undefined) return false
        const facts = toolFacts(tool.definition)
        const decision = decide(
          authority,
          { state: live.state, mode: live.mode, rule: toolRule(live, tool.definition) },
          {
            tool: facts,
            ...reachOf({ authority, live, tool, scopeNames }),
            floor: undefined,
            target: undefined,
            requirement: false,
            user_only: true,
            impact: defaultImpact(facts),
            reads_only: true,
            approved: false
          }
        )
        if (decision.kind === VERDICT.ask)
          approval[action] = shared && decision.presentation.helper ? "helper" : "user"
        return decision.kind !== VERDICT.deny
      })
      return { accounts, actions: allowed, approval }
    }).pipe(Effect.catch(() => Effect.succeed(localOnly)))

export interface LinkedMailApproval {
  readonly reviewer: MailAccess["approval"][MailAction]
  readonly canSave: boolean
}

export const linkedMailApproval = async (
  run: ServerRunContext,
  input: unknown,
  action: MailAction
): Promise<LinkedMailApproval | undefined> => {
  if (!isRecord(input) || typeof input.draft_ref !== "string" || input.draft_ref === "new")
    return undefined
  const access =
    run.mailAccess &&
    (await Effect.runPromise(
      run.mailAccess({ sessionId: run.sessionId, ref: input.draft_ref }, run)
    ))
  if (!access || access.accounts.length === 0)
    throw toolRefusal(
      "The draft or its Gmail account is unavailable in this chat. Check the original card.",
      "Check the email draft"
    )
  if (typeof input.account_ref === "string" && !access.accounts.includes(input.account_ref))
    throw toolRefusal(
      "This account isn't available for the original draft.",
      "Check the email account"
    )
  if (!access.actions.includes(action))
    throw toolRefusal(
      "The original email card doesn't allow this action. Review it in its chat.",
      "Check email permissions"
    )
  return { reviewer: access.approval[action], canSave: access.actions.includes("save") }
}
