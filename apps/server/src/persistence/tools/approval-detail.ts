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

const D = APPROVAL_CARD_DETAIL
const L = APPROVAL_FIELD_LABEL
const NONE: ApprovalCardDetail = { kind: D.none }
const VERBS = ["Create", "Replace", "Edit"] as const
const FILE_PREVIEW = /^(Create|Replace|Edit) (\S.*)$/
const CONTINUED = / \d+$/u
const MAIL_FIELDS: ReadonlySet<string> = new Set(Object.values(MAIL_EDIT_FIELD))
const isMailField = (f: string): f is MailEditField => MAIL_FIELDS.has(f)
type Detail<K extends ApprovalCardDetail["kind"]> = Extract<
  ApprovalCardDetail,
  { readonly kind: K }
>

export const presentationText = (t: PresentationText | undefined): string | undefined =>
  t?.kind === PRESENTATION_TEXT.text ? t.text : undefined
export const fieldValue = (p: ApprovalPresentation, label: string): string | undefined =>
  p.fields.find((f) => f.label === label)?.value

const originHost = (v: string | undefined): string | undefined => {
  if (v === undefined || !URL.canParse(v)) return undefined
  const u = new URL(v)
  return u.origin === v ? u.host : undefined
}

const parseMailEdit = (p: ApprovalPresentation, subject: string): MailApprovalEdit | null => {
  const ed = p.editable
  if (ed.kind === EDITABLE_KIND.fixed) return null
  const bodyKey = ed.fields.includes(MAIL_EDIT_BODY_KEY.note)
    ? MAIL_EDIT_BODY_KEY.note
    : MAIL_EDIT_BODY_KEY.body
  const fields = ed.fields
    .map((f) => (f === MAIL_EDIT_BODY_KEY.note ? MAIL_EDIT_FIELD.body : f))
    .filter(isMailField)
  if (fields.length !== ed.fields.length) return null
  const asked = ed.arguments[bodyKey]
  const body = bodyKey === MAIL_EDIT_BODY_KEY.note && asked === undefined ? "" : asked
  const askedSubj = ed.arguments["subject"]
  if (
    typeof body !== "string" ||
    (fields.includes(MAIL_EDIT_FIELD.subject) && typeof askedSubj !== "string")
  )
    return null
  const omitted = ed.arguments["omit_attachments"]
  return {
    account: ed.kind === EDITABLE_KIND.mailDraft ? ed.account : null,
    fields,
    body_key: bodyKey,
    subject: typeof askedSubj === "string" ? askedSubj : subject,
    body,
    omit_attachments: Array.isArray(omitted)
      ? omitted.filter((n): n is number => typeof n === "number" && Number.isInteger(n) && n >= 0)
      : []
  }
}

const recipients = (p: ApprovalPresentation, label: "To" | "Cc"): ReadonlyArray<string> =>
  p.fields
    .filter((f) => f.label.replace(CONTINUED, "") === label)
    .flatMap((f) => f.value.split(",").map((a) => a.trim()))
    .filter(Boolean)

const parsePatchHunks = (
  diff: string
): ReadonlyArray<{ readonly after: string; readonly changed: number }> => {
  const hunks: Array<{ readonly after: string; readonly changed: number }> = []
  let [after, added, removed, open]: [Array<string>, number, number, boolean] = [[], 0, 0, false]
  const close = (): void => {
    if (open) hunks.push({ after: after.join("\n"), changed: Math.max(added, removed) })
    open = false
  }
  for (const line of diff.split(/\r?\n/u)) {
    if (line.startsWith("@@")) {
      close()
      ;[after, added, removed, open] = [[], 0, 0, true]
    } else if (
      line.startsWith("diff --git ") ||
      line.startsWith("--- ") ||
      line.startsWith("+++ ")
    ) {
      close()
    } else if (open && line !== "" && !line.startsWith("\\")) {
      if (line.startsWith("+")) {
        after.push(line.slice(1))
        added += 1
      } else if (line.startsWith("-")) removed += 1
      else if (line.startsWith(" ")) after.push(line.slice(1))
    }
  }
  close()
  return hunks
}

export const parseFileChange = (
  card: ToolDisplayCard | undefined,
  preview: string | null,
  diff: string | null
): { readonly headline: string; readonly detail: Detail<"file_change"> } | undefined => {
  if (card !== TOOL_DISPLAY_CARD.fileChange || preview === null || diff === null) return undefined
  const m = FILE_PREVIEW.exec(preview.trim())
  const verb = VERBS.find((v) => v === m?.[1])
  const path = m?.[2]
  if (verb === undefined || path === undefined) return undefined
  const name = path.split(/[\\/]/u).findLast(Boolean) ?? path
  const trimmed = path.replace(/[\\/]+$/u, "")
  const directory = trimmed.slice(0, Math.max(0, trimmed.length - name.length))
  const hunks = parsePatchHunks(diff)
  const headline = `${verb} ${name}?`
  if (verb === "Create") {
    const content = hunks.map((h) => h.after).join("\n")
    return content === ""
      ? undefined
      : {
          headline,
          detail: {
            kind: D.fileChange,
            mode: APPROVAL_FILE_CHANGE_MODE.created,
            name,
            directory,
            meta: `new file, ${countOf(content.split("\n").length, "line")}`,
            content
          }
        }
  }
  const changed = hunks.reduce((t, h) => t + h.changed, 0)
  return changed === 0
    ? undefined
    : {
        headline,
        detail: {
          kind: D.fileChange,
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
  presentation: p,
  fileChange
}: {
  readonly verifiesOutcome: boolean
  readonly mail: ToolDisplayMail | undefined
  readonly card: ToolDisplayCard | undefined
  readonly presentation: ApprovalPresentation | undefined
  readonly fileChange: Detail<"file_change"> | undefined
}): ApprovalCardDetail => {
  if (verifiesOutcome) return NONE
  if (card === TOOL_DISPLAY_CARD.fileChange && mail === undefined) return fileChange ?? NONE
  if (p === undefined) return NONE
  const fv = (label: string) => fieldValue(p, label)
  if (mail !== undefined) {
    if (p.body.kind !== PRESENTATION_BODY.body || p.body.label !== "Message") return NONE
    const [from, to] = [fv("From")?.trim() ?? "", recipients(p, "To")]
    if (from === "" || to.length === 0) return NONE
    const subject = fv("Subject")?.trim() ?? ""
    return {
      kind: D.mail,
      from,
      to,
      cc: recipients(p, "Cc"),
      subject,
      body: p.body.text,
      edit: parseMailEdit(p, subject)
    }
  }
  switch (card) {
    case TOOL_DISPLAY_CARD.command: {
      const [cwd, access] = [fv("CWD")?.trim() ?? "", fv("Access")?.trim() ?? ""]
      return cwd === "" || access === ""
        ? NONE
        : {
            kind: D.command,
            cwd,
            access,
            command: p.body.kind === PRESENTATION_BODY.body ? p.body.text : "",
            running: fv("Running") ?? null,
            warnings: p.fields.filter((f) => f.label === "Warning").map((f) => f.value)
          }
    }
    case TOOL_DISPLAY_CARD.siteSecret: {
      const [origin, name] = [fv(L.site), fv(L.secret)]
      if (!origin || !name || !URL.canParse(origin)) return NONE
      const u = new URL(origin)
      if (
        (u.protocol !== WEB_PROTOCOL.https && u.protocol !== WEB_PROTOCOL.http) ||
        u.origin !== origin
      )
        return NONE
      return { kind: D.siteSecret, origin, host: u.host, name, purpose: fv(L.reason) ?? null }
    }
    case TOOL_DISPLAY_CARD.vaultKeyUse:
    case TOOL_DISPLAY_CARD.vaultKeyAsk: {
      const name = fv(L.key)
      const addresses = (fv(L.sendTo) ?? "")
        .split(",")
        .map((a) => a.trim())
        .filter(Boolean)
      if (
        name === undefined ||
        addresses.length === 0 ||
        (card === TOOL_DISPLAY_CARD.vaultKeyAsk && !fitsCard(addresses))
      )
        return NONE
      return {
        kind: D.vaultKey,
        mode:
          card === TOOL_DISPLAY_CARD.vaultKeyUse
            ? APPROVAL_VAULT_KEY_MODE.use
            : APPROVAL_VAULT_KEY_MODE.ask,
        name,
        addresses,
        reason: fv(L.reason) ?? null
      }
    }
    case TOOL_DISPLAY_CARD.vaultCardPay:
    case TOOL_DISPLAY_CARD.vaultCardFrame: {
      const [cardLabel, cardId, shop, tabRef] = [fv(L.card), fv(L.cardId), fv(L.shop), fv(L.tab)]
      const shopHost = originHost(shop)
      if (!cardLabel || !cardId || !shop || !shopHost || !tabRef) return NONE
      const base = { card: cardLabel, card_id: cardId, shop, shop_host: shopHost, tab_ref: tabRef }
      if (card === TOOL_DISPLAY_CARD.vaultCardFrame) {
        const frame = fv(L.frame)
        const frameHost = originHost(frame)
        return frame && frameHost
          ? { ...base, kind: D.vaultCardFrame, frame, frame_host: frameHost }
          : NONE
      }
      const [amount, currency, ...rest] = (fv(L.amount) ?? "").split(" ")
      return amount && currency !== undefined && rest.length === 0
        ? { ...base, kind: D.vaultCardPay, amount, currency, reason: fv(L.reason) ?? null }
        : NONE
    }
    case TOOL_DISPLAY_CARD.calendar: {
      const account =
        p.fields.find((f) => f.label === "From" || f.label === "Account")?.value ?? null
      const heading =
        p.fields.find((f) => f.label === "Event") ??
        p.fields.find((f) => f.label === "Title" && f.from.kind === PREVIOUS_VALUE.none)
      return {
        kind: D.calendar,
        account,
        heading: heading?.value ?? presentationText(p.subject) ?? p.title,
        fields: p.fields.filter(
          (f) => f !== heading && !(account !== null && f.label === "Account")
        )
      }
    }
    case TOOL_DISPLAY_CARD.automation:
      return p.editable.kind !== EDITABLE_KIND.fixed ? { kind: D.automation } : NONE
    case TOOL_DISPLAY_CARD.fileChange:
    case TOOL_DISPLAY_CARD.siteGrant:
    case TOOL_DISPLAY_CARD.pagePatch:
    case undefined:
      return NONE
  }
}
