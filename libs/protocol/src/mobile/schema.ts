import { ROLE } from "@arden-hq/std/message-vocabulary"
import { Schema } from "effect"
import {
  IsoDateTimeStringSchema,
  NonNegativeIntSchema,
  RuntimeRunStatusSchema
} from "../common/schema.js"
import type { ChatSentFrom } from "../chat/schema.js"
import { SPACE_TONE } from "../views/space-state.js"

const Id = Schema.NonEmptyString
const At = IsoDateTimeStringSchema
const Seq = NonNegativeIntSchema

export const MOBILE_DIFF_LINE = { context: "context", added: "added", removed: "removed" } as const

export const MOBILE_CHANGE = { diff: "diff", command: "command", summary: "summary" } as const

export const MOBILE_ASK = { question: "question", approval: "approval" } as const

export const MOBILE_CONVERSATION_ITEM = {
  user: "user",
  reply: "reply",
  handoff: "handoff",
  sender: "sender",
  sent: "sent"
} as const

export interface MobileDiffLine {
  readonly kind: (typeof MOBILE_DIFF_LINE)[keyof typeof MOBILE_DIFF_LINE]
  readonly text: string
}

export type MobileChange =
  | {
      readonly kind: typeof MOBILE_CHANGE.diff
      readonly files: ReadonlyArray<{
        readonly file: string
        readonly lines: ReadonlyArray<MobileDiffLine>
      }>
    }
  | { readonly kind: typeof MOBILE_CHANGE.command; readonly command: string }
  | { readonly kind: typeof MOBILE_CHANGE.summary; readonly text: string }

export const MOBILE_FILING = { loose: "loose", space: "space" } as const
export const MOBILE_CHAT_LINK = { unlinked: "unlinked", linked: "linked" } as const

export const MobileFilingSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(MOBILE_FILING.loose) }),
  Schema.Struct({ kind: Schema.Literal(MOBILE_FILING.space), space_id: Id })
]).pipe(Schema.toTaggedUnion("kind"))

export type MobileDetail =
  | { readonly kind: "plain" }
  | { readonly kind: "detailed"; readonly text: string }

export type MobileChatLink =
  | { readonly kind: typeof MOBILE_CHAT_LINK.unlinked }
  | { readonly kind: typeof MOBILE_CHAT_LINK.linked; readonly session_id: string }

interface MobileAskPlace {
  readonly session_id: string
  readonly space: MobileFiling
  readonly place: string
  readonly asked_at: string
}

export type MobileAsk =
  | (MobileAskPlace & {
      readonly kind: typeof MOBILE_ASK.question
      readonly question_id: string
      readonly run_id: string
      readonly prompt: string
      readonly detail: MobileDetail
      readonly multiple: boolean
      readonly options: ReadonlyArray<{
        readonly id: string
        readonly label: string
        readonly detail: MobileDetail
      }>
    })
  | (MobileAskPlace & {
      readonly kind: typeof MOBILE_ASK.approval
      readonly run_id: string
      readonly tool_id: string
      readonly title: string
      readonly change: MobileChange
    })

export interface MobileHome {
  readonly asks: ReadonlyArray<MobileAsk>
  readonly cursor: number
}

export const MobileStateLineSchema = Schema.Struct({
  tone: Schema.Literals(Object.values(SPACE_TONE)),
  text: Schema.String,
  more: Seq
})

export const MobileSpacesSchema = Schema.Struct({
  spaces: Schema.Array(
    Schema.Struct({
      id: Id,
      name: Schema.String,
      conversation: Schema.Union([
        Schema.Struct({ kind: Schema.Literal("unopened") }),
        Schema.Struct({ kind: Schema.Literal("opened"), session_id: Id })
      ]),
      state_line: MobileStateLineSchema
    })
  ),
  loose: Schema.Array(
    Schema.Struct({
      session_id: Id,
      title: Schema.String,
      has_unread: Schema.Boolean,
      run: Schema.Union([
        Schema.Struct({ kind: Schema.Literal("unrun") }),
        Schema.Struct({ kind: Schema.Literal("run"), status: RuntimeRunStatusSchema })
      ]),
      working: Schema.Boolean,
      updated_at: At
    })
  ),
  cursor: Seq
})

export type MobileConversationItem =
  | {
      readonly kind: typeof MOBILE_CONVERSATION_ITEM.user
      readonly id: string
      readonly client:
        | { readonly kind: "untracked" }
        | { readonly kind: "tracked"; readonly client_id: string }
      readonly text: string
      readonly photos: number
      readonly files: ReadonlyArray<string>
      readonly reply_to:
        | { readonly kind: "fresh" }
        | {
            readonly kind: "quote"
            readonly role: typeof ROLE.user | typeof ROLE.assistant
            readonly text: string
          }
      readonly sent_from:
        | { readonly kind: "typed" }
        | { readonly kind: "surface"; readonly surface: ChatSentFrom }
    }
  | {
      readonly kind: typeof MOBILE_CONVERSATION_ITEM.reply
      readonly id: string
      readonly markdown: string
    }
  | {
      readonly kind: typeof MOBILE_CONVERSATION_ITEM.handoff
      readonly id: string
      readonly from_session_id: string
      readonly from_title:
        | { readonly kind: "unnamed" }
        | { readonly kind: "named"; readonly title: string }
      readonly markdown: string
      readonly at: string
    }
  | {
      readonly kind: typeof MOBILE_CONVERSATION_ITEM.sender
      readonly id: string
      readonly sender:
        | { readonly kind: "workflow" }
        | { readonly kind: "automation" | "command"; readonly name: string }
        | { readonly kind: "agent"; readonly name: string; readonly chat: MobileChatLink }
      readonly preview: string
      readonly body: string
      readonly failed: boolean
      readonly at: string
    }
  | {
      readonly kind: typeof MOBILE_CONVERSATION_ITEM.sent
      readonly id: string
      readonly chat: MobileChatLink
      readonly title: string
    }

export interface MobileConversation {
  readonly session_id: string
  readonly title: string
  readonly space: MobileFiling
  readonly items: ReadonlyArray<MobileConversationItem>
  readonly live:
    | { readonly kind: "idle" }
    | { readonly kind: "running"; readonly text: string; readonly started_at: string }
  readonly chats: ReadonlyArray<{
    readonly session_id: string
    readonly title: string
    readonly updated_at: string
    readonly working: boolean
  }>
  readonly before:
    | { readonly kind: "beginning" }
    | { readonly kind: "earlier"; readonly cursor: string }
  readonly latest_event_seq: number
}

export type MobileFiling = typeof MobileFilingSchema.Type
export type MobileSpaces = typeof MobileSpacesSchema.Type
