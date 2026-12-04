import { ROLE } from "@arden-hq/std/message-vocabulary"
import { Schema } from "effect"
import {
  IsoDateTimeStringSchema,
  NonNegativeIntSchema,
  RuntimeRunStatusSchema
} from "../common/schema.js"
import { ChatSentFromSchema } from "../chat/history-message-schema.js"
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

export const MOBILE_FILING = { loose: "loose", space: "space" } as const
export const MOBILE_CHAT_LINK = { unlinked: "unlinked", linked: "linked" } as const

export const MobileFilingSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(MOBILE_FILING.loose) }),
  Schema.Struct({ kind: Schema.Literal(MOBILE_FILING.space), space_id: Id })
]).pipe(Schema.toTaggedUnion("kind"))

const MobileDetailSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("plain") }),
  Schema.Struct({ kind: Schema.Literal("detailed"), text: Schema.String })
])

const MobileChatLinkSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(MOBILE_CHAT_LINK.unlinked) }),
  Schema.Struct({ kind: Schema.Literal(MOBILE_CHAT_LINK.linked), session_id: Schema.String })
])

const MobileDiffLineSchema = Schema.Struct({
  kind: Schema.Literals(Object.values(MOBILE_DIFF_LINE)),
  text: Schema.String
})

const MobileChangeSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal(MOBILE_CHANGE.diff),
    files: Schema.Array(
      Schema.Struct({ file: Schema.String, lines: Schema.Array(MobileDiffLineSchema) })
    )
  }),
  Schema.Struct({ kind: Schema.Literal(MOBILE_CHANGE.command), command: Schema.String }),
  Schema.Struct({ kind: Schema.Literal(MOBILE_CHANGE.summary), text: Schema.String })
])

const mobileAskPlace = {
  session_id: Schema.String,
  space: MobileFilingSchema,
  place: Schema.String,
  asked_at: Schema.String
}

const MobileAskSchema = Schema.Union([
  Schema.Struct({
    ...mobileAskPlace,
    kind: Schema.Literal(MOBILE_ASK.question),
    question_id: Schema.String,
    run_id: Schema.String,
    prompt: Schema.String,
    detail: MobileDetailSchema,
    multiple: Schema.Boolean,
    options: Schema.Array(
      Schema.Struct({ id: Schema.String, label: Schema.String, detail: MobileDetailSchema })
    )
  }),
  Schema.Struct({
    ...mobileAskPlace,
    kind: Schema.Literal(MOBILE_ASK.approval),
    run_id: Schema.String,
    tool_id: Schema.String,
    title: Schema.String,
    change: MobileChangeSchema
  })
])

export const MobileHomeSchema = Schema.Struct({
  asks: Schema.Array(MobileAskSchema),
  cursor: Schema.Number
})

export type MobileDetail = typeof MobileDetailSchema.Type
export type MobileChatLink = typeof MobileChatLinkSchema.Type
export type MobileChange = typeof MobileChangeSchema.Type
export type MobileDiffLine = typeof MobileDiffLineSchema.Type
export type MobileAsk = typeof MobileAskSchema.Type
export type MobileHome = typeof MobileHomeSchema.Type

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
      state_line: MobileStateLineSchema,
      has_unread: Schema.Boolean,
      updated_at: Schema.Union([
        Schema.Struct({ kind: Schema.Literal("none") }),
        Schema.Struct({ kind: Schema.Literal("at"), at: At })
      ]).pipe(Schema.toTaggedUnion("kind")),
      preview: Schema.Union([
        Schema.Struct({ kind: Schema.Literal("none") }),
        Schema.Struct({ kind: Schema.Literal("line"), text: Schema.String })
      ]).pipe(Schema.toTaggedUnion("kind"))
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

const MobileConversationItemSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal(MOBILE_CONVERSATION_ITEM.user),
    id: Schema.String,
    client: Schema.Union([
      Schema.Struct({ kind: Schema.Literal("untracked") }),
      Schema.Struct({ kind: Schema.Literal("tracked"), client_id: Schema.String })
    ]),
    text: Schema.String,
    photos: Schema.Number,
    files: Schema.Array(Schema.String),
    reply_to: Schema.Union([
      Schema.Struct({ kind: Schema.Literal("fresh") }),
      Schema.Struct({
        kind: Schema.Literal("quote"),
        role: Schema.Literals([ROLE.user, ROLE.assistant]),
        text: Schema.String
      })
    ]),
    sent_from: Schema.Union([
      Schema.Struct({ kind: Schema.Literal("typed") }),
      Schema.Struct({ kind: Schema.Literal("surface"), surface: ChatSentFromSchema })
    ])
  }),
  Schema.Struct({
    kind: Schema.Literal(MOBILE_CONVERSATION_ITEM.reply),
    id: Schema.String,
    markdown: Schema.String
  }),
  Schema.Struct({
    kind: Schema.Literal(MOBILE_CONVERSATION_ITEM.handoff),
    id: Schema.String,
    from_session_id: Schema.String,
    from_title: Schema.Union([
      Schema.Struct({ kind: Schema.Literal("unnamed") }),
      Schema.Struct({ kind: Schema.Literal("named"), title: Schema.String })
    ]),
    markdown: Schema.String,
    at: Schema.String
  }),
  Schema.Struct({
    kind: Schema.Literal(MOBILE_CONVERSATION_ITEM.sender),
    id: Schema.String,
    sender: Schema.Union([
      Schema.Struct({ kind: Schema.Literal("workflow") }),
      Schema.Struct({ kind: Schema.Literals(["automation", "command"]), name: Schema.String }),
      Schema.Struct({
        kind: Schema.Literal("agent"),
        name: Schema.String,
        chat: MobileChatLinkSchema
      })
    ]),
    preview: Schema.String,
    body: Schema.String,
    failed: Schema.Boolean,
    at: Schema.String
  }),
  Schema.Struct({
    kind: Schema.Literal(MOBILE_CONVERSATION_ITEM.sent),
    id: Schema.String,
    chat: MobileChatLinkSchema,
    title: Schema.String
  })
])

export const MobileConversationSchema = Schema.Struct({
  session_id: Schema.String,
  title: Schema.String,
  space: MobileFilingSchema,
  items: Schema.Array(MobileConversationItemSchema),
  live: Schema.Union([
    Schema.Struct({ kind: Schema.Literal("idle") }),
    Schema.Struct({
      kind: Schema.Literal("running"),
      text: Schema.String,
      started_at: Schema.String
    })
  ]),
  chats: Schema.Array(
    Schema.Struct({
      session_id: Schema.String,
      title: Schema.String,
      updated_at: Schema.String,
      working: Schema.Boolean
    })
  ),
  before: Schema.Union([
    Schema.Struct({ kind: Schema.Literal("beginning") }),
    Schema.Struct({ kind: Schema.Literal("earlier"), cursor: Schema.String })
  ]),
  latest_event_seq: Schema.Number
})

export type MobileConversationItem = typeof MobileConversationItemSchema.Type
export type MobileConversation = typeof MobileConversationSchema.Type
export type MobileFiling = typeof MobileFilingSchema.Type
export type MobileSpaces = typeof MobileSpacesSchema.Type
