import { Schema } from "effect"
import { TOOL_EXECUTION } from "@arden-hq/std/message-vocabulary"
import { GmailSendReceiptSchema } from "./gmail-receipt.js"

export { TOOL_EXECUTION, type ToolExecution } from "@arden-hq/std/message-vocabulary"

export const TOOL_PRESENTATION = {
  work: "work",
  conversation: "conversation",
  status: "status"
} as const
export type ToolPresentation = (typeof TOOL_PRESENTATION)[keyof typeof TOOL_PRESENTATION]

export const TOOL_KIND = {
  tool: "tool",
  agent: "agent",
  browser: "browser",
  code: "code",
  computer: "computer",
  filesystem: "filesystem",
  mcp: "mcp",
  research: "research",
  shell: "shell",
  skill: "skill",
  todo: "todo",
  web: "web"
} as const
export type ToolKind = (typeof TOOL_KIND)[keyof typeof TOOL_KIND]
export const ToolKindSchema = Schema.Literals(Object.values(TOOL_KIND))

const TOOL_KINDS: ReadonlyArray<ToolKind> = Object.values(TOOL_KIND)

export const isToolKind = (value: unknown): value is ToolKind =>
  TOOL_KINDS.some((kind) => kind === value)

export const DEFAULT_TOOL_KIND = TOOL_KIND.tool

export const toolKindOf = (value: unknown): ToolKind =>
  isToolKind(value) ? value : DEFAULT_TOOL_KIND

export const TOOL_PARENT = { root: "root", child: "child" } as const
export const TOOL_TITLE = { untitled: "untitled", titled: "titled" } as const
export const TOOL_ICON = { plain: "plain", icon: "icon" } as const
export const TOOL_NOUN = { unnamed: "unnamed", noun: "noun" } as const
export const TOOL_SOURCE = { unsourced: "unsourced", source: "source" } as const
export const TOOL_RETRY = { retryable: "retryable", final: "final", unstated: "unstated" } as const
export const TOOL_DATA = { none: "none", attached: "attached" } as const
export const GMAIL_SEND = { unconfirmed: "unconfirmed", confirmed: "confirmed" } as const

export const ToolExecutionSchema = Schema.Literals(Object.values(TOOL_EXECUTION))

export const ToolFaceFields = {
  parent: Schema.Union([
    Schema.Struct({ kind: Schema.Literal(TOOL_PARENT.root) }),
    Schema.Struct({ kind: Schema.Literal(TOOL_PARENT.child), parent_id: Schema.String })
  ]),
  display_name: Schema.String,
  title: Schema.Union([
    Schema.Struct({ kind: Schema.Literal(TOOL_TITLE.untitled) }),
    Schema.Struct({ kind: Schema.Literal(TOOL_TITLE.titled), text: Schema.String })
  ]),
  kind: ToolKindSchema,
  icon: Schema.Union([
    Schema.Struct({ kind: Schema.Literal(TOOL_ICON.plain) }),
    Schema.Struct({ kind: Schema.Literal(TOOL_ICON.icon), name: Schema.String })
  ]),
  noun: Schema.Union([
    Schema.Struct({ kind: Schema.Literal(TOOL_NOUN.unnamed) }),
    Schema.Struct({ kind: Schema.Literal(TOOL_NOUN.noun), text: Schema.String })
  ]),
  source: Schema.Union([
    Schema.Struct({ kind: Schema.Literal(TOOL_SOURCE.unsourced) }),
    Schema.Struct({ kind: Schema.Literal(TOOL_SOURCE.source), name: Schema.String })
  ]),
  presentation: Schema.Literals(Object.values(TOOL_PRESENTATION)),
  execution: ToolExecutionSchema
}

export const ToolRetrySchema = Schema.Literals(Object.values(TOOL_RETRY))

export const ToolDataSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(TOOL_DATA.none) }),
  Schema.Struct({
    kind: Schema.Literal(TOOL_DATA.attached),
    value: Schema.Record(Schema.String, Schema.Unknown)
  })
])

export const GmailSendSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(GMAIL_SEND.unconfirmed) }),
  Schema.Struct({ kind: Schema.Literal(GMAIL_SEND.confirmed), receipt: GmailSendReceiptSchema })
])

export type ToolParent = typeof ToolFaceFields.parent.Type
export type ToolTitle = typeof ToolFaceFields.title.Type
export type ToolIcon = typeof ToolFaceFields.icon.Type
export type ToolNoun = typeof ToolFaceFields.noun.Type
export type ToolSource = typeof ToolFaceFields.source.Type
export type ToolFace = Schema.Struct<typeof ToolFaceFields>["Type"]
export type ToolRetry = typeof ToolRetrySchema.Type
export type ToolData = typeof ToolDataSchema.Type
export type GmailSend = typeof GmailSendSchema.Type

export const toolRetry = (retryable: boolean | null): ToolRetry => {
  if (retryable === null) return TOOL_RETRY.unstated
  return retryable ? TOOL_RETRY.retryable : TOOL_RETRY.final
}
