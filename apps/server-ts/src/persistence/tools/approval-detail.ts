import {
  APPROVAL_CARD_DETAIL,
  APPROVAL_FIELD_LABEL,
  APPROVAL_FILE_CHANGE_MODE,
  APPROVAL_VAULT_KEY_MODE,
  EDITABLE_KIND,
  MAIL_EDIT_BODY_KEY,
  MAIL_EDIT_FIELD,
  PRESENTATION_BODY,
  PRESENTATION_TEXT,
  PREVIOUS_VALUE,
  type ApprovalCardDetail,
  type ApprovalPresentation,
  type MailApprovalEdit,
  type MailEditBodyKey,
  type MailEditField,
  type PresentationText
} from "@arden-hq/protocol/chat"
import {
  TOOL_DISPLAY_CARD,
  type ToolDisplayCard,
  type ToolDisplayMail
} from "@arden-hq/protocol/tools"
import { countOf } from "@arden-hq/std/count"
import { WEB_PROTOCOL } from "@arden-hq/std/url"
import { fitsCard } from "@arden-hq/std/vault-key"

const FILE_CHANGE_VERB = {
  create: "Create",
  replace: "Replace",
  edit: "Edit"
} as const

type FileChangeVerb = (typeof FILE_CHANGE_VERB)[keyof typeof FILE_CHANGE_VERB]

const FILE_CHANGE_PREVIEW = /^(Create|Replace|Edit) (\S.*)$/

const COMMAND_FIELD_LABEL = Object.freeze({
  cwd: "CWD",
  access: "Access",
  running: "Running",
  warning: "Warning"
})

const DOCUMENT_FIELD_LABEL = Object.freeze({
  from: "From",
  to: "To",
  cc: "Cc",
  subject: "Subject",
  message: "Message",
  account: "Account",
  event: "Event",
  title: "Title"
})

const CONTINUED_FIELD = / \d+$/u

const MAIL_EDIT_FIELDS: ReadonlySet<string> = new Set(Object.values(MAIL_EDIT_FIELD))

const isMailEditField = (field: string): field is MailEditField => MAIL_EDIT_FIELDS.has(field)

export const presentationText = (text: PresentationText | undefined): string | undefined =>
  text?.kind === PRESENTATION_TEXT.text ? text.text : undefined

export const fieldValue = (presentation: ApprovalPresentation, label: string): string | undefined =>
  presentation.fields.find((field) => field.label === label)?.value

const originHost = (value: string | undefined): string | undefined => {
  if (value === undefined || !URL.canParse(value)) return undefined
  const url = new URL(value)
  return url.origin === value ? url.host : undefined
}

const parseCommandDetail = (
  presentation: ApprovalPresentation | undefined
):
  | Extract<ApprovalCardDetail, { readonly kind: typeof APPROVAL_CARD_DETAIL.command }>
  | undefined => {
  if (presentation === undefined) return undefined
  const cwd = fieldValue(presentation, COMMAND_FIELD_LABEL.cwd)?.trim() ?? ""
  const access = fieldValue(presentation, COMMAND_FIELD_LABEL.access)?.trim() ?? ""
  if (cwd === "" || access === "") return undefined
  return {
    kind: APPROVAL_CARD_DETAIL.command,
    cwd,
    access,
    command: presentation.body.kind === PRESENTATION_BODY.body ? presentation.body.text : "",
    running: fieldValue(presentation, COMMAND_FIELD_LABEL.running) ?? null,
    warnings: presentation.fields
      .filter((field) => field.label === COMMAND_FIELD_LABEL.warning)
      .map((field) => field.value)
  }
}

const parseSiteSecretDetail = (
  presentation: ApprovalPresentation | undefined
):
  | Extract<ApprovalCardDetail, { readonly kind: typeof APPROVAL_CARD_DETAIL.siteSecret }>
  | undefined => {
  if (presentation === undefined) return undefined
  const origin = fieldValue(presentation, APPROVAL_FIELD_LABEL.site)
  const name = fieldValue(presentation, APPROVAL_FIELD_LABEL.secret)
  if (origin === undefined || name === undefined || !URL.canParse(origin)) return undefined
  const url = new URL(origin)
  const web = url.protocol === WEB_PROTOCOL.https || url.protocol === WEB_PROTOCOL.http
  if (!web || url.origin !== origin) return undefined
  return {
    kind: APPROVAL_CARD_DETAIL.siteSecret,
    origin,
    host: url.host,
    name,
    purpose: fieldValue(presentation, APPROVAL_FIELD_LABEL.reason) ?? null
  }
}

const parseVaultKeyDetail = (
  card: typeof TOOL_DISPLAY_CARD.vaultKeyUse | typeof TOOL_DISPLAY_CARD.vaultKeyAsk,
  presentation: ApprovalPresentation | undefined
):
  | Extract<ApprovalCardDetail, { readonly kind: typeof APPROVAL_CARD_DETAIL.vaultKey }>
  | undefined => {
  if (presentation === undefined) return undefined
  const name = fieldValue(presentation, APPROVAL_FIELD_LABEL.key)
  const sendTo = fieldValue(presentation, APPROVAL_FIELD_LABEL.sendTo)
  if (name === undefined || sendTo === undefined) return undefined
  const addresses = sendTo
    .split(",")
    .map((address) => address.trim())
    .filter((address) => address.length > 0)
  if (addresses.length === 0) return undefined
  if (card === TOOL_DISPLAY_CARD.vaultKeyAsk && !fitsCard(addresses)) return undefined
  return {
    kind: APPROVAL_CARD_DETAIL.vaultKey,
    mode:
      card === TOOL_DISPLAY_CARD.vaultKeyUse
        ? APPROVAL_VAULT_KEY_MODE.use
        : APPROVAL_VAULT_KEY_MODE.ask,
    name,
    addresses,
    reason: fieldValue(presentation, APPROVAL_FIELD_LABEL.reason) ?? null
  }
}

const parseVaultCardDetail = (
  card: typeof TOOL_DISPLAY_CARD.vaultCardPay | typeof TOOL_DISPLAY_CARD.vaultCardFrame,
  presentation: ApprovalPresentation | undefined
):
  | Extract<
      ApprovalCardDetail,
      {
        readonly kind:
          | typeof APPROVAL_CARD_DETAIL.vaultCardPay
          | typeof APPROVAL_CARD_DETAIL.vaultCardFrame
      }
    >
  | undefined => {
  if (presentation === undefined) return undefined
  const cardLabel = fieldValue(presentation, APPROVAL_FIELD_LABEL.card)
  const cardId = fieldValue(presentation, APPROVAL_FIELD_LABEL.cardId)
  const shop = fieldValue(presentation, APPROVAL_FIELD_LABEL.shop)
  const shopHost = originHost(shop)
  const tabRef = fieldValue(presentation, APPROVAL_FIELD_LABEL.tab)
  if (
    cardLabel === undefined ||
    cardId === undefined ||
    shop === undefined ||
    shopHost === undefined ||
    tabRef === undefined
  )
    return undefined
  const base = {
    card: cardLabel,
    card_id: cardId,
    shop,
    shop_host: shopHost,
    tab_ref: tabRef
  }
  if (card === TOOL_DISPLAY_CARD.vaultCardFrame) {
    const frame = fieldValue(presentation, APPROVAL_FIELD_LABEL.frame)
    const frameHost = originHost(frame)
    if (frame === undefined || frameHost === undefined) return undefined
    return {
      ...base,
      kind: APPROVAL_CARD_DETAIL.vaultCardFrame,
      frame,
      frame_host: frameHost
    }
  }
  const [amount, currency, ...rest] = (
    fieldValue(presentation, APPROVAL_FIELD_LABEL.amount) ?? ""
  ).split(" ")
  if (amount === undefined || currency === undefined || amount === "" || rest.length > 0)
    return undefined
  return {
    ...base,
    kind: APPROVAL_CARD_DETAIL.vaultCardPay,
    amount,
    currency,
    reason: fieldValue(presentation, APPROVAL_FIELD_LABEL.reason) ?? null
  }
}

const omittedAttachments = (value: unknown): ReadonlyArray<number> =>
  Array.isArray(value)
    ? value.filter(
        (item): item is number => typeof item === "number" && Number.isInteger(item) && item >= 0
      )
    : []

const parseMailEdit = (
  presentation: ApprovalPresentation,
  subject: string
): MailApprovalEdit | null => {
  const editable = presentation.editable
  if (editable.kind === EDITABLE_KIND.fixed) return null
  const bodyKey: MailEditBodyKey = editable.fields.includes(MAIL_EDIT_BODY_KEY.note)
    ? MAIL_EDIT_BODY_KEY.note
    : MAIL_EDIT_BODY_KEY.body
  const fields = editable.fields
    .map((field) => (field === MAIL_EDIT_BODY_KEY.note ? MAIL_EDIT_FIELD.body : field))
    .filter(isMailEditField)
  if (fields.length !== editable.fields.length) return null
  const asked = editable.arguments[bodyKey]
  const body = bodyKey === MAIL_EDIT_BODY_KEY.note && asked === undefined ? "" : asked
  const askedSubject = editable.arguments["subject"]
  if (typeof body !== "string") return null
  if (fields.includes(MAIL_EDIT_FIELD.subject) && typeof askedSubject !== "string") return null
  return {
    account: editable.kind === EDITABLE_KIND.mailDraft ? editable.account : null,
    fields,
    body_key: bodyKey,
    subject: typeof askedSubject === "string" ? askedSubject : subject,
    body,
    omit_attachments: omittedAttachments(editable.arguments["omit_attachments"])
  }
}

const mailRecipients = (
  presentation: ApprovalPresentation,
  label: typeof DOCUMENT_FIELD_LABEL.to | typeof DOCUMENT_FIELD_LABEL.cc
): ReadonlyArray<string> =>
  presentation.fields
    .filter((field) => field.label.replace(CONTINUED_FIELD, "") === label)
    .flatMap((field) => field.value.split(",").map((address) => address.trim()))
    .filter((address) => address.length > 0)

const parseMailDetail = (
  presentation: ApprovalPresentation | undefined
): Extract<ApprovalCardDetail, { readonly kind: typeof APPROVAL_CARD_DETAIL.mail }> | undefined => {
  if (presentation === undefined) return undefined
  if (
    presentation.body.kind !== PRESENTATION_BODY.body ||
    presentation.body.label !== DOCUMENT_FIELD_LABEL.message
  )
    return undefined
  const from = fieldValue(presentation, DOCUMENT_FIELD_LABEL.from)?.trim() ?? ""
  const to = mailRecipients(presentation, DOCUMENT_FIELD_LABEL.to)
  if (from === "" || to.length === 0) return undefined
  const cc = mailRecipients(presentation, DOCUMENT_FIELD_LABEL.cc)
  const subject = fieldValue(presentation, DOCUMENT_FIELD_LABEL.subject)?.trim() ?? ""
  return {
    kind: APPROVAL_CARD_DETAIL.mail,
    from,
    to,
    cc,
    subject,
    body: presentation.body.text,
    edit: parseMailEdit(presentation, subject)
  }
}

const parseCalendarDetail = (
  presentation: ApprovalPresentation | undefined
):
  | Extract<ApprovalCardDetail, { readonly kind: typeof APPROVAL_CARD_DETAIL.calendar }>
  | undefined => {
  if (presentation === undefined) return undefined
  const account =
    presentation.fields.find(
      (field) =>
        field.label === DOCUMENT_FIELD_LABEL.from || field.label === DOCUMENT_FIELD_LABEL.account
    )?.value ?? null
  const headingField =
    presentation.fields.find((field) => field.label === DOCUMENT_FIELD_LABEL.event) ??
    presentation.fields.find(
      (field) =>
        field.label === DOCUMENT_FIELD_LABEL.title && field.from.kind === PREVIOUS_VALUE.none
    )
  const heading =
    headingField?.value ?? presentationText(presentation.subject) ?? presentation.title
  const fields = presentation.fields.filter(
    (field) =>
      field !== headingField && !(account !== null && field.label === DOCUMENT_FIELD_LABEL.account)
  )
  return {
    kind: APPROVAL_CARD_DETAIL.calendar,
    account,
    heading,
    fields
  }
}

const parsePatchHunks = (
  diff: string
): ReadonlyArray<{ readonly after: string; readonly changed: number }> => {
  const hunks: Array<{ readonly after: string; readonly changed: number }> = []
  let after: Array<string> = []
  let added = 0
  let removed = 0
  let open = false
  const close = (): void => {
    if (open) {
      hunks.push({ after: after.join("\n"), changed: Math.max(added, removed) })
    }
    open = false
  }
  for (const line of diff.split(/\r?\n/u)) {
    if (line.startsWith("@@")) {
      close()
      after = []
      added = 0
      removed = 0
      open = true
      continue
    }
    if (line.startsWith("diff --git ") || line.startsWith("--- ") || line.startsWith("+++ ")) {
      close()
      continue
    }
    if (!open || line === "" || line.startsWith("\\")) continue
    if (line.startsWith("+")) {
      after.push(line.slice(1))
      added += 1
    } else if (line.startsWith("-")) {
      removed += 1
    } else if (line.startsWith(" ")) {
      after.push(line.slice(1))
    }
  }
  close()
  return hunks
}

const fileChangeVerb = (word: string | undefined): FileChangeVerb | undefined =>
  Object.values(FILE_CHANGE_VERB).find((verb) => verb === word)

export const parseFileChange = (
  card: ToolDisplayCard | undefined,
  preview: string | null,
  diff: string | null
):
  | {
      readonly headline: string
      readonly detail: Extract<
        ApprovalCardDetail,
        { readonly kind: typeof APPROVAL_CARD_DETAIL.fileChange }
      >
    }
  | undefined => {
  if (card !== TOOL_DISPLAY_CARD.fileChange || preview === null || diff === null) return undefined
  const match = FILE_CHANGE_PREVIEW.exec(preview.trim())
  const verb = fileChangeVerb(match?.[1])
  const displayPath = match?.[2]
  if (verb === undefined || displayPath === undefined) return undefined
  const name = displayPath.split(/[\\/]/u).findLast((part) => part.length > 0) ?? displayPath
  const trimmed = displayPath.replace(/[\\/]+$/u, "")
  const directory = trimmed.slice(0, Math.max(0, trimmed.length - name.length))
  const hunks = parsePatchHunks(diff)
  const headline = `${verb} ${name}?`
  if (verb === FILE_CHANGE_VERB.create) {
    const content = hunks.map((hunk) => hunk.after).join("\n")
    if (content === "") return undefined
    const lines = content.split("\n").length
    return {
      headline,
      detail: {
        kind: APPROVAL_CARD_DETAIL.fileChange,
        mode: APPROVAL_FILE_CHANGE_MODE.created,
        name,
        directory,
        meta: `new file, ${countOf(lines, "line")}`,
        content
      }
    }
  }
  const changed = hunks.reduce((total, hunk) => total + hunk.changed, 0)
  if (changed === 0) return undefined
  return {
    headline,
    detail: {
      kind: APPROVAL_CARD_DETAIL.fileChange,
      mode: APPROVAL_FILE_CHANGE_MODE.changed,
      name,
      directory,
      meta: `${changed} ${changed === 1 ? "line changes" : "lines change"}`
    }
  }
}

export const computeApprovalDetail = ({
  verifiesOutcome,
  mail,
  card,
  presentation,
  fileChange
}: {
  readonly verifiesOutcome: boolean
  readonly mail: ToolDisplayMail | undefined
  readonly card: ToolDisplayCard | undefined
  readonly presentation: ApprovalPresentation | undefined
  readonly fileChange:
    | Extract<ApprovalCardDetail, { readonly kind: typeof APPROVAL_CARD_DETAIL.fileChange }>
    | undefined
}): ApprovalCardDetail => {
  if (verifiesOutcome) return { kind: APPROVAL_CARD_DETAIL.none }
  if (mail !== undefined)
    return parseMailDetail(presentation) ?? { kind: APPROVAL_CARD_DETAIL.none }
  switch (card) {
    case TOOL_DISPLAY_CARD.command:
      return parseCommandDetail(presentation) ?? { kind: APPROVAL_CARD_DETAIL.none }
    case TOOL_DISPLAY_CARD.fileChange:
      return fileChange ?? { kind: APPROVAL_CARD_DETAIL.none }
    case TOOL_DISPLAY_CARD.siteSecret:
      return parseSiteSecretDetail(presentation) ?? { kind: APPROVAL_CARD_DETAIL.none }
    case TOOL_DISPLAY_CARD.vaultKeyUse:
    case TOOL_DISPLAY_CARD.vaultKeyAsk:
      return parseVaultKeyDetail(card, presentation) ?? { kind: APPROVAL_CARD_DETAIL.none }
    case TOOL_DISPLAY_CARD.vaultCardPay:
    case TOOL_DISPLAY_CARD.vaultCardFrame:
      return parseVaultCardDetail(card, presentation) ?? { kind: APPROVAL_CARD_DETAIL.none }
    case TOOL_DISPLAY_CARD.calendar:
      return parseCalendarDetail(presentation) ?? { kind: APPROVAL_CARD_DETAIL.none }
    case TOOL_DISPLAY_CARD.automation:
      return presentation !== undefined && presentation.editable.kind !== EDITABLE_KIND.fixed
        ? { kind: APPROVAL_CARD_DETAIL.automation }
        : { kind: APPROVAL_CARD_DETAIL.none }
    case TOOL_DISPLAY_CARD.siteGrant:
    case TOOL_DISPLAY_CARD.pagePatch:
    case undefined:
      return { kind: APPROVAL_CARD_DETAIL.none }
  }
}
