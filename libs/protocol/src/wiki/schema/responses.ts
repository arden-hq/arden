import { Schema } from "effect"
import type { Mapped } from "../../common/json.js"
import { IsoDateTimeStringSchema, NonNegativeIntSchema, withExtras } from "../../common/schema.js"
import {
  WikiDiffBaseSchema,
  WikiPageIdSchema,
  WikiResourceStateSchema,
  WikiRestoreSideSchema,
  WikiRevisionIdSchema,
  boundedText,
  pageFields
} from "./shared.js"

export const WIKI_PAGE_LIST = { empty: "empty", snapshot: "snapshot" } as const
export const WIKI_NEXT_PAGE = { end: "end", more: "more" } as const
export const WIKI_COMMIT_PARENT = { root: "root", commit: "commit" } as const
export const WIKI_CHANGE_ACTION = {
  create: "create",
  update: "update",
  move: "move",
  archive: "archive",
  restore: "restore"
} as const
export const WIKI_LINK_STATUS = { resolved: "resolved", unresolved: "unresolved" } as const
export const WIKI_LINK_ANCHOR = { page: "page", heading: "heading" } as const
export const WIKI_LINK_LABEL = { target: "target", alias: "alias" } as const
export const WIKI_CHAT_NAME = { untitled: "untitled", named: "named" } as const
export const WIKI_CHAT_SPACE = { loose: "loose", space: "space" } as const
export const WIKI_CHAT_SOURCE = { cited: "cited", saved: "saved" } as const
export const WIKI_CHAT_SUMMARY = { pending: "pending", summarized: "summarized" } as const
export const WIKI_CONFLICT_CURRENT = { unavailable: "unavailable", page: "page" } as const

export const WikiPageSummarySchema = withExtras(pageFields)

export const WikiPageSchema = withExtras({
  ...pageFields,
  content: Schema.String
})

const WikiNextPageSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(WIKI_NEXT_PAGE.end) }),
  Schema.Struct({ kind: Schema.Literal(WIKI_NEXT_PAGE.more), cursor: boundedText(1_024) })
])

export const WikiPagePageSchema = Schema.Union([
  withExtras({ kind: Schema.Literal(WIKI_PAGE_LIST.empty) }),
  withExtras({
    kind: Schema.Literal(WIKI_PAGE_LIST.snapshot),
    repository_head: WikiRevisionIdSchema,
    pages: Schema.Array(WikiPageSummarySchema),
    next: WikiNextPageSchema
  }).check(
    Schema.makeFilter((page) =>
      page.pages.every((summary) => summary.repository_head === page.repository_head)
        ? undefined
        : { path: ["pages"], issue: "must belong to the declared repository snapshot" }
    )
  )
])

export const WikiArchiveResponseSchema = withExtras({
  page_id: WikiPageIdSchema,
  path: boundedText(4_096),
  resource_state: Schema.Literal("archived"),
  version: WikiRevisionIdSchema,
  repository_head: WikiRevisionIdSchema
})

const WikiResourceVersionSchema = withExtras({
  resource_id: WikiPageIdSchema,
  path: boundedText(4_096),
  state: WikiResourceStateSchema,
  version_id: WikiRevisionIdSchema
})

const WikiEditActionSchema = Schema.Literals([
  WIKI_CHANGE_ACTION.update,
  WIKI_CHANGE_ACTION.move,
  WIKI_CHANGE_ACTION.archive,
  WIKI_CHANGE_ACTION.restore
])

const WikiHistoryChangeSchema = Schema.Union([
  withExtras({
    action: Schema.Literal(WIKI_CHANGE_ACTION.create),
    after: WikiResourceVersionSchema
  }),
  withExtras({
    action: WikiEditActionSchema,
    before: WikiResourceVersionSchema,
    after: WikiResourceVersionSchema
  })
])

const WikiCommitParentSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(WIKI_COMMIT_PARENT.root) }),
  Schema.Struct({ kind: Schema.Literal(WIKI_COMMIT_PARENT.commit), id: WikiRevisionIdSchema })
])

const WikiHistoryCommitSchema = withExtras({
  added_lines: NonNegativeIntSchema,
  removed_lines: NonNegativeIntSchema,
  commit_id: WikiRevisionIdSchema,
  parent: WikiCommitParentSchema,
  actor: boundedText(1_024),
  origin: boundedText(1_024),
  reason: Schema.String.check(Schema.isMaxLength(16_384)),
  timestamp: IsoDateTimeStringSchema,
  changes: Schema.Array(WikiHistoryChangeSchema),
  restorable: Schema.Array(WikiRestoreSideSchema)
})

export const WikiPageHistoryResponseSchema = withExtras({
  page_id: WikiPageIdSchema,
  repository_head: WikiRevisionIdSchema,
  commits: Schema.Array(WikiHistoryCommitSchema)
})

export const WikiResourceDiffPageSchema = withExtras({
  offset: NonNegativeIntSchema,
  end_offset: NonNegativeIntSchema,
  has_more: Schema.Boolean,
  unified_diff: Schema.String
}).check(
  Schema.makeFilter((page) =>
    page.end_offset >= page.offset
      ? undefined
      : { path: ["end_offset"], issue: "must not precede offset" }
  )
)

export const WikiPageDiffResponseSchema = withExtras({
  base: WikiDiffBaseSchema,
  target: WikiRevisionIdSchema,
  diff: WikiResourceDiffPageSchema
})

const WikiLinkAnchorSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(WIKI_LINK_ANCHOR.page) }),
  Schema.Struct({ kind: Schema.Literal(WIKI_LINK_ANCHOR.heading), heading: Schema.String })
])

const WikiLinkLabelSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(WIKI_LINK_LABEL.target) }),
  Schema.Struct({ kind: Schema.Literal(WIKI_LINK_LABEL.alias), alias: Schema.String })
])

const linkFields = {
  source_page_id: WikiPageIdSchema,
  target: Schema.String,
  anchor: WikiLinkAnchorSchema,
  label: WikiLinkLabelSchema
} as const

const WikiLinkSchema = Schema.Union([
  withExtras({
    ...linkFields,
    status: Schema.Literal(WIKI_LINK_STATUS.resolved),
    target_page_id: WikiPageIdSchema
  }),
  withExtras({ ...linkFields, status: Schema.Literal(WIKI_LINK_STATUS.unresolved) })
])

const WikiChatNameSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(WIKI_CHAT_NAME.untitled) }),
  Schema.Struct({ kind: Schema.Literal(WIKI_CHAT_NAME.named), name: Schema.String })
])

const WikiChatSpaceSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(WIKI_CHAT_SPACE.loose) }),
  Schema.Struct({
    kind: Schema.Literal(WIKI_CHAT_SPACE.space),
    id: Schema.String,
    name: Schema.String
  })
])

const WikiChatSourceSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(WIKI_CHAT_SOURCE.cited) }),
  Schema.Struct({ kind: Schema.Literal(WIKI_CHAT_SOURCE.saved), at: Schema.String })
])

const WikiChatSummarySchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(WIKI_CHAT_SUMMARY.pending) }),
  Schema.Struct({ kind: Schema.Literal(WIKI_CHAT_SUMMARY.summarized), text: Schema.String })
])

const WikiPageChatSchema = withExtras({
  session_ref: Schema.NonEmptyString,
  name: WikiChatNameSchema,
  space: WikiChatSpaceSchema,
  source: WikiChatSourceSchema,
  summary: WikiChatSummarySchema
})

export const WikiPageLinksSchema = withExtras({
  page_id: WikiPageIdSchema,
  repository_head: WikiRevisionIdSchema,
  outgoing: Schema.Array(WikiLinkSchema),
  backlinks: Schema.Array(WikiLinkSchema),
  came_from: Schema.Array(WikiPageChatSchema)
})

export const WikiRenamePlanSchema = withExtras({
  old_path: boundedText(4_096),
  new_path: boundedText(4_096),
  old_title: boundedText(4_096),
  new_title: boundedText(4_096),
  link_count: NonNegativeIntSchema,
  page_count: NonNegativeIntSchema
})

const WikiConflictCurrentSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(WIKI_CONFLICT_CURRENT.unavailable) }),
  Schema.Struct({
    kind: Schema.Literal(WIKI_CONFLICT_CURRENT.page),
    version: WikiRevisionIdSchema,
    content: Schema.String
  })
])

const WikiRevisionConflictDetailSchema = withExtras({
  error: Schema.Literal("page_revision_conflict"),
  message: Schema.String,
  current: WikiConflictCurrentSchema
})

export const WikiRevisionConflictEnvelopeSchema = withExtras({
  detail: WikiRevisionConflictDetailSchema
})

export const WikiRevisionConflictResponseSchema = Schema.Union([
  WikiRevisionConflictEnvelopeSchema,
  WikiRevisionConflictDetailSchema
])

export type WikiNextPage = typeof WikiNextPageSchema.Type
export type WikiEditAction = typeof WikiEditActionSchema.Type
export type WikiCommitParent = typeof WikiCommitParentSchema.Type
export type WikiLinkStatus = (typeof WIKI_LINK_STATUS)[keyof typeof WIKI_LINK_STATUS]
export type WikiLinkAnchor = typeof WikiLinkAnchorSchema.Type
export type WikiLinkLabel = typeof WikiLinkLabelSchema.Type
export type WikiChatName = typeof WikiChatNameSchema.Type
export type WikiChatSpace = typeof WikiChatSpaceSchema.Type
export type WikiChatSource = typeof WikiChatSourceSchema.Type
export type WikiChatSummary = typeof WikiChatSummarySchema.Type
export type WikiConflictCurrent = typeof WikiConflictCurrentSchema.Type
export type WikiRevisionConflict = typeof WikiRevisionConflictDetailSchema.Type

const mapPageSummary = (page: typeof WikiPageSummarySchema.Type | typeof WikiPageSchema.Type) => {
  const {
    page_id,
    path,
    resource_state,
    title,
    excerpt,
    aliases,
    lifecycle,
    metadata,
    version,
    repository_head,
    created,
    updated,
    projection_pending: _projectionPending,
    content: _content,
    resource_id: _resourceId,
    version_id: _versionId,
    blob_id: _blobId,
    tree_id: _treeId,
    ...extras
  } = page
  return {
    ...extras,
    pageId: page_id,
    path,
    resourceState: resource_state,
    title,
    excerpt,
    aliases,
    lifecycle,
    metadata,
    version,
    repositoryHead: repository_head,
    created,
    updated
  }
}

const mapWikiPage = (page: typeof WikiPageSchema.Type) => ({
  ...mapPageSummary(page),
  content: page.content
})

const mapResourceVersion = (version: typeof WikiResourceVersionSchema.Type) => {
  const { resource_id, path, blob_id: _blobId, state, version_id, ...extras } = version
  return { ...extras, resourceId: resource_id, path, state, versionId: version_id }
}

const mapHistoryChange = (change: typeof WikiHistoryChangeSchema.Type) =>
  change.action === WIKI_CHANGE_ACTION.create
    ? { action: change.action, after: mapResourceVersion(change.after) }
    : {
        action: change.action,
        before: mapResourceVersion(change.before),
        after: mapResourceVersion(change.after)
      }

const mapHistoryCommit = (commit: typeof WikiHistoryCommitSchema.Type) => {
  const {
    commit_id,
    parent,
    added_lines,
    removed_lines,
    tree_id: _treeId,
    actor,
    origin,
    reason,
    timestamp,
    changes,
    restorable,
    ...extras
  } = commit
  return {
    ...extras,
    addedLines: added_lines,
    removedLines: removed_lines,
    commitId: commit_id,
    parent,
    actor,
    origin,
    reason,
    timestamp,
    changes: changes.map(mapHistoryChange),
    restorable
  }
}

const mapLink = (link: typeof WikiLinkSchema.Type) => {
  if (link.status === WIKI_LINK_STATUS.resolved) {
    const { source_page_id, target_page_id, ...rest } = link
    return { ...rest, sourcePageId: source_page_id, targetPageId: target_page_id }
  }
  const { source_page_id, ...rest } = link
  return { ...rest, sourcePageId: source_page_id }
}

const mapPageChat = ({ session_ref, ...chat }: typeof WikiPageChatSchema.Type) => ({
  ...chat,
  sessionRef: session_ref
})

const mapRenamePlan = ({
  old_path,
  new_path,
  old_title,
  new_title,
  link_count,
  page_count,
  ...extras
}: typeof WikiRenamePlanSchema.Type) => ({
  ...extras,
  oldPath: old_path,
  newPath: new_path,
  oldTitle: old_title,
  newTitle: new_title,
  linkCount: link_count,
  pageCount: page_count
})

const mapPagePage = (page: typeof WikiPagePageSchema.Type) =>
  page.kind === WIKI_PAGE_LIST.empty
    ? { kind: page.kind }
    : {
        kind: page.kind,
        repositoryHead: page.repository_head,
        pages: page.pages.map(mapPageSummary),
        next: page.next
      }

const mapArchiveResponse = (response: typeof WikiArchiveResponseSchema.Type) => {
  const {
    page_id,
    path,
    resource_state,
    version,
    repository_head,
    projection_pending: _projectionPending,
    ...extras
  } = response
  return {
    ...extras,
    pageId: page_id,
    path,
    resourceState: resource_state,
    version,
    repositoryHead: repository_head
  }
}

const mapPageHistoryResponse = ({
  page_id,
  repository_head,
  commits,
  ...extras
}: typeof WikiPageHistoryResponseSchema.Type) => ({
  ...extras,
  pageId: page_id,
  repositoryHead: repository_head,
  commits: commits.map(mapHistoryCommit)
})

const mapVersionDiff = ({ has_more, unified_diff }: typeof WikiResourceDiffPageSchema.Type) => ({
  hasMore: has_more,
  unifiedDiff: unified_diff
})

const mapPageDiff = ({
  base,
  target,
  diff,
  ...responseExtras
}: typeof WikiPageDiffResponseSchema.Type) => {
  const {
    resource_id: _resourceId,
    before: _before,
    after: _after,
    offset,
    end_offset,
    has_more,
    unified_diff,
    ...diffExtras
  } = diff
  return {
    ...responseExtras,
    ...diffExtras,
    base,
    target,
    offset,
    endOffset: end_offset,
    hasMore: has_more,
    unifiedDiff: unified_diff
  }
}

const mapPageLinks = ({
  page_id,
  repository_head,
  outgoing,
  backlinks,
  came_from,
  ...extras
}: typeof WikiPageLinksSchema.Type) => ({
  ...extras,
  pageId: page_id,
  repositoryHead: repository_head,
  outgoing: outgoing.map(mapLink),
  backlinks: backlinks.map(mapLink),
  cameFrom: came_from.map(mapPageChat)
})

export type WikiPageSummary = Mapped<typeof mapPageSummary>
export type WikiPage = Mapped<typeof mapWikiPage>
export type WikiPagePage = Mapped<typeof mapPagePage>
export type WikiArchiveResponse = Mapped<typeof mapArchiveResponse>
export type WikiResourceVersion = Mapped<typeof mapResourceVersion>
export type WikiHistoryChange = Mapped<typeof mapHistoryChange>
export type WikiHistoryCommit = Mapped<typeof mapHistoryCommit>
export type WikiPageHistoryResponse = Mapped<typeof mapPageHistoryResponse>
export type WikiPageDiff = Mapped<typeof mapPageDiff>
export type WikiVersionDiff = Mapped<typeof mapVersionDiff>
export type WikiLink = Mapped<typeof mapLink>
export type WikiPageChat = Mapped<typeof mapPageChat>
export type WikiPageLinks = Mapped<typeof mapPageLinks>
export type WikiRenamePlan = Mapped<typeof mapRenamePlan>

export const toWikiPage = (page: typeof WikiPageSchema.Type): WikiPage => mapWikiPage(page)
export const toWikiRenamePlan = (plan: typeof WikiRenamePlanSchema.Type): WikiRenamePlan =>
  mapRenamePlan(plan)
export const toWikiPagePage = (page: typeof WikiPagePageSchema.Type): WikiPagePage =>
  mapPagePage(page)
export const toWikiArchiveResponse = (
  response: typeof WikiArchiveResponseSchema.Type
): WikiArchiveResponse => mapArchiveResponse(response)
export const toWikiPageHistoryResponse = (
  response: typeof WikiPageHistoryResponseSchema.Type
): WikiPageHistoryResponse => mapPageHistoryResponse(response)
export const toWikiVersionDiff = (diff: typeof WikiResourceDiffPageSchema.Type): WikiVersionDiff =>
  mapVersionDiff(diff)
export const toWikiPageDiff = (response: typeof WikiPageDiffResponseSchema.Type): WikiPageDiff =>
  mapPageDiff(response)
export const toWikiPageLinks = (links: typeof WikiPageLinksSchema.Type): WikiPageLinks =>
  mapPageLinks(links)

const isRevisionConflictEnvelope = Schema.is(WikiRevisionConflictEnvelopeSchema)

export const toWikiRevisionConflict = (
  response: typeof WikiRevisionConflictResponseSchema.Type
): WikiRevisionConflict => (isRevisionConflictEnvelope(response) ? response.detail : response)
