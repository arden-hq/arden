import { Schema } from "effect"
import {
  WikiPageIdSchema,
  WikiPathSchema,
  WikiRestoreSideSchema,
  WikiRevisionIdSchema,
  WikiTitleSchema
} from "./shared.js"

const RenameWikiPageInputSchema = Schema.Struct({
  newPath: WikiPathSchema,
  newTitle: WikiTitleSchema
})

export const WikiPageGuardSchema = Schema.Struct({
  pageId: WikiPageIdSchema,
  version: WikiRevisionIdSchema,
  repositoryHead: WikiRevisionIdSchema
})

export const WikiUpdateRequestSchema = Schema.Struct({
  content: Schema.String,
  expected_version: WikiRevisionIdSchema,
  expected_head: WikiRevisionIdSchema
})

export const WikiVersionRequestSchema = Schema.Struct({
  expected_version: WikiRevisionIdSchema,
  expected_head: WikiRevisionIdSchema
})

export const WikiHistoryRestoreRequestSchema = Schema.Struct({
  expected_version: WikiRevisionIdSchema,
  expected_head: WikiRevisionIdSchema,
  side: WikiRestoreSideSchema
})

export const WikiRenameRequestSchema = Schema.Struct({
  page_id: WikiPageIdSchema,
  new_path: WikiPathSchema,
  new_title: WikiTitleSchema,
  expected_version: WikiRevisionIdSchema,
  expected_head: WikiRevisionIdSchema
})

export type RenameWikiPageInput = typeof RenameWikiPageInputSchema.Type
export type WikiPageGuard = typeof WikiPageGuardSchema.Type
