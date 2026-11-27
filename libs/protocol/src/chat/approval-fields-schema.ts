import { Schema } from "effect"
import { RunApprovalWorkSchema } from "../runs/context.js"
import { ApprovalPresentationSchema } from "./approval-presentation.js"

export const APPROVAL_GRANT_FOLDER = { none: "none", folder: "folder" } as const
export const APPROVAL_ASKER = { chat: "chat", work: "work" } as const
export const APPROVAL_ASKED = { unrecorded: "unrecorded", recorded: "recorded" } as const
export const APPROVAL_PREVIEW = { none: "no_preview", preview: "preview" } as const
export const APPROVAL_DIFF = { none: "no_diff", diff: "diff" } as const
export const APPROVAL_CARD = { plain: "plain", presented: "presented" } as const
export const CONNECTION_ACCOUNT = { default: "default", account: "account" } as const

export const ApprovalGrantFolderSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(APPROVAL_GRANT_FOLDER.none) }),
  Schema.Struct({ kind: Schema.Literal(APPROVAL_GRANT_FOLDER.folder), folder: Schema.String })
])

export const ApprovalAskerSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(APPROVAL_ASKER.chat) }),
  Schema.Struct({ kind: Schema.Literal(APPROVAL_ASKER.work), work: RunApprovalWorkSchema })
])

export const ApprovalPreviewSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(APPROVAL_PREVIEW.none) }),
  Schema.Struct({ kind: Schema.Literal(APPROVAL_PREVIEW.preview), text: Schema.String })
])

export const ApprovalDiffSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(APPROVAL_DIFF.none) }),
  Schema.Struct({ kind: Schema.Literal(APPROVAL_DIFF.diff), patch: Schema.String })
])

export const ApprovalCardSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(APPROVAL_CARD.plain) }),
  Schema.Struct({
    kind: Schema.Literal(APPROVAL_CARD.presented),
    presentation: ApprovalPresentationSchema
  })
])

export const ConnectionAccountSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(CONNECTION_ACCOUNT.default) }),
  Schema.Struct({ kind: Schema.Literal(CONNECTION_ACCOUNT.account), ref: Schema.String })
])

export const ApprovalAskedSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(APPROVAL_ASKED.unrecorded) }),
  Schema.Struct({ kind: Schema.Literal(APPROVAL_ASKED.recorded), at: Schema.String })
])

export type ApprovalGrantFolder = typeof ApprovalGrantFolderSchema.Type
export type ApprovalAsker = typeof ApprovalAskerSchema.Type
export type ApprovalAsked = typeof ApprovalAskedSchema.Type
export type ApprovalPreview = typeof ApprovalPreviewSchema.Type
export type ApprovalDiff = typeof ApprovalDiffSchema.Type
export type ApprovalCard = typeof ApprovalCardSchema.Type
export type ConnectionAccount = typeof ConnectionAccountSchema.Type
