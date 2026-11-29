import {
  APPROVAL_PRESENTATION_LIMITS,
  EDITABLE_KIND,
  IMAGE_RING,
  INLINE_IMAGE_PATTERN,
  NEEDS_GRANT,
  PRESENTATION_BODY,
  PRESENTATION_IMAGE,
  PRESENTATION_TEXT,
  PREVIOUS_VALUE,
  type ApprovalAttachment,
  type ApprovalPresentation,
  type ApprovalPresentationEditable,
  type ApprovalPresentationGrant,
  type PresentationText,
  type PreviousValue
} from "@arden-hq/protocol/chat"
import { ApprovalAttachmentSchema } from "@arden-hq/protocol/effect/chat"
import { GoogleGrantSchema } from "@arden-hq/protocol/effect/google"
import { isRecord } from "@arden-hq/std/json"
import { cutText } from "@arden-hq/std/text"
import { Option, Schema } from "effect"
import type { JsonObject } from "../json.js"

const LIM = APPROVAL_PRESENTATION_LIMITS
const EditableArgs = Schema.Record(Schema.String, Schema.Json)
const INVISIBLE =
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF]/gu

export interface ApprovalFieldDraft {
  readonly label: string
  readonly value: string
  readonly from?: string
}

interface ApprovalBodyDraft {
  readonly label: string
  readonly text: string
  readonly before?: string
}

interface ApprovalImageDraft {
  readonly src: string
  readonly width: number
  readonly height: number
  readonly ring?: {
    readonly x: number
    readonly y: number
    readonly width: number
    readonly height: number
  }
}

export interface ApprovalPresentationDraft {
  readonly attachments?: ReadonlyArray<ApprovalAttachment>
  readonly title: string
  readonly subject?: string
  readonly fields: ReadonlyArray<ApprovalFieldDraft>
  readonly body?: ApprovalBodyDraft
  readonly approve_label?: string
  readonly reject_label?: string
  readonly note?: string
  readonly why?: string
  readonly grant_label?: string
  readonly grant_rule?: string
  readonly needs_grant?: ApprovalPresentationGrant
  readonly editable?: ApprovalPresentationEditable
  readonly image?: ApprovalImageDraft
}

const txt = (v: string | undefined): PresentationText =>
  v === undefined ? { kind: PRESENTATION_TEXT.none } : { kind: PRESENTATION_TEXT.text, text: v }
const prev = (v: string | undefined): PreviousValue =>
  v === undefined ? { kind: PREVIOUS_VALUE.none } : { kind: PREVIOUS_VALUE.previous, text: v }

export const wireApprovalPresentation = (d: ApprovalPresentationDraft): ApprovalPresentation => ({
  attachments: d.attachments ?? [],
  title: d.title,
  subject: txt(d.subject),
  fields: d.fields.map((f) => ({ label: f.label, value: f.value, from: prev(f.from) })),
  body:
    d.body === undefined
      ? { kind: PRESENTATION_BODY.none }
      : {
          kind: PRESENTATION_BODY.body,
          label: d.body.label,
          text: d.body.text,
          before: prev(d.body.before)
        },
  approve_label: txt(d.approve_label),
  reject_label: txt(d.reject_label),
  note: txt(d.note),
  why: txt(d.why),
  grant_label: txt(d.grant_label),
  grant_rule: txt(d.grant_rule),
  needs_grant:
    d.needs_grant === undefined
      ? { kind: NEEDS_GRANT.none }
      : { kind: NEEDS_GRANT.needed, ...d.needs_grant },
  editable: d.editable ?? { kind: EDITABLE_KIND.fixed },
  image:
    d.image === undefined
      ? { kind: PRESENTATION_IMAGE.none }
      : {
          kind: PRESENTATION_IMAGE.image,
          src: d.image.src,
          width: d.image.width,
          height: d.image.height,
          ring:
            d.image.ring === undefined
              ? { kind: IMAGE_RING.unmarked }
              : { kind: IMAGE_RING.marked, ...d.image.ring }
        }
})

export const storedApprovalPresentation = (v: unknown): ApprovalPresentation | undefined => {
  const draft = cleanApprovalDraft(v)
  return draft === undefined ? undefined : wireApprovalPresentation(draft)
}

const inline = (v: unknown, max: number): string | undefined => {
  if (typeof v !== "string") return undefined
  const s = v.replace(INVISIBLE, "").replace(/\s+/gu, " ").trim()
  return s.length === 0 ? undefined : cutText(s, max)
}

const bodyText = (v: unknown): string | undefined => {
  if (typeof v !== "string") return undefined
  const s = v.replace(/\r\n?/gu, "\n").replace(INVISIBLE, "")
  return s.trim().length === 0 ? undefined : cutText(s, LIM.bodyText, { suffix: "\n… [truncated]" })
}

const INLINE_KEYS = [
  ["subject", LIM.subject],
  ["approve_label", LIM.decisionLabel],
  ["reject_label", LIM.decisionLabel],
  ["note", LIM.note],
  ["why", LIM.why],
  ["grant_label", LIM.decisionLabel],
  ["grant_rule", LIM.grantRule]
] as const

export const cleanApprovalDraft = (v: unknown): ApprovalPresentationDraft | undefined => {
  if (!isRecord(v)) return undefined
  const title = inline(v.title, LIM.title)
  if (title === undefined || !Array.isArray(v.fields)) return undefined
  const fields = v.fields.slice(0, LIM.fields).flatMap((raw): Array<ApprovalFieldDraft> => {
    if (!isRecord(raw)) return []
    const [label, fieldVal, from] = [
      inline(raw.label, LIM.fieldLabel),
      inline(raw.value, LIM.fieldValue),
      inline(raw.from, LIM.fieldValue)
    ]
    return label && fieldVal
      ? [{ label, value: fieldVal, ...(from === undefined ? {} : { from }) }]
      : []
  })
  const draft: { -readonly [K in keyof ApprovalPresentationDraft]: ApprovalPresentationDraft[K] } =
    { title, fields }
  for (const [k, max] of INLINE_KEYS) {
    const cleaned = inline(v[k], max)
    if (cleaned !== undefined) draft[k] = cleaned
  }
  if (Array.isArray(v.attachments)) {
    draft.attachments = v.attachments.slice(0, 500).map((raw): ApprovalAttachment => {
      const item = isRecord(raw) ? raw : {}
      const name = inline(item.name, 512) ?? "Unnamed file"
      const media_type = inline(item.media_type, 256) ?? "application/octet-stream"
      const dec = Schema.decodeUnknownOption(ApprovalAttachmentSchema)({
        ...item,
        name,
        media_type
      })
      return Option.isSome(dec)
        ? dec.value
        : {
            kind: "link",
            name,
            media_type,
            url: typeof item.url === "string" ? cutText(item.url, 8192) : ""
          }
    })
  }
  if (isRecord(v.body)) {
    const [label, text, before] = [
      inline(v.body.label, LIM.bodyLabel),
      bodyText(v.body.text),
      bodyText(v.body.before)
    ]
    if (label && text) draft.body = { label, text, ...(before === undefined ? {} : { before }) }
  }
  if (isRecord(v.needs_grant)) {
    const grant = Schema.decodeUnknownOption(GoogleGrantSchema)(v.needs_grant.grant)
    const account = inline(v.needs_grant.account, LIM.fieldValue)
    if (Option.isSome(grant) && account !== undefined)
      draft.needs_grant = { grant: grant.value, account }
  }
  if (isRecord(v.editable) && Array.isArray(v.editable.fields) && isRecord(v.editable.arguments)) {
    const eFields = v.editable.fields.filter((f): f is string => typeof f === "string")
    const encoded = JSON.stringify(v.editable.arguments)
    if (
      eFields.length > 0 &&
      eFields.length <= LIM.editableFields &&
      encoded.length <= LIM.editableArguments
    ) {
      const decoded = Schema.decodeUnknownOption(Schema.fromJsonString(EditableArgs))(encoded)
      if (Option.isSome(decoded)) {
        const account = inline(v.editable.account, LIM.fieldValue)
        draft.editable =
          account === undefined
            ? { kind: EDITABLE_KIND.arguments, fields: eFields, arguments: decoded.value }
            : { kind: EDITABLE_KIND.mailDraft, fields: eFields, arguments: decoded.value, account }
      }
    }
  }
  if (isRecord(v.image)) {
    const { src, width, height, ring } = v.image
    const side = (n: unknown): n is number =>
      typeof n === "number" && Number.isInteger(n) && n > 0 && n <= LIM.imageSide
    if (
      typeof src === "string" &&
      src.length <= LIM.imageSrc &&
      INLINE_IMAGE_PATTERN.test(src) &&
      side(width) &&
      side(height)
    ) {
      const f = (n: unknown): n is number => typeof n === "number" && n >= 0 && n <= 1
      const marked =
        isRecord(ring) && f(ring.x) && f(ring.y) && f(ring.width) && f(ring.height)
          ? { x: ring.x, y: ring.y, width: ring.width, height: ring.height }
          : undefined
      draft.image = { src, width, height, ...(marked === undefined ? {} : { ring: marked }) }
    }
  }
  return draft
}

const defined = (obj: Readonly<Record<string, Schema.Json | undefined>>): JsonObject =>
  Object.fromEntries(
    Object.entries(obj).filter((e): e is [string, Schema.Json] => e[1] !== undefined)
  )

export const draftPayload = (p: ApprovalPresentationDraft): JsonObject =>
  defined({
    title: p.title,
    subject: p.subject,
    fields: p.fields.map((f) => defined({ label: f.label, value: f.value, from: f.from })),
    attachments: p.attachments?.map((a) => ({ ...a })),
    body: p.body && defined({ label: p.body.label, text: p.body.text, before: p.body.before }),
    approve_label: p.approve_label,
    reject_label: p.reject_label,
    note: p.note,
    why: p.why,
    grant_label: p.grant_label,
    grant_rule: p.grant_rule,
    needs_grant: p.needs_grant && { grant: p.needs_grant.grant, account: p.needs_grant.account },
    editable:
      p.editable &&
      defined({
        kind: p.editable.kind,
        fields: [...p.editable.fields],
        arguments: p.editable.arguments,
        account: p.editable.kind === EDITABLE_KIND.mailDraft ? p.editable.account : undefined
      }),
    image:
      p.image &&
      defined({
        src: p.image.src,
        width: p.image.width,
        height: p.image.height,
        ring: p.image.ring && { ...p.image.ring }
      })
  })
