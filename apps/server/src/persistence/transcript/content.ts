import { answerBlockText } from "@arden-hq/answer-ui"
import { CONTENT_BLOCK_TYPE } from "@arden-hq/loop"
import { answerBlockTitle, replaceAnswerBlocks } from "@arden-hq/protocol/chat"
import { cutText } from "@arden-hq/std/text"
import { Option, Predicate, Schema } from "effect"
import { isPrivateTextEnvelope, visibleAssistantText } from "./delivered-messages.js"
import { isWrittenByPerson, type StoredMessageEnvelope } from "./model.js"
import { ownerText } from "./owner-words.js"

const S = Schema
const ContentPartSchema = S.Union([
  S.Struct({ type: S.Literal(CONTENT_BLOCK_TYPE.text), text: S.String }),
  S.Struct({
    type: S.Literal(CONTENT_BLOCK_TYPE.context),
    content_type: S.String,
    content: S.optionalKey(S.NullOr(S.String)),
    metadata: S.optionalKey(S.NullOr(S.Record(S.String, S.String)))
  }),
  S.Struct({
    type: S.Literals([CONTENT_BLOCK_TYPE.image, CONTENT_BLOCK_TYPE.audio]),
    media_type: S.String,
    data: S.String
  })
])
export type ContentPart = (typeof ContentPartSchema)["Type"]
const decodePart = S.decodeUnknownOption(ContentPartSchema)

export const contentParts = (content: unknown): ReadonlyArray<ContentPart> => {
  if (Predicate.isString(content)) return [{ type: CONTENT_BLOCK_TYPE.text, text: content }]
  if (!Array.isArray(content)) return []
  return content.flatMap((part) => {
    const raw =
      Predicate.isObject(part) && !("type" in part) && "content_type" in part
        ? { ...part, type: CONTENT_BLOCK_TYPE.context }
        : part
    const dec = decodePart(raw)
    return Option.isSome(dec) ? [dec.value] : []
  })
}

export const authoredText = (content: unknown): string =>
  contentParts(content)
    .flatMap((p) => (p.type === CONTENT_BLOCK_TYPE.text ? [p.text] : []))
    .join("\n")

export const evidenceText = (content: unknown): string =>
  contentParts(content)
    .map((p) => {
      switch (p.type) {
        case CONTENT_BLOCK_TYPE.text:
          return p.text
        case CONTENT_BLOCK_TYPE.image:
          return "[image]"
        case CONTENT_BLOCK_TYPE.audio:
          return "[audio]"
        case CONTENT_BLOCK_TYPE.context: {
          const src = [p.content_type, p.metadata?.tool_name, p.metadata?.tool_call_id]
            .filter((v) => v !== undefined)
            .join(" · ")
          return `[${src}]${p.content ? `\n${p.content}` : ""}`
        }
      }
    })
    .join("\n")

export interface ContentEnvelope {
  readonly role: string
  readonly content?: unknown
  readonly question_answer?: unknown
}

export const latestHumanText = (messages: ReadonlyArray<ContentEnvelope>): string | undefined => {
  const m = messages.findLast(isWrittenByPerson)
  return m === undefined ? undefined : authoredText(m.content)
}

const TABLE_RULE = /^\|(?:\s*-+\s*\|)+$/
const compacted = new Map<string, string>()

const compactAnswerBlock = (body: string): string => {
  const known = compacted.get(body)
  if (known !== undefined) return known
  const lines = answerBlockText(body)
    .split("\n")
    .map((l) => l.trim())
  const title = lines.find((l) => l.startsWith("## "))?.slice(3) ?? answerBlockTitle(body)
  const summary = cutText(
    lines
      .filter((l) => l.length > 0 && !l.startsWith("## ") && !TABLE_RULE.test(l))
      .map((l) =>
        l.startsWith("|")
          ? l
              .slice(1, -1)
              .split(" | ")
              .map((c) => c.trim())
              .filter(Boolean)
              .join(" ")
          : l.replace(/\*\*(.+?)\*\*/g, "$1")
      )
      .filter(Boolean)
      .join("; "),
    300
  )
  const label = title === undefined ? "interactive block" : `interactive block: ${title}`
  const line = summary.length === 0 ? `[${label}]` : `[${label} — ${summary}]`
  if (compacted.size >= 256) {
    const oldest = compacted.keys().next()
    if (oldest.done !== true) compacted.delete(oldest.value)
  }
  compacted.set(body, line)
  return line
}

export const compactAnswerBlocks = (markdown: string): string =>
  replaceAnswerBlocks(markdown, compactAnswerBlock)

export const capturedText = (m: StoredMessageEnvelope): string | null => {
  if (m.superseded === true) return null
  const raw = isPrivateTextEnvelope(m) ? visibleAssistantText(m) : authoredText(m.content)
  const text = (m.question_answer === undefined ? compactAnswerBlocks(raw) : ownerText(m)).trim()
  return text.length === 0 ? null : text
}
