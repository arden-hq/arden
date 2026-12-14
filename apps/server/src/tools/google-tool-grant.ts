import type { StandardSchemaV1, ToolContext } from "@arden-hq/loop"
import {
  GOOGLE_AUTHORIZATION_STATUS,
  GOOGLE_GRANTS,
  googleAccountHasGrant,
  type GoogleAccount,
  type GoogleGrant,
  type GoogleServiceId
} from "@arden-hq/protocol/google"
import { DECISION_WORD } from "@arden-hq/protocol/permissions"

import { RUN_CAPABILITY } from "../execution/policy.js"
import {
  defineServerTool,
  type ServerTool,
  type ServerToolDefinition,
  type ServerApprovalPrompt
} from "./define.js"
import { googleServiceAccount, type GoogleToolConnections } from "./google-accounts.js"
import type { ServerRunContext } from "./run-context.js"
import { toolRefusal } from "./tool-failure.js"
import { approvalCard } from "./tool-kit.js"

const GRANT_ACCESS = { unknown: "unknown", missing: "missing", allowed: "allowed" } as const

export type GrantAccess =
  | { readonly kind: typeof GRANT_ACCESS.unknown }
  | {
      readonly kind: typeof GRANT_ACCESS.missing | typeof GRANT_ACCESS.allowed
      readonly account: GoogleAccount
    }

export const googleGrantAccess = (
  accounts: ReadonlyArray<GoogleAccount>,
  accountRef: string | undefined,
  service: GoogleServiceId,
  grant: GoogleGrant
): GrantAccess => {
  const account = googleServiceAccount({ accounts, accountRef, service })
  if (account === undefined) return { kind: GRANT_ACCESS.unknown }
  const authorization = account.authorizations.find((item) => item.service === service)
  return authorization?.status === GOOGLE_AUTHORIZATION_STATUS.ready &&
    !googleAccountHasGrant(account, grant)
    ? { kind: GRANT_ACCESS.missing, account }
    : { kind: GRANT_ACCESS.allowed, account }
}

const withGrantNeed = (
  prompt: ServerApprovalPrompt,
  need: { readonly grant: GoogleGrant; readonly account: string; readonly note: string }
): ServerApprovalPrompt =>
  prompt.presentation === undefined
    ? prompt
    : {
        ...prompt,
        presentation: {
          ...prompt.presentation,
          needs_grant: { grant: need.grant, account: need.account },
          note: need.note
        }
      }

const grantReadCard = (input: {
  readonly grant: GoogleGrant
  readonly account: string
  readonly what: string
  readonly note: string
}): ServerApprovalPrompt =>
  approvalCard({
    preview: `Let Arden ${input.what}`,
    title: `Let Arden ${input.what}?`,
    approve_label: DECISION_WORD.allow,
    fields: [["Account", input.account]],
    needs_grant: { grant: input.grant, account: input.account },
    note: input.note
  })

export interface GoogleGrantDescription {
  readonly grant: GoogleGrant
  readonly what: string
  readonly note: string
}

export interface GoogleToolGrant<Input> extends GoogleGrantDescription {
  readonly target: (input: Input) => { readonly accountRef: string | undefined } | undefined
  readonly validate?: (input: Input, ctx: ToolContext<ServerRunContext>) => Promise<void>
}

const missingGrantAccount = (
  google: GoogleToolConnections,
  need: GoogleGrantDescription,
  target: { readonly accountRef: string | undefined } | undefined
): string | undefined => {
  if (target === undefined) return undefined
  const access = googleGrantAccess(
    google.accounts(),
    target.accountRef,
    GOOGLE_GRANTS[need.grant].service,
    need.grant
  )
  return access.kind === GRANT_ACCESS.missing ? access.account.email : undefined
}

const missingGrantRefusal = (account: string, need: GoogleGrantDescription, inPrep: boolean) =>
  inPrep
    ? toolRefusal(
        `Arden does not have Google permission to ${need.what} for ${account} in background preparation. Use email_compose for a local editable draft card, or report the gap without taking external action.`,
        "Google permission not granted"
      )
    : toolRefusal(
        `Arden is not allowed to ${need.what} for ${account} yet. Approve the tool's card to ask Google for access. The requested operation was not run.`,
        "Google permission required"
      )

export const requireGoogleGrant = ({
  google,
  need,
  target,
  inPrep = false
}: {
  readonly google: GoogleToolConnections
  readonly need: GoogleGrantDescription
  readonly target: { readonly accountRef: string | undefined } | undefined
  readonly inPrep?: boolean
}): void => {
  const account = missingGrantAccount(google, need, target)
  if (account === undefined) return
  throw missingGrantRefusal(account, need, inPrep)
}

export const defineGoogleTool = <S extends StandardSchemaV1>({
  google,
  grant,
  ...definition
}: Omit<ServerToolDefinition<S>, "approvalRequirement" | "approvalDraft"> & {
  readonly google: GoogleToolConnections
  readonly grant: GoogleToolGrant<StandardSchemaV1.InferOutput<S>>
}): ServerTool => {
  const card = async (
    input: StandardSchemaV1.InferOutput<S>,
    ctx: ToolContext<ServerRunContext>,
    account: string
  ): Promise<ServerApprovalPrompt> => {
    const prompt =
      definition.approvalPrompt === undefined
        ? grantReadCard({ ...grant, account })
        : withGrantNeed(await definition.approvalPrompt(input, ctx), { ...grant, account })
    if (prompt.presentation?.needs_grant === undefined) {
      throw new Error(`Google grant card for ${definition.name} needs a presentation`)
    }
    return { ...prompt, data: { ...prompt.data, reviewer: "user" } }
  }
  return defineServerTool({
    ...definition,
    metadata: { ...definition.metadata, requirement: "boundary" },
    approvalRequirement: async (input, ctx) => {
      const account = missingGrantAccount(google, grant, grant.target(input))
      if (account !== undefined) {
        if (ctx.run.policy.capabilities.includes(RUN_CAPABILITY.prep))
          throw missingGrantRefusal(account, grant, true)
        return card(input, ctx, account)
      }
      await grant.validate?.(input, ctx)
      return undefined
    },
    execute: async (input, ctx, effects) => {
      requireGoogleGrant({
        google,
        need: grant,
        target: grant.target(input),
        inPrep: ctx.run.policy.capabilities.includes(RUN_CAPABILITY.prep)
      })
      await grant.validate?.(input, ctx)
      return definition.execute(input, ctx, effects)
    }
  })
}
