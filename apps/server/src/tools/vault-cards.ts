import { isLoopbackHost, WEB_PROTOCOL } from "@arden-hq/std/url"
import { AMOUNT_READ, cardTitle, readAmount } from "@arden-hq/std/vault-card"
import { APPROVAL_FIELD_LABEL, type ChatApprovalMode } from "@arden-hq/protocol/chat"
import { DECISION_WORD } from "@arden-hq/protocol/permissions"
import { Effect, Schema } from "effect"

import { BrowserClient, CardFillFieldSchema } from "../browser/service.js"
import {
  looksLikeSecret,
  VaultKeys,
  type VaultKeysService,
  type VaultList
} from "../credentials/vault-keys.js"
import { namedPublicRef } from "../persistence/public-ref.js"
import { PERSON_CARD, personCard } from "../execution/decide.js"
import { nodeRefSchema, SnapshotRefSchema } from "./browser-parameters.js"
import {
  browserWriteMeta,
  claimObservedRevision,
  OriginSchema,
  originIssues,
  ProfileRefSchema,
  runBrowserForRun,
  tabOriginOf,
  TabRefSchema
} from "./browser-support.js"
import { defineServerTool, type ServerTool } from "./define.js"
import { toolRefusal } from "./tool-failure.js"
import { approvalCard, readToolMeta, strField } from "./tool-kit.js"

const APPROVAL_MINUTES = 10
const READ_ONLY = "This run is read-only, so it may not pay."
const ReasonSchema = Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(200))

const shopIssues = (value: string, path: string): Array<Schema.FilterIssue> => {
  if (!URL.canParse(value)) return [{ path: [path], issue: "must be an exact https origin" }]
  const url = new URL(value)
  const secure =
    url.protocol === WEB_PROTOCOL.https ||
    (url.protocol === WEB_PROTOCOL.http && isLoopbackHost(url.hostname))
  return url.origin === value && secure
    ? []
    : [{ path: [path], issue: "must be an exact https origin without a path" }]
}

type Card = NonNullable<VaultList["cards"]>[number]

export const USE_DECISION = { allowed: "allowed", ask: "ask", refuse: "refuse" } as const
type PayUse =
  | { readonly kind: typeof USE_DECISION.allowed }
  | { readonly kind: typeof USE_DECISION.ask }
  | { readonly kind: typeof USE_DECISION.refuse }

export const payDecision = (input: {
  readonly answered: boolean
  readonly mode: ChatApprovalMode
}): PayUse => {
  if (personCard(input.mode) === PERSON_CARD.readOnly) return { kind: USE_DECISION.refuse }
  return input.answered ? { kind: USE_DECISION.allowed } : { kind: USE_DECISION.ask }
}

export const frameThere = (checked: {
  readonly data?: Record<string, unknown> | undefined
}): boolean => checked.data?.["matches"] === true

const host = (origin: string): string => new URL(origin).host

const amountText = (input: { readonly amount: string; readonly currency: string }): string => {
  const read = readAmount(input.amount, input.currency)
  if (read.kind !== AMOUNT_READ.ok)
    throw toolRefusal(
      "Give the amount as a plain number above zero with at most the currency's decimals (84.20), and the currency as its three-letter code (USD).",
      "Amount refused"
    )
  return read.text
}

export const cardRef = (card: Card): string => namedPublicRef(cardTitle(card), card.id)

export const findCard = (list: VaultList, given: string): Card => {
  const cards = list.cards ?? []
  const byRef = cards.filter((saved) => cardRef(saved) === given)
  const named = byRef.length > 0 ? byRef : cards.filter((saved) => cardTitle(saved) === given)
  const [card, ...others] = named
  if (card === undefined)
    throw toolRefusal(
      "No saved card has that name. Check vault_list; if the user has no card saved, tell them they can add one in Settings → Vault.",
      "No such card"
    )
  if (others.length > 0)
    throw toolRefusal(
      "More than one saved card has that name. Name the one to use by its ref from vault_list.",
      "Card is ambiguous"
    )
  return card
}

const listOrRefuse = (vault: VaultKeysService): Promise<VaultList> =>
  vault.list().catch(() => {
    throw toolRefusal(
      "Arden could not read its Vault just now. Try again in a moment.",
      "Vault unavailable"
    )
  })

const requirePayableCard = async (
  vault: VaultKeysService,
  cardId: string,
  mode: ChatApprovalMode
): Promise<Card> => {
  const card = findCard(await listOrRefuse(vault), cardId)
  if (payDecision({ answered: false, mode }).kind === USE_DECISION.refuse)
    throw toolRefusal(READ_ONLY, DECISION_WORD.denied)
  return card
}

const refuseSecretShaped = (reason: string): void => {
  if (looksLikeSecret(reason) || /[0-9][0-9 -]{11,}[0-9]/.test(reason))
    throw toolRefusal(
      "The reason looks like it holds a secret or a card number. Write it again in plain words.",
      "Reason refused"
    )
}

const cardActionMeta = (
  display_name: string,
  card: "vault_card_pay" | "vault_card_frame",
  approval_preview: string
) =>
  readToolMeta({
    action: "execute",
    display: [{ fact: "card", value: card }],
    display_name,
    approval_preview,
    source: "_system",
    concurrency_group: "browser",
    policy_scope: "external",
    code_mode: false
  })

export const CheckoutParametersSchema = Schema.Struct({
  tab_ref: TabRefSchema.annotate({ description: "The checkout's tab, as on vault_pay." }),
  profile_ref: ProfileRefSchema.annotate({
    description: "The tab's profile_ref from its snapshot."
  }),
  origin: OriginSchema.annotate({ description: "The shop's exact origin, as on vault_pay." }),
  snapshot_ref: SnapshotRefSchema,
  card: strField("The card, as on vault_pay.", 1, 100),
  fields: Schema.Array(
    Schema.Struct({
      node_ref: nodeRefSchema("The card field's ref in that snapshot."),
      field: CardFillFieldSchema.annotate({
        description:
          "Which of the card's fields it is: number, expiry (one field, or the month and then the year field), security_code, or name."
      })
    })
  )
    .check(Schema.isMinLength(1), Schema.isMaxLength(6))
    .annotate({ description: "The card fields, in the order to type them." }),
  pay_node_ref: nodeRefSchema("The ref of the shop's own Pay button in that snapshot.")
}).check(Schema.makeFilter((input) => originIssues(input.origin)))

export const vaultCardTools = Effect.gen(function* () {
  const vault = yield* VaultKeys
  const browser = yield* BrowserClient
  const tools: ReadonlyArray<ServerTool> = [
    defineServerTool({
      name: "vault_pay",
      summary:
        "Asks you to pay at a shop with a saved card, with Touch ID; the agent never sees the card.",
      discovery: { group: "vault" },
      description:
        "Ask the user to pay at a shop's checkout with one of their saved cards (vault_list lists them by brand, last 4 digits and expiry). The user approves on a card in the chat with Touch ID; a payment always needs them, so with nobody there the card waits. Call it on the checkout page, once the order and its total are final, with the total and currency the page shows. Arden cannot check the amount against the page, so give exactly what the page says. Before asking, fill every other field of the checkout (name, address, postcode, any field in the payment frame that is not the card). Once approved, take one snapshot and call vault_checkout with the refs of the card fields and of the Pay button: Arden types the card and clicks Pay in one call. You never see the number or the security code. From then on the tab belongs to the user and Arden cannot read or use it: ask the user whether the payment went through and what the shop asks for, if anything (for example a code from the bank). Never type a card number or a security code yourself, never ask for one in the chat, and never pay with a card the user did not save.",
      parameters: Schema.toStandardSchemaV1(
        Schema.Struct({
          card: strField(
            "The card as vault_list names it, such as Visa ending 4242, or its ref when two cards share that name.",
            1,
            100
          ),
          amount: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(16)).annotate({
            description:
              "The total the shop's page shows for this order, as a plain number such as 84.20. Arden cannot check it against the page; give exactly what the page says."
          }),
          currency: Schema.String.check(Schema.isPattern(/^[A-Za-z]{3}$/u)).annotate({
            description: "The three-letter currency code the page charges in, such as USD or EUR."
          }),
          shop: OriginSchema.annotate({
            description:
              "The tab's exact current origin, such as https://www.booking.com, without a path. It must match the tab."
          }),
          tab_ref: TabRefSchema.annotate({ description: "The tab showing the checkout." }),
          reason: ReasonSchema.pipe(
            Schema.annotateEncoded({
              description:
                "One short sentence for the user: what the payment is for, such as: You asked me to book the Lisbon hotel for 12 December. Never a card number or any other secret."
            })
          )
        }).check(Schema.makeFilter((input) => shopIssues(input.shop, "shop")))
      ),
      metadata: cardActionMeta(
        "Pay with a card",
        "vault_card_pay",
        "Pay at a shop with a saved card."
      ),
      approvalRequirement: async (input, ctx) => {
        refuseSecretShaped(input.reason)
        const card = await requirePayableCard(vault, input.card, ctx.run.approvalMode)
        const tabs = await runBrowserForRun(browser, { run: ctx.run }, { type: "tabs" }, ctx.signal)
        if (tabOriginOf(tabs, input.tab_ref) !== input.shop)
          throw toolRefusal(
            "The tab is not on that shop. Check browser_tabs and ask with the tab's current origin.",
            "Shop changed"
          )
        const amount = amountText(input)
        return approvalCard({
          preview: `Pay ${amount} at ${host(input.shop)}`,
          title: `Pay ${amount} at ${host(input.shop)}?`,
          fields: [
            [APPROVAL_FIELD_LABEL.card, cardTitle(card)],
            [APPROVAL_FIELD_LABEL.reason, input.reason],
            [APPROVAL_FIELD_LABEL.amount, `${input.amount.trim()} ${input.currency.toUpperCase()}`],
            [APPROVAL_FIELD_LABEL.shop, input.shop],
            [APPROVAL_FIELD_LABEL.tab, input.tab_ref],
            [APPROVAL_FIELD_LABEL.cardId, card.id]
          ],
          approve_label: "Pay with Touch ID",
          reject_label: DECISION_WORD.deny,
          data: { reviewer: "user", vault_card_id: card.id }
        })
      },
      execute: async (input, ctx) => {
        refuseSecretShaped(input.reason)
        const card = findCard(await listOrRefuse(vault), input.card)
        const decision = payDecision({
          answered: ctx.approval?.data?.["vault_card_id"] === card.id,
          mode: ctx.run.approvalMode
        })
        if (decision.kind === USE_DECISION.refuse)
          throw toolRefusal(READ_ONLY, DECISION_WORD.denied)
        if (decision.kind === USE_DECISION.ask)
          throw toolRefusal("A payment is allowed only on the user's card.", "Needs approval")
        return {
          result: `The user approved the payment with Touch ID. For the next ${APPROVAL_MINUTES} minutes, while ${input.tab_ref} stays on ${input.shop}, Arden types the ${cardTitle(card)} card for you with vault_checkout. Fill every other field of the checkout first (name, address, postcode, email, and any field inside the payment frame that is not the card, such as a postcode there), and choose expiry lists with select. Then take one browser_snapshot. From that snapshot, call vault_checkout once with card "${cardRef(card)}", the refs of the card fields (number, expiry, security_code, name: an expiry split in two takes the month field and then the year field) and the ref of the shop's Pay button. Arden types the card and clicks Pay in that one call. From the first character typed, the tab belongs to the user: Arden cannot read or use it any more, and you cannot confirm the payment. Ask the user whether it went through, and what the shop says if it asks for anything more (for example a code from the bank). Never claim it succeeded, and never ask for a card number or a code in the chat. You never see the number or the security code. If a card field sits in a payment frame Arden does not know, vault_checkout says so before typing anything; ask with vault_allow_payment_frame, then call it again.`,
          preview: `${cardTitle(card)} allowed`,
          data: { card_title: cardTitle(card), amount: amountText(input), shop: host(input.shop) }
        }
      }
    }),
    defineServerTool({
      name: "vault_allow_payment_frame",
      summary: "Asks whether a payment form from an unknown company may get your card.",
      discovery: { group: "vault" },
      description:
        "Ask the user whether a saved card may be typed into a payment frame from an address Arden does not know, after vault_checkout refused for that reason and named the frame. Only during a payment the user approved with vault_pay. The user allows it once or denies; then call vault_checkout again.",
      parameters: Schema.toStandardSchemaV1(
        Schema.Struct({
          card: strField("The card, as on vault_pay.", 1, 100),
          frame: OriginSchema.annotate({
            description: "The payment frame's origin exactly as browser_act's refusal named it."
          }),
          shop: OriginSchema.annotate({ description: "The shop's origin, as on vault_pay." }),
          tab_ref: TabRefSchema.annotate({ description: "The checkout's tab, as on vault_pay." })
        }).check(
          Schema.makeFilter((input) => [
            ...shopIssues(input.shop, "shop"),
            ...shopIssues(input.frame, "frame")
          ])
        )
      ),
      metadata: cardActionMeta(
        "Payment frame",
        "vault_card_frame",
        "Let a payment frame get a saved card."
      ),
      approvalRequirement: async (input, ctx) => {
        const card = await requirePayableCard(vault, input.card, ctx.run.approvalMode)
        const checked = await runBrowserForRun(
          browser,
          { run: ctx.run },
          { type: "card_frame", tabRef: input.tab_ref, shop: input.shop, frame: input.frame },
          ctx.signal
        )
        if (!frameThere(checked))
          throw toolRefusal(
            `The focused card field is not in a frame from ${input.frame} placed directly in ${input.shop}. Ask only about the frame vault_checkout names.`,
            "Frame not found"
          )
        return approvalCard({
          preview: `Give your card to ${host(input.frame)}`,
          title: `Give your card to ${host(input.frame)}?`,
          fields: [
            [APPROVAL_FIELD_LABEL.card, cardTitle(card)],
            [APPROVAL_FIELD_LABEL.frame, input.frame],
            [APPROVAL_FIELD_LABEL.shop, input.shop],
            [APPROVAL_FIELD_LABEL.tab, input.tab_ref],
            [APPROVAL_FIELD_LABEL.cardId, card.id]
          ],
          approve_label: DECISION_WORD.allowOnce,
          reject_label: DECISION_WORD.deny,
          data: { reviewer: "user", vault_card_id: card.id }
        })
      },
      execute: async (input, ctx) => {
        const card = findCard(await listOrRefuse(vault), input.card)
        if (ctx.approval?.data?.["vault_card_id"] !== card.id)
          throw toolRefusal("A payment frame is allowed only on the user's card.", "Needs approval")
        return {
          result: `The user allowed ${host(input.frame)} to get the ${cardTitle(card)} card for this payment. Call vault_checkout again.`,
          preview: `${host(input.frame)} allowed`
        }
      }
    }),
    defineServerTool({
      name: "vault_checkout",
      summary: "Types your saved card into the checkout and clicks Pay; the agent never sees it.",
      discovery: { group: "vault" },
      description:
        "Type a saved card into the checkout and click the shop's Pay button, in one call, after the user approved vault_pay for this card and this tab. Take one browser_snapshot after every other field is filled; give the refs of the card fields and of the Pay button from it. Arden checks every card field before typing any, then types them and clicks Pay; you never see the number or the security code. From the first character typed, the tab belongs to the user: Arden cannot read or use it any more, only close it. Then ask the user whether the payment went through, and what the shop says if it asks for anything more (for example a code from the bank). Never claim the payment succeeded.",
      parameters: Schema.toStandardSchemaV1(CheckoutParametersSchema),
      metadata: browserWriteMeta({
        display_name: "Pay at the shop",
        approval_preview: "Type the saved card and click Pay.",
        approval_bypass: true,
        code_mode: false
      }),
      execute: async (input, ctx, effects) => {
        const expectedRevision = claimObservedRevision(
          ctx.run.browserObservations,
          input.tab_ref,
          input.snapshot_ref,
          ctx.toolCallId
        )
        const output = await runBrowserForRun(
          browser,
          ctx,
          {
            type: "card_checkout",
            tabRef: input.tab_ref,
            profileRef: input.profile_ref,
            origin: input.origin,
            expectedRevision,
            card: findCard(await listOrRefuse(vault), input.card).id,
            fields: input.fields.map((item) => ({ nodeRef: item.node_ref, field: item.field })),
            payRef: input.pay_node_ref
          },
          ctx.signal,
          { effects }
        )
        return { result: output.result, preview: output.preview }
      }
    })
  ]
  return tools
})

export const cardLines = (list: VaultList): ReadonlyArray<string> =>
  (list.cards ?? []).map(
    (card) =>
      `- ${cardTitle(card)} (ref ${cardRef(card)}): expires ${card.expiry}, name on card ${card.nameOnCard}${card.billingName === undefined ? "" : `, billing address: ${card.billingName}'s contact details`}`
  )
