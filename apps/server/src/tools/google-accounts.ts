import { GoogleServiceIdSchema } from "@arden-hq/protocol/effect/google"
import {
  accountReadyFor,
  type GoogleAccount,
  type GoogleAccountGrant,
  type GoogleServiceId
} from "@arden-hq/protocol/google"
import { countOf } from "@arden-hq/std/count"
import { Effect, Schema } from "effect"

import { GoogleConnectionError } from "../google/errors.js"
import { GOOGLE_SERVICE_NAMES } from "../google/recovery.js"
import { GoogleConnections } from "../google/service.js"
import { RunQueries } from "../persistence/runs/queries.js"
import { defineServerTool, type ServerTool } from "./define.js"
import { toolRefusal } from "./tool-failure.js"
import {
  defaultStr,
  EMPTY_PARAMS,
  optBool,
  optStr,
  readToolMeta,
  runEffect,
  strField,
  strList
} from "./tool-kit.js"

export { defaultStr, optBool, optStr, strField, strList }

export type GoogleToolConnections = Pick<GoogleConnections["Service"], "accounts" | "request">

export const connectedAccountEmails = (
  google: GoogleToolConnections,
  service: GoogleServiceId
): ReadonlyArray<string> =>
  google
    .accounts()
    .filter((account) => accountReadyFor(account, service))
    .map((account) => account.email)

export const accountEmail = (google: GoogleToolConnections, accountRef: string): string =>
  google
    .accounts()
    .find(
      (account) =>
        account.id === accountRef || account.email.toLowerCase() === accountRef.toLowerCase()
    )?.email ?? accountRef

const optionalAccountRefDescription = (
  service: GoogleServiceId,
  emails: ReadonlyArray<string>
): string => {
  const { label } = GOOGLE_SERVICE_NAMES[service]
  if (emails.length === 0) return `${label} account email or id. No ${label} account is connected.`
  if (emails.length === 1) {
    return `${label} account email or id. Connected: ${emails[0]}. Omit it; that account is used.`
  }
  return `${label} account email or id. Connected: ${emails.join(", ")}. Required; pass one of them.`
}

export const requiredAccountRefDescription = (
  service: GoogleServiceId,
  lead: string,
  emails: ReadonlyArray<string>
): string => {
  const { label } = GOOGLE_SERVICE_NAMES[service]
  return emails.length === 0
    ? `${lead} No ${label} account is connected.`
    : `${lead} Connected: ${emails.join(", ")}.`
}

export const googleServiceAccount = ({
  accounts,
  accountRef,
  service
}: {
  readonly accounts: ReadonlyArray<GoogleAccount>
  readonly accountRef: string | undefined
  readonly service: GoogleServiceId
}): GoogleAccount | undefined => {
  const connected = accounts.filter((account) =>
    account.authorizations.some((item) => item.service === service)
  )
  if (accountRef === undefined) return connected.length === 1 ? connected[0] : undefined
  return connected.find(
    (account) =>
      account.id === accountRef || account.email.toLowerCase() === accountRef.toLowerCase()
  )
}

export const optionalAccountRefSchema = (
  service: GoogleServiceId,
  emails: ReadonlyArray<string>
): Schema.optionalKey<Schema.String> =>
  optStr(optionalAccountRefDescription(service, emails), 1, 320)

export const requiredAccountRefSchema = (
  service: GoogleServiceId,
  lead: string,
  emails: ReadonlyArray<string>
): Schema.String => strField(requiredAccountRefDescription(service, lead, emails), 1, 320)

export const bindRunGoogleAccounts = (options: {
  readonly google: GoogleConnections["Service"]
  readonly runs: RunQueries["Service"]
  readonly runId: string
  readonly grants: ReadonlyArray<GoogleAccountGrant> | null
  readonly mailDispatchId?: string | undefined
}): GoogleToolConnections => ({
  accounts: () =>
    options.google.accounts().flatMap((account) => {
      if (options.grants === null) return [account]
      const authorizations = account.authorizations.filter((authorization) =>
        options.grants?.some(
          (grant) => grant.account_id === account.id && grant.service === authorization.service
        )
      )
      return authorizations.length === 0 ? [] : [{ ...account, authorizations }]
    }),
  request: (request) =>
    options.google.request({
      ...request,
      access: {
        allowedAccountIds: () =>
          Effect.runPromise(
            options.runs
              .googleAccounts(options.runId, request.service, options.mailDispatchId)
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new GoogleConnectionError({
                      reason: "storage",
                      message: "Run account access is unavailable",
                      cause
                    })
                )
              )
          )
      }
    })
})

export const makeGoogleAccountListTool = (services: {
  readonly google: Pick<GoogleConnections["Service"], "accounts">
  readonly runs: RunQueries["Service"]
}): ServerTool =>
  defineServerTool({
    name: "google_accounts_list",
    summary: "Lists the Google accounts you connected.",
    discovery: { group: "email" },
    description:
      "List connected Google account ids and emails, with each service's status: ready, or needs_auth (reconnect in Settings before using that service). A run limited to certain accounts sees only those. Listing does not grant access or contact Google.",
    parameters: EMPTY_PARAMS,
    metadata: readToolMeta({
      display_name: "List Google accounts",
      source: "_app",
      destructive: false,
      approval_preview: "Check which Google accounts are connected."
    }),
    execute: async (_input, ctx) => {
      const run = await runEffect(services.runs.get(ctx.run.runId), ctx.signal)
      if (!run || run.sessionId !== ctx.run.sessionId) {
        throw toolRefusal(
          "This Run is required to list Google accounts",
          "Account discovery unavailable"
        )
      }
      const grants = new Map<GoogleServiceId, ReadonlyArray<string> | null>()
      for (const service of GoogleServiceIdSchema.literals) {
        grants.set(
          service,
          await runEffect(services.runs.googleAccounts(run.runId, service), ctx.signal)
        )
      }
      const accounts = services.google.accounts().flatMap((account) => {
        const authorizations = account.authorizations.filter((authorization) => {
          const allowed = grants.get(authorization.service)
          return allowed === null || allowed?.includes(account.id) === true
        })
        return authorizations.length === 0
          ? []
          : [
              {
                account_id: account.id,
                email: account.email,
                services: authorizations.map(({ service, status }) => ({ service, status }))
              }
            ]
      })
      return {
        result: JSON.stringify({ accounts }),
        preview: `${countOf(accounts.length, "Google account")}`,
        data: { accounts }
      }
    }
  })
