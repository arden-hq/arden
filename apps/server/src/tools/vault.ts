import { countOf, listWords } from "@arden-hq/std/count"
import { ADDRESSES_READ, fitsCard, keyName, readAddresses } from "@arden-hq/std/vault-key"
import { CONTACT_FIELD, CONTACT_FIELD_LABEL, CONTACT_FIELDS } from "@arden-hq/std/vault-contact"
import { APPROVAL_FIELD_LABEL, type ChatApprovalMode } from "@arden-hq/protocol/chat"
import { DECISION_WORD, PERMISSION_RULE_DECISION } from "@arden-hq/protocol/permissions"
import { Effect, Schema } from "effect"

import { BrowserClient, SiteSecretNameSchema, type BrowserOutput } from "../browser/service.js"
import {
  looksLikeSecret,
  VAULT_USE_KEY_TOOL,
  VaultKeys,
  VaultUnavailableError,
  type VaultKeysService,
  type VaultList
} from "../credentials/vault-keys.js"
import type { RunAuthority } from "../execution/authority.js"
import { PERSON_CARD, personCard } from "../execution/decide.js"
import { matchesVaultKey, readRunRules, ruleDecision } from "../execution/rules.js"
import { PermissionRules, type RuleDecision } from "../persistence/permissions/rules.js"
import {
  browserReadMeta,
  OriginSchema,
  originIssues,
  runBrowserForRun,
  tabOriginOf,
  TabRefSchema
} from "./browser-support.js"
import { defineServerTool, type ServerApprovalPrompt, type ServerTool } from "./define.js"
import type { ServerRunContext } from "./run-context.js"
import { toolRefusal } from "./tool-failure.js"
import {
  approvalCard,
  EMPTY_PARAMS,
  enc,
  optBool,
  params,
  readToolMeta,
  runEffect,
  strList
} from "./tool-kit.js"
import { cardLines, USE_DECISION, vaultCardTools } from "./vault-cards.js"

const KeyNameSchema = Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(64))
const ReasonSchema = Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(200))

const AskKeyParametersSchema = Schema.Struct({
  name: enc(
    KeyNameSchema,
    "A plain name for the service the key is for, as a person would say it: Todoist, OpenAI. Not a variable name."
  ),
  addresses: strList(
    "The service's API addresses the key may be sent to, from its documentation: hosts such as api.todoist.com, or a local address with its port such as localhost:11434. Arden sends the key nowhere else.",
    1,
    260,
    16,
    1
  ),
  reason: enc(
    ReasonSchema,
    "One short sentence for the user: what you need the key for. Never a secret."
  )
})

const AskSecretParametersSchema = Schema.Struct({
  tab_ref: TabRefSchema.annotate({
    description: "The tab showing the sign-in form, from browser_tabs or browser_open."
  }),
  origin: OriginSchema.annotate({
    description:
      "The tab's exact current origin, such as https://accounts.example.com, without a path. It must still match the tab."
  }),
  name: SiteSecretNameSchema.annotate({
    description:
      "Short lower_snake name for the secret, such as password. You use it later as browser_act secret."
  }),
  purpose: enc(ReasonSchema, "One short sentence for the user: what you will sign in to do."),
  replace: optBool(
    "true to ask again for a secret already saved under this name, for example after the site rejected it. Defaults to false."
  )
}).check(Schema.makeFilter((input) => originIssues(input.origin)))

type AskSecretInput = typeof AskSecretParametersSchema.Type
type KeyUse =
  | { readonly kind: typeof USE_DECISION.allowed }
  | { readonly kind: typeof USE_DECISION.ask }
  | { readonly kind: typeof USE_DECISION.refuse; readonly reason: "never" | "read_only" }

export const keyUseDecision = (input: {
  readonly answered: boolean
  readonly rule: RuleDecision | undefined
  readonly mode: ChatApprovalMode
}): KeyUse => {
  if (input.rule === PERMISSION_RULE_DECISION.never)
    return { kind: USE_DECISION.refuse, reason: "never" }
  if (input.answered || input.rule === PERMISSION_RULE_DECISION.allow)
    return { kind: USE_DECISION.allowed }
  return personCard(input.mode) === PERSON_CARD.readOnly
    ? { kind: USE_DECISION.refuse, reason: "read_only" }
    : { kind: USE_DECISION.ask }
}

const USE_REFUSAL: Readonly<Record<Extract<KeyUse, { kind: "refuse" }>["reason"], string>> = {
  never:
    "The user's rule says Arden never uses this key. Do not try another way; say what you needed it for.",
  read_only: "This run is read-only, so it may not use a saved key."
}
const SECRET_REFUSAL: Readonly<Record<"never_ask" | "read_only", string>> = {
  never_ask:
    "Not asked: in Never ask, Arden does not ask the user for a password. Tell the user they can sign in themselves in the browser with Take control, then carry on.",
  read_only: "Not asked: this run may not start a sign-in."
}

const findKey = (list: VaultList, name: string) =>
  list.keys.find((key) => key.name.toLowerCase() === name.toLowerCase())

const listOrRefuse = (vault: VaultKeysService): Promise<VaultList> =>
  vault.list().catch((cause: unknown) => {
    throw toolRefusal(
      cause instanceof VaultUnavailableError
        ? cause.message
        : "Arden could not read its Vault just now. Try again in a moment.",
      "Vault unavailable"
    )
  })

const refuseSecretShaped = (text: string, field: "reason" | "purpose" = "reason"): void => {
  if (!looksLikeSecret(text)) return
  if (field === "purpose")
    throw toolRefusal(
      "The purpose looks like it holds a secret. Write it again in plain words, with no password or token in it.",
      "Purpose refused"
    )
  throw toolRefusal(
    "The reason looks like it holds a secret. Write it again in plain words, with no key, password or token in it.",
    "Reason refused"
  )
}

const usable = (key: {
  readonly name: string
  readonly variable: string
  readonly addresses: ReadonlyArray<string>
}): string => {
  const first = key.addresses[0] ?? ""
  const url = /^(?:localhost|127\.|\[::1\])/.test(first)
    ? `http://${first}/...`
    : `https://${first}/...`
  return `You may use the ${key.name} key in this run's commands as $${key.variable}. The variable holds a stand-in, not the key: Arden swaps in the real key as the request leaves, only for ${listWords([...key.addresses])}, and only in a request header (for example curl -H "Authorization: Bearer $${key.variable}" ${url}). Run the command with access network or host; a sandboxed command has no network. Never print the variable or write it to a file: it is useless anywhere else, and the real key never reaches you.`
}

const vaultListText = (list: VaultList): { result: string; preview: string } => {
  const keys = list.keys.map(
    (key) => `- ${key.name}: $${key.variable}, sent only to ${key.addresses.join(", ")}`
  )
  const passwords = list.passwords.map(
    (saved) =>
      `- ${new URL(saved.site).host}: ${saved.name}${saved.userName === undefined ? "" : `, user name ${saved.userName}`}`
  )
  const cards = cardLines(list)
  const contacts = (list.contacts ?? []).map((contact) =>
    [
      `- ${contact.name}`,
      ...CONTACT_FIELDS.flatMap((field) =>
        field === CONTACT_FIELD.name || contact[field] === undefined
          ? []
          : [`  ${CONTACT_FIELD_LABEL[field]}: ${contact[field]}`]
      )
    ].join("\n")
  )
  const section = (items: ReadonlyArray<string>, empty: string, heading: string) =>
    items.length === 0 ? empty : [heading, ...items].join("\n")
  return {
    result: [
      section(keys, "Keys: none saved.", "Keys:"),
      section(passwords, "Site passwords: none saved.", "Site passwords (browser_act fills them):"),
      section(
        contacts,
        "Contact details: none saved.",
        "Contact details (type them into forms the user asked you to fill; never send them anywhere the user did not ask):"
      ),
      section(
        cards,
        "Cards: none saved.",
        "Cards (pay with vault_pay, then fill with browser_act card; you never see the number or the security code):"
      )
    ].join("\n\n"),
    preview: [
      countOf(list.keys.length, "key"),
      countOf(list.passwords.length, "password"),
      countOf(contacts.length, "contact"),
      countOf(cards.length, "card")
    ].join(", ")
  }
}

const savedUserName = (output: BrowserOutput, name: string): string | undefined => {
  const users = output.data?.["users"]
  if (typeof users !== "object" || users === null || Array.isArray(users)) return undefined
  const user: unknown = Object.entries(users).find(([key]) => key === name)?.[1]
  return typeof user === "string" && user.length > 0 ? user : undefined
}

const secretCard = (input: AskSecretInput): ServerApprovalPrompt => {
  const site = new URL(input.origin).host
  return approvalCard({
    preview: `Sign in to ${site}`,
    title: `Sign in to ${site}`,
    fields: [
      [APPROVAL_FIELD_LABEL.site, input.origin],
      [APPROVAL_FIELD_LABEL.secret, input.name],
      ["For", input.purpose]
    ],
    body: {
      label: "Password",
      text: "Type it on the card in the chat. Arden saves it for this site only."
    },
    approve_label: "Save password",
    reject_label: "Not now",
    data: { reviewer: "user", origin: input.origin, name: input.name }
  })
}

const makeBrowserAskSecretTool = (
  browser: BrowserClient["Service"],
  vault: VaultKeysService
): ServerTool => {
  const requireTabOn = async (
    input: AskSecretInput,
    run: ServerRunContext,
    signal: AbortSignal
  ) => {
    const tabs = await runBrowserForRun(browser, { run }, { type: "tabs" }, signal)
    if (tabOriginOf(tabs, input.tab_ref) !== input.origin)
      throw toolRefusal(
        "The tab is no longer on that site. Check browser_tabs and ask with the tab's current origin.",
        "Site changed"
      )
  }
  const saved = async (input: AskSecretInput, run: ServerRunContext, signal: AbortSignal) => {
    const output = await runBrowserForRun(
      browser,
      { run },
      { type: "site_secrets", origin: input.origin },
      signal
    )
    const names = output.data?.["names"]
    return Array.isArray(names) && names.includes(input.name)
      ? { userName: savedUserName(output, input.name) }
      : undefined
  }
  return defineServerTool({
    name: "browser_ask_secret",
    summary: "Asks you for a site password on a card; only that site gets it.",
    discovery: { group: "web_browser_sign_in" },
    description:
      "Ask the user for a password for the site open in a browser tab, on a secure card, when a sign-in form needs one. Never ask for a password in the chat. The user types it into the card; Arden saves it for that one site and you get only its name. If it is already saved, it returns at once; set replace to ask again. In Never ask or read-only runs it does not ask and says so. Then fill the password field with browser_act action fill and secret set to the name.",
    parameters: Schema.toStandardSchemaV1(AskSecretParametersSchema),
    metadata: browserReadMeta({
      action: "execute",
      display: [{ fact: "card", value: "site_secret" }],
      display_name: "Sign-in secret",
      approval_preview: "Ask for a password for this site.",
      approval_bypass: true,
      refuse_unattended: true,
      code_mode: false
    }),
    approvalRequirement: async (input, ctx) => {
      refuseSecretShaped(input.purpose, "purpose")
      await requireTabOn(input, ctx.run, ctx.signal)
      const isSaved = (await saved(input, ctx.run, ctx.signal)) !== undefined
      if (
        (isSaved && input.replace !== true) ||
        personCard(ctx.run.approvalMode) !== PERSON_CARD.ask
      )
        return undefined
      if (!vault.takeAsk(ctx.run.sessionId, ctx.toolCallId))
        throw toolRefusal(
          "You asked the user for passwords or keys 5 times in 5 minutes. Stop asking; tell the user they can sign in themselves in the browser with Take control.",
          "Too many asks"
        )
      return secretCard(input)
    },
    approvalPrompt: async (input, ctx) => {
      await requireTabOn(input, ctx.run, ctx.signal)
      return secretCard(input)
    },
    execute: async (input, ctx) => {
      refuseSecretShaped(input.purpose, "purpose")
      const held = await saved(input, ctx.run, ctx.signal)
      const card = personCard(ctx.run.approvalMode)
      if (ctx.approval === undefined && !(held !== undefined && input.replace !== true)) {
        if (card !== PERSON_CARD.ask) return { result: SECRET_REFUSAL[card], preview: "Not asked" }
        throw toolRefusal(
          "A site secret is asked only on the user's card.",
          "Asked only on the card"
        )
      }
      if (held === undefined)
        throw toolRefusal(
          `Nothing was saved for ${input.name} on ${input.origin}. Ask again only if the user wants to sign in.`,
          "Nothing saved"
        )
      const userHint =
        held.userName === undefined
          ? "No user name is saved with it."
          : `Its user name is ${held.userName}; when both fields are on the same page, pass username_target alongside secret on browser_act action fill to fill both atomically (or type it into the user name field yourself on an earlier step).`
      return {
        result: `Saved for ${input.origin} as ${input.name}. ${userHint} Fill the password field with browser_act action fill, secret ${input.name}, and a fresh node_ref. You will not see the value.`,
        preview: `Secret ${input.name} saved`
      }
    }
  })
}

const UNCHECKED_OUTPUT =
  "[Arden could not check this output for saved keys and passwords, so it is not shown.]"

export const vaultResultScrub = Effect.gen(function* () {
  const vault = yield* VaultKeys
  return (text: string): Promise<string> => vault.redact(text).catch(() => UNCHECKED_OUTPUT)
})

export const vaultTools = Effect.gen(function* () {
  const vault = yield* VaultKeys
  const rules = yield* PermissionRules
  const browser = yield* BrowserClient

  const ruleFor = async (authority: RunAuthority, keyId: string) => {
    const read = await runEffect(readRunRules(rules, authority)).catch(() => undefined)
    return read === undefined ? undefined : ruleDecision(read, matchesVaultKey(keyId))
  }

  const readAsk = (input: typeof AskKeyParametersSchema.Type) => {
    const name = keyName(input.name)
    const addresses = readAddresses(input.addresses.join(" "))
    if (name === undefined)
      throw toolRefusal("Give the key a plain name of up to 64 characters.", "Name refused")
    if (addresses.kind !== ADDRESSES_READ.ok)
      throw toolRefusal(
        "Each address must be a host such as api.todoist.com, or a local address with its port such as localhost:11434.",
        "Address refused"
      )
    if (!fitsCard(addresses.addresses))
      throw toolRefusal(
        "Suggest at most 3 addresses, each at most 80 characters: the service's main API hosts. The user can add more in Settings → Vault.",
        "Too many addresses"
      )
    refuseSecretShaped(input.reason)
    return { name, addresses: addresses.addresses, reason: input.reason }
  }

  return [
    defineServerTool({
      name: "vault_list",
      summary:
        "Lists your saved keys, site passwords and cards by name, never their values, and your contact details.",
      discovery: { group: "vault" },
      description:
        "List what the user keeps in Arden's Vault: API keys (name, the environment variable a command reads it from, and the addresses it may go to), saved site passwords (site, name and user name), contact details (name, email, phone and address, in full), and payment cards (brand, last 4 digits, expiry, name on card and billing address). Keys and passwords come without values: you cannot read them, and you never need to. Call it before a command that needs a key, then vault_use_key; ask for a missing key with vault_ask_key. Contact details are not secret: use them to fill in forms the user asked you to fill, typing them with the browser tools. Do not send them anywhere the user did not ask. Cards come without their number or security code: pay with vault_pay.",
      parameters: EMPTY_PARAMS,
      metadata: readToolMeta({
        display_name: "Vault",
        approval_preview:
          "List what the Vault holds: names, contact details in full, cards without their numbers.",
        source: "_system"
      }),
      execute: async () => vaultListText(await listOrRefuse(vault))
    }),
    defineServerTool({
      name: VAULT_USE_KEY_TOOL,
      summary: "Asks to use a saved key in commands; only its own addresses get it.",
      discovery: { group: "vault" },
      description:
        "Ask to use one of the user's saved API keys in this run's commands. The user allows it once, always in this Space, or denies; a rule may answer without asking. Once allowed, every later exec_command in this run gets the key's environment variable (vault_list names it) holding a stand-in value, and Arden puts the real key in as the request leaves for the key's own addresses. You never see the key. Give a reason in plain words; never put a key, password or token in it.",
      parameters: params({
        name: enc(KeyNameSchema, "The key's name exactly as vault_list shows it, such as Todoist."),
        reason: enc(
          ReasonSchema,
          "One short sentence for the user: what you will do with it, such as: You asked me to add “Renew passport” to your tasks. Never a key or any other secret."
        )
      }),
      metadata: readToolMeta({
        action: "execute",
        display: [{ fact: "card", value: "vault_key_use" }],
        display_name: "Use a key",
        approval_preview: "Use a saved key in this run's commands.",
        source: "_system",
        policy_scope: "external",
        code_mode: false
      }),
      approvalRequirement: async (input, ctx) => {
        refuseSecretShaped(input.reason)
        const key = findKey(await listOrRefuse(vault), input.name)
        if (key === undefined) return undefined
        const decision = keyUseDecision({
          answered: false,
          rule: await ruleFor(ctx.run.authority, key.id),
          mode: ctx.run.approvalMode
        })
        return decision.kind === USE_DECISION.ask
          ? approvalCard({
              preview: `Use your ${key.name} key`,
              title: `Use your ${key.name} key?`,
              fields: [
                [APPROVAL_FIELD_LABEL.key, key.name],
                [APPROVAL_FIELD_LABEL.sendTo, key.addresses.join(", ")],
                [APPROVAL_FIELD_LABEL.reason, input.reason]
              ],
              approve_label: DECISION_WORD.allowOnce,
              reject_label: DECISION_WORD.deny,
              data: { reviewer: "user", vault_key: key.name, vault_key_id: key.id }
            })
          : undefined
      },
      execute: async (input, ctx) => {
        refuseSecretShaped(input.reason)
        const key = findKey(await listOrRefuse(vault), input.name)
        if (key === undefined)
          throw toolRefusal(
            `No key named ${input.name} is saved. Check vault_list, or ask the user for it with vault_ask_key.`,
            "No such key"
          )
        const decision = keyUseDecision({
          answered: ctx.approval?.data?.["vault_key_id"] === key.id,
          rule: await ruleFor(ctx.run.authority, key.id),
          mode: ctx.run.approvalMode
        })
        if (decision.kind === USE_DECISION.refuse)
          throw toolRefusal(USE_REFUSAL[decision.reason], DECISION_WORD.denied)
        if (decision.kind === USE_DECISION.ask)
          throw toolRefusal("A key is allowed only on the user's card.", "Needs approval")
        vault.grant(ctx.run.runId, key.id)
        return { result: usable(key), preview: `${key.name} key allowed` }
      }
    }),
    defineServerTool({
      name: "vault_ask_key",
      summary: "Asks you to add a missing key on a card; the agent never sees it.",
      discovery: { group: "vault" },
      description:
        "Ask the user to add an API key that is not in the Vault yet, on a secure card in the chat where they paste it. Never ask for a key, password or token in the chat, and never ask the user to paste one into a message or a file. Check vault_list first; ask only for a key that is missing, with the service's API addresses and a reason in plain words. The addresses are a suggestion: the user sees them on the card and keeps, changes or removes them, and only what they keep is saved. Once the user saves it, this run may use it at once, as vault_use_key describes. In a run no one is watching it does not ask.",
      parameters: Schema.toStandardSchemaV1(AskKeyParametersSchema),
      metadata: readToolMeta({
        action: "execute",
        display: [{ fact: "card", value: "vault_key_ask" }],
        display_name: "Ask for a key",
        approval_preview: "Ask the user to add a key.",
        source: "_system",
        approval_bypass: true,
        refuse_unattended: true,
        policy_scope: "external",
        code_mode: false
      }),
      approvalRequirement: async (input, ctx) => {
        const ask = readAsk(input)
        if (findKey(await listOrRefuse(vault), ask.name) !== undefined) return undefined
        if (personCard(ctx.run.approvalMode) !== PERSON_CARD.ask) return undefined
        if (!vault.takeAsk(ctx.run.sessionId, ctx.toolCallId))
          throw toolRefusal(
            "You asked the user for keys or passwords 5 times in 5 minutes. Stop asking; say what you need and let the user add it in Settings → Vault.",
            "Too many asks"
          )
        return approvalCard({
          preview: `Add a ${ask.name} key`,
          title: `Add a ${ask.name} key`,
          fields: [
            [APPROVAL_FIELD_LABEL.key, ask.name],
            [APPROVAL_FIELD_LABEL.sendTo, ask.addresses.join(", ")],
            [APPROVAL_FIELD_LABEL.reason, ask.reason]
          ],
          approve_label: "Save key",
          reject_label: "Not now",
          data: { reviewer: "user", vault_key: ask.name }
        })
      },
      execute: async (input, ctx) => {
        const ask = readAsk(input)
        const key = findKey(await listOrRefuse(vault), ask.name)
        if (key !== undefined) {
          if (ctx.approval !== undefined) vault.grant(ctx.run.runId, key.id)
          return {
            result:
              ctx.approval === undefined
                ? `A key named ${key.name} is already saved. Use it with vault_use_key.`
                : `The user saved the ${key.name} key. ${usable(key)}`,
            preview: `${key.name} key saved`
          }
        }
        if (personCard(ctx.run.approvalMode) !== PERSON_CARD.ask)
          return {
            result:
              "Not asked: in this mode Arden does not ask the user for a key. Tell the user they can add it in Settings → Vault.",
            preview: "Not asked"
          }
        throw toolRefusal(
          `Nothing was saved for ${ask.name}. Ask again only if the user wants to add it.`,
          "Nothing saved"
        )
      }
    }),
    makeBrowserAskSecretTool(browser, vault),
    ...(yield* vaultCardTools)
  ]
})
