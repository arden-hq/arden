import { listWords } from "@arden-hq/std/count"
import { APPROVAL_FIELD_LABEL, type ChatApprovalMode } from "@arden-hq/protocol/chat"
import { DECISION_WORD } from "@arden-hq/protocol/permissions"
import { Effect, Schema } from "effect"

import {
  BrowserClient,
  SITE_PERMISSION,
  SITE_PERMISSION_ANSWER,
  SitePermissionRequestRefSchema,
  SitePermissionSchema,
  type SitePermission
} from "../browser/service.js"
import { PERSON_CARD, personCard } from "../execution/decide.js"
import {
  browserOutput,
  browserWriteMeta,
  OriginSchema,
  originIssues,
  runBrowserForRun,
  TabRefSchema
} from "./browser-support.js"
import { defineServerTool } from "./define.js"
import { toolRefusal } from "./tool-failure.js"
import { approvalCard } from "./tool-kit.js"

const SITE_DECISION = { ask: "ask", answer: "answer", deny: "deny" } as const
const DENY_DEFERRED = "deferred"

type SitePermissionDecision =
  | { readonly kind: typeof SITE_DECISION.ask }
  | {
      readonly kind: typeof SITE_DECISION.answer
      readonly answer: typeof SITE_PERMISSION_ANSWER.once | typeof SITE_PERMISSION_ANSWER.always
    }
  | {
      readonly kind: typeof SITE_DECISION.deny
      readonly reason: typeof DENY_DEFERRED | "never_ask" | "read_only"
    }

export const sitePermissionDecision = (input: {
  readonly mode: ChatApprovalMode
  readonly permissions: ReadonlyArray<SitePermission>
  readonly approval: { readonly always: boolean } | undefined
}): SitePermissionDecision => {
  if (input.permissions.some((permission) => permission !== SITE_PERMISSION.location))
    return { kind: SITE_DECISION.deny, reason: DENY_DEFERRED }
  if (input.approval !== undefined)
    return {
      kind: SITE_DECISION.answer,
      answer: input.approval.always ? SITE_PERMISSION_ANSWER.always : SITE_PERMISSION_ANSWER.once
    }
  const card = personCard(input.mode)
  return card === PERSON_CARD.ask
    ? { kind: SITE_DECISION.ask }
    : { kind: SITE_DECISION.deny, reason: card }
}

const DENIAL: Readonly<
  Record<Extract<SitePermissionDecision, { kind: "deny" }>["reason"], string>
> = {
  deferred: "Denied: Arden's browser does not give sites the camera or microphone.",
  never_ask:
    "Denied: in Never ask, Arden does not turn on location for a site. Carry on without it; the user can allow it in the browser with Take control.",
  read_only: "Denied: this run may not change anything."
}

export const browserPermissionTools = Effect.gen(function* () {
  const browser = yield* BrowserClient
  return [
    defineServerTool({
      name: "browser_permission",
      summary: "Lets a browser page use your location, if you allow it.",
      discovery: { group: "web_browser" },
      description:
        "Ask the user to let a page in an Arden browser tab use the location. Call it only when a browser tool result reports a Permission request and the task needs it; pass its tab, request, origin and permissions exactly. A request that includes the camera or microphone is always refused. The user answers on a card: allow once, always for this site, or deny. In Never ask or read-only runs it denies without asking. A request you leave alone is denied when the page stops waiting.",
      parameters: Schema.toStandardSchemaV1(
        Schema.Struct({
          tab_ref: TabRefSchema.annotate({
            description:
              "The tab the permission request came from, as the browser tool result named it."
          }),
          request_ref: SitePermissionRequestRefSchema.annotate({
            description: "The request id from that result."
          }),
          origin: OriginSchema.annotate({
            description: "The origin that asked, exactly as the result named it."
          }),
          permissions: Schema.Array(SitePermissionSchema)
            .check(Schema.isMinLength(1), Schema.isMaxLength(3))
            .annotate({
              description: "Every permission the page asked for, as the result listed them."
            })
        }).check(Schema.makeFilter((input) => originIssues(input.origin)))
      ),
      metadata: browserWriteMeta({
        display: [{ fact: "card", value: "site_grant" }],
        display_name: "Site permission",
        approval_preview: "Let this site use your location.",
        default_approval: "ask",
        approval_bypass: true,
        refuse_unattended: true,
        idempotent: false,
        code_mode: false
      }),
      approvalRequirement: (input, ctx) => {
        if (
          sitePermissionDecision({
            mode: ctx.run.approvalMode,
            permissions: input.permissions,
            approval: undefined
          }).kind !== SITE_DECISION.ask
        )
          return undefined
        const site = new URL(input.origin).host
        const words = listWords(input.permissions)
        return approvalCard({
          preview: `${site} asks to use your ${words}`,
          title: `Let ${site} use your ${words}?`,
          fields: [[APPROVAL_FIELD_LABEL.site, input.origin]],
          approve_label: DECISION_WORD.allowOnce,
          reject_label: DECISION_WORD.deny,
          data: { reviewer: "user" }
        })
      },
      execute: async (input, ctx, effects) => {
        const decision = sitePermissionDecision({
          mode: ctx.run.approvalMode,
          permissions: input.permissions,
          approval:
            ctx.approval === undefined ? undefined : { always: ctx.approval.grantStanding === true }
        })
        if (decision.kind === SITE_DECISION.deny && decision.reason === DENY_DEFERRED)
          throw toolRefusal(DENIAL.deferred, DECISION_WORD.denied)
        if (decision.kind === SITE_DECISION.ask)
          throw toolRefusal(
            "A site permission is answered only on the user's card.",
            "Needs approval"
          )
        const output = await runBrowserForRun(
          browser,
          ctx,
          {
            type: "permission",
            tabRef: input.tab_ref,
            requestRef: input.request_ref,
            origin: input.origin,
            permissions: input.permissions,
            answer:
              decision.kind === SITE_DECISION.answer ? decision.answer : SITE_PERMISSION_ANSWER.deny
          },
          ctx.signal,
          { effects }
        )
        return decision.kind === SITE_DECISION.deny
          ? { ...browserOutput(output), result: DENIAL[decision.reason] }
          : browserOutput(output)
      }
    })
  ]
})
