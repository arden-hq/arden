import { Schema } from "effect"
import { projectedDecoderFor, routeFor, strictEncoderFor } from "../common/boundary.js"
import {
  WIKI_DIFF_BASE,
  WIKI_LIST_START,
  WikiArchiveResponseSchema,
  WikiDiffRouteOptionsSchema,
  WikiHistoryRestoreRequestSchema,
  WikiHistoryRouteOptionsSchema,
  WikiPageDiffResponseSchema,
  WikiPageGuardSchema,
  WikiPageHistoryResponseSchema,
  WikiPageIdSchema,
  WikiPageLinksSchema,
  WikiPageListOptionsSchema,
  WikiPagePageSchema,
  WikiPageSchema,
  WikiRenamePlanSchema,
  WikiRenameRequestSchema,
  WikiResourceDiffPageSchema,
  WikiRevisionConflictResponseSchema,
  WikiRevisionIdSchema,
  WikiUpdateRequestSchema,
  WikiVersionDiffRouteOptionsSchema,
  WikiVersionRequestSchema,
  toWikiArchiveResponse,
  toWikiPage,
  toWikiPageDiff,
  toWikiPageHistoryResponse,
  toWikiPageLinks,
  toWikiPagePage,
  toWikiRenamePlan,
  toWikiRevisionConflict,
  toWikiVersionDiff,
  type RenameWikiPageInput,
  type WikiDiffRouteOptions,
  type WikiHistoryRouteOptions,
  type WikiPageGuard,
  type WikiRestoreSide,
  type WikiVersionDiffRouteOptions
} from "./schema.js"

export * from "./schema.js"

const encodeUpdate = strictEncoderFor(WikiUpdateRequestSchema, "Invalid Wiki page update")
const encodeArchive = strictEncoderFor(WikiVersionRequestSchema, "Invalid Wiki archive request")
const encodeRestoreArchived = strictEncoderFor(
  WikiVersionRequestSchema,
  "Invalid Wiki restore request"
)
const encodeRestoreHistory = strictEncoderFor(
  WikiHistoryRestoreRequestSchema,
  "Invalid Wiki history-restore request"
)
const encodeRename = strictEncoderFor(WikiRenameRequestSchema, "Invalid Wiki rename request")

const validateGuard = (page: WikiPageGuard, message: string): WikiPageGuard => {
  routeFor(
    WikiPageGuardSchema,
    () => "",
    message
  )({
    pageId: page.pageId,
    version: page.version,
    repositoryHead: page.repositoryHead
  })
  return page
}

export const wikiDecoders = {
  pages: projectedDecoderFor(WikiPagePageSchema, toWikiPagePage, "Invalid Wiki page list"),
  page: projectedDecoderFor(WikiPageSchema, toWikiPage, "Invalid Wiki page"),
  archived: projectedDecoderFor(
    WikiArchiveResponseSchema,
    toWikiArchiveResponse,
    "Invalid Wiki archive response"
  ),
  history: projectedDecoderFor(
    WikiPageHistoryResponseSchema,
    toWikiPageHistoryResponse,
    "Invalid Wiki history"
  ),
  diff: projectedDecoderFor(WikiPageDiffResponseSchema, toWikiPageDiff, "Invalid Wiki diff"),
  versionDiff: projectedDecoderFor(
    WikiResourceDiffPageSchema,
    toWikiVersionDiff,
    "Invalid Wiki version diff"
  ),
  links: projectedDecoderFor(WikiPageLinksSchema, toWikiPageLinks, "Invalid Wiki links"),
  rename: projectedDecoderFor(WikiRenamePlanSchema, toWikiRenamePlan, "Invalid Wiki rename"),
  revisionConflict: projectedDecoderFor(
    WikiRevisionConflictResponseSchema,
    toWikiRevisionConflict,
    "Invalid Wiki revision conflict"
  )
} as const

export const wikiRequests = {
  update: (page: WikiPageGuard, content: string): string => {
    validateGuard(page, "Invalid Wiki page update")
    return encodeUpdate({
      content,
      expected_version: page.version,
      expected_head: page.repositoryHead
    })
  },
  archive: (page: WikiPageGuard): string => {
    validateGuard(page, "Invalid Wiki archive request")
    return encodeArchive({ expected_version: page.version, expected_head: page.repositoryHead })
  },
  restoreArchived: (page: WikiPageGuard): string => {
    validateGuard(page, "Invalid Wiki restore request")
    return encodeRestoreArchived({
      expected_version: page.version,
      expected_head: page.repositoryHead
    })
  },
  restoreHistory: (page: WikiPageGuard, side: WikiRestoreSide): string => {
    validateGuard(page, "Invalid Wiki history-restore request")
    return encodeRestoreHistory({
      expected_version: page.version,
      expected_head: page.repositoryHead,
      side
    })
  },
  rename: (page: WikiPageGuard, input: RenameWikiPageInput): string => {
    validateGuard(page, "Invalid Wiki rename request")
    return encodeRename({
      page_id: page.pageId,
      new_path: input.newPath,
      new_title: input.newTitle,
      expected_version: page.version,
      expected_head: page.repositoryHead
    })
  }
} as const

const encodePagePath = (pageId: string): string => `/admin/wiki/pages/${encodeURIComponent(pageId)}`
const pageRoute = (suffix: string, message: string) =>
  routeFor(WikiPageIdSchema, (pageId) => `${encodePagePath(pageId)}${suffix}`, message)

const historyRoute = routeFor(
  Schema.Struct({ pageId: WikiPageIdSchema, options: WikiHistoryRouteOptionsSchema }),
  ({ pageId, options }) => `${encodePagePath(pageId)}/history?limit=${options.limit}`,
  "Invalid Wiki history route"
)
const historyRestoreRoute = routeFor(
  Schema.Struct({ pageId: WikiPageIdSchema, commitId: WikiRevisionIdSchema }),
  ({ pageId, commitId }) =>
    `${encodePagePath(pageId)}/history/${encodeURIComponent(commitId)}/restore`,
  "Invalid Wiki history-restore route"
)
const diffRoute = routeFor(
  Schema.Struct({ pageId: WikiPageIdSchema, options: WikiDiffRouteOptionsSchema }),
  ({ pageId, options }) => {
    const query = new URLSearchParams({
      target: options.target,
      offset: String(options.offset),
      limit: String(options.limit),
      from: options.base.kind
    })
    if (options.base.kind === WIKI_DIFF_BASE.version) query.set("base", options.base.version)
    return `${encodePagePath(pageId)}/diff?${query.toString()}`
  },
  "Invalid Wiki diff route"
)
const versionDiffRoute = routeFor(
  Schema.Struct({ pageId: WikiPageIdSchema, options: WikiVersionDiffRouteOptionsSchema }),
  ({ pageId, options }) =>
    `${encodePagePath(pageId)}/versions/diff?${new URLSearchParams({ before: options.before, after: options.after }).toString()}`,
  "Invalid Wiki version-diff route"
)

export const wikiRoutes = {
  pages: routeFor(
    WikiPageListOptionsSchema,
    (options) => {
      const query = new URLSearchParams({
        include_redirects: String(options.includeRedirects),
        limit: String(options.limit),
        start: options.start.kind
      })
      if (options.start.kind === WIKI_LIST_START.after) query.set("cursor", options.start.cursor)
      return `/admin/wiki/pages?${query.toString()}`
    },
    "Invalid Wiki pages route"
  ),
  page: pageRoute("", "Invalid Wiki page route"),
  archive: pageRoute("/archive", "Invalid Wiki archive route"),
  restoreArchived: pageRoute("/restore", "Invalid Wiki restore route"),
  history: (pageId: string, options: WikiHistoryRouteOptions): string =>
    historyRoute({ pageId, options }),
  historyRestore: (pageId: string, commitId: string): string =>
    historyRestoreRoute({ pageId, commitId }),
  diff: (pageId: string, options: WikiDiffRouteOptions): string => diffRoute({ pageId, options }),
  versionDiff: (pageId: string, options: WikiVersionDiffRouteOptions): string =>
    versionDiffRoute({ pageId, options }),
  links: pageRoute("/links", "Invalid Wiki links route"),
  renamePreview: "/admin/wiki/rename/preview",
  rename: "/admin/wiki/rename"
} as const
