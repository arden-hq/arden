import {
  PATH_SEGMENT,
  RESOURCE_STATE,
  type Commit,
  type ManagedFileRepositoryShape,
  type ResourceVersion
} from "@arden-hq/revisions/effect"
import {
  WIKI_CHANGE_ACTION,
  WIKI_COMMIT_PARENT,
  WIKI_EXCERPT,
  WIKI_MOMENT,
  WIKI_PAGE_LIFECYCLE,
  type WikiEditAction,
  type WikiHistoryChange,
  type WikiHistoryCommit,
  type WikiMoment,
  type WikiPage,
  type WikiPageLifecycle,
  type WikiPageSummary,
  type WikiResourceVersion
} from "@arden-hq/protocol/wiki"
import { Effect } from "effect"

import { codeOwnedPage, isCodeOwnedPage } from "./code-owned-pages.js"
import {
  WIKI_ERROR_REASON,
  mapRev,
  wikiError,
  type WikiError,
  type WikiOperation
} from "./errors.js"
import {
  decodeUtf8,
  nameKeys,
  namesTakenAt,
  normal,
  parseWikiPage,
  takesName,
  wikiPageExcerpt,
  type ParsedWikiPage,
  type WikiLinkToken
} from "./page.js"

export interface PageTimes {
  readonly createdAt: string | null
  readonly updatedAt: string | null
}

export interface PageRecord {
  readonly resource: ResourceVersion
  readonly page: ParsedWikiPage
}

declare const shownToRuns: unique symbol
export type RunPage = PageRecord & { readonly [shownToRuns]: true }

export interface Snapshot {
  readonly head: string | null
  readonly pages: ReadonlyArray<RunPage>
  readonly wholeSet: ReadonlyArray<PageRecord>
}

export const snapshotOf = (head: string | null, wholeSet: ReadonlyArray<PageRecord>): Snapshot => ({
  head,
  pages: wholeSet.filter((record): record is RunPage => !isCodeOwnedPage(record.resource.path)),
  wholeSet
})

export const activeRunPages = (pages: ReadonlyArray<RunPage>): ReadonlyArray<RunPage> =>
  pages.filter(
    (r) =>
      r.resource.state === RESOURCE_STATE.active && r.page.lifecycle === WIKI_PAGE_LIFECYCLE.active
  )

export const notFound = (operation: WikiOperation, pageId: string): WikiError =>
  wikiError(operation, "not_found", `Unknown Memory page: ${pageId}`, { pageId })

export const readSnapshotContent = Effect.fn("Wiki.readSnapshotContent")(function* (
  snapshot: Snapshot,
  pageId: string
): Effect.fn.Return<Pick<WikiPage, "pageId" | "path" | "version" | "content">, WikiError> {
  const record = snapshot.pages.find((c) => c.page.pageId === pageId)
  if (record === undefined || snapshot.head === null) return yield* notFound("read", pageId)
  const { path, version, content } = detail(record, snapshot.head)
  return { pageId, path, version, content }
})

export const readRecord = Effect.fn("Wiki.readRecord")(function* (
  repository: ManagedFileRepositoryShape,
  operation: WikiOperation,
  resource: ResourceVersion,
  invalidReason: "invalid" | "corrupt" = "corrupt"
): Effect.fn.Return<PageRecord, WikiError> {
  const fail = (message: string, cause?: unknown) =>
    wikiError(
      operation,
      invalidReason,
      invalidReason === WIKI_ERROR_REASON.corrupt
        ? `Invalid Memory page ${resource.path}`
        : message,
      { pageId: resource.resourceId, ...(cause === undefined ? {} : { cause }) }
    )
  const content = decodeUtf8(
    yield* mapRev(repository.readVersion(resource), operation, resource.resourceId)
  )
  if (content === undefined) return yield* fail("Memory page must be valid UTF-8")
  const page = yield* parseWikiPage(
    content,
    resource.resourceId,
    codeOwnedPage(resource.path)?.plainTitle
  ).pipe(Effect.mapError((cause) => fail(cause.message, cause)))
  return { resource, page }
})

export const pageNameIndex = (
  pages: ReadonlyArray<PageRecord>
): ReadonlyMap<string, ReadonlySet<string>> => {
  const names = new Map<string, Set<string>>()
  for (const page of pages) {
    for (const key of nameKeys(page.resource.path)) {
      const entries = names.get(key) ?? new Set<string>()
      entries.add(page.page.pageId)
      names.set(key, entries)
    }
  }
  return names
}

export const nameTakenBy = (
  snapshot: Pick<Snapshot, "wholeSet">,
  path: string,
  exceptPageId?: string
): PageRecord | undefined => {
  const wanted = namesTakenAt([path])
  return snapshot.wholeSet.find(
    (r) => r.page.pageId !== exceptPageId && takesName(wanted, r.resource.path)
  )
}

const followRedirect = (pages: ReadonlyMap<string, PageRecord>, start: string): string | null => {
  const seen = new Set<string>()
  let pageId = start
  while (!seen.has(pageId)) {
    seen.add(pageId)
    const record = pages.get(pageId)
    if (record === undefined) return null
    if (record.page.lifecycle === WIKI_PAGE_LIFECYCLE.active) return pageId
    if (record.page.redirectTo === null) return null
    pageId = record.page.redirectTo
  }
  return null
}

export const redirectTargetId = (
  pages: ReadonlyArray<PageRecord>,
  pageId: string
): string | null => {
  const byId = new Map(pages.map((r) => [r.page.pageId, r] as const))
  const record = byId.get(pageId)
  return record?.page.lifecycle === WIKI_PAGE_LIFECYCLE.redirect
    ? followRedirect(byId, pageId)
    : null
}

export const incomingRedirects = (
  pages: ReadonlyArray<PageRecord>,
  targetIds: ReadonlySet<string>
): ReadonlyArray<PageRecord> => {
  if (targetIds.size === 0) return []
  const byId = new Map(pages.map((r) => [r.page.pageId, r] as const))
  return pages.filter((r) => {
    if (r.page.lifecycle !== WIKI_PAGE_LIFECYCLE.redirect || targetIds.has(r.page.pageId))
      return false
    const target = followRedirect(byId, r.page.pageId)
    return target !== null && targetIds.has(target)
  })
}

export const redirectTargetAt = (snapshot: Snapshot, path: string): RunPage | null => {
  const wanted = normal(path)
  const redirect = snapshot.pages.find(
    (r) =>
      r.page.lifecycle === WIKI_PAGE_LIFECYCLE.redirect &&
      nameKeys(r.resource.path).includes(wanted)
  )
  if (redirect === undefined) return null
  const byId = new Map(snapshot.pages.map((r) => [r.page.pageId, r] as const))
  const target = followRedirect(byId, redirect.page.pageId)
  return target === null ? null : (byId.get(target) ?? null)
}

export const resolveWikiLinkTarget = (
  pages: ReadonlyMap<string, PageRecord>,
  names: ReadonlyMap<string, ReadonlySet<string>>,
  sourcePageId: string,
  token: WikiLinkToken
): string | null => {
  if (token.page === null) return sourcePageId
  const candidates = names.get(normal(token.page))
  if (candidates?.size !== 1) return null
  const candidate = candidates.values().next().value
  return candidate === undefined ? null : followRedirect(pages, candidate)
}

export const directoryReadme = (
  pages: ReadonlyArray<PageRecord>,
  directory: string
): PageRecord | undefined => {
  const readme = (
    directory === PATH_SEGMENT.current ? "readme.md" : `${directory}/readme.md`
  ).toLowerCase()
  return pages.find(
    (r) =>
      r.resource.path.toLowerCase() === readme && r.page.lifecycle === WIKI_PAGE_LIFECYCLE.active
  )
}

export const brokenRedirect = (pages: ReadonlyArray<PageRecord>): PageRecord | undefined => {
  const byId = new Map(pages.map((r) => [r.page.pageId, r] as const))
  return pages.find(
    (r) =>
      r.page.lifecycle === WIKI_PAGE_LIFECYCLE.redirect &&
      followRedirect(byId, r.page.pageId) === null
  )
}

export const loadSnapshot = Effect.fn("Wiki.loadSnapshot")(function* (
  repository: ManagedFileRepositoryShape,
  operation: WikiOperation,
  previous?: Snapshot,
  options?: {
    readonly at?: string | null
    readonly maxPageBytes?: number
    readonly maxTotalBytes?: number
    readonly pageLimitMessage?: string
    readonly totalLimitMessage?: string
  }
): Effect.fn.Return<Snapshot, WikiError> {
  const head =
    options?.at !== undefined ? options.at : yield* mapRev(repository.currentRevision, operation)
  const resources = (yield* mapRev(repository.listResources({ at: head }), operation)).filter((r) =>
    r.path.endsWith(".md")
  )
  if (options?.maxPageBytes !== undefined || options?.maxTotalBytes !== undefined) {
    let totalBytes = 0
    for (const r of resources) {
      const size = yield* mapRev(repository.contentSize(r), operation, r.resourceId)
      if (options.maxPageBytes !== undefined && size > options.maxPageBytes)
        return yield* wikiError(
          operation,
          "invalid",
          options.pageLimitMessage ?? "Page exceeds limit",
          {
            pageId: r.resourceId
          }
        )
      totalBytes += size
      if (options.maxTotalBytes !== undefined && totalBytes > options.maxTotalBytes)
        return yield* wikiError(
          operation,
          "invalid",
          options.totalLimitMessage ?? "Memory exceeds limit"
        )
    }
  }
  const key = (r: ResourceVersion) => `${r.resourceId}\u0000${r.blobId}`
  const parsed = new Map((previous?.wholeSet ?? []).map((r) => [key(r.resource), r.page] as const))
  const pages = yield* Effect.forEach(
    resources,
    (resource) => {
      const page = parsed.get(key(resource))
      return page === undefined
        ? readRecord(repository, operation, resource)
        : Effect.succeed({ resource, page })
    },
    { concurrency: 8 }
  )
  pages.sort((a, b) => a.page.pageId.localeCompare(b.page.pageId))
  const broken = brokenRedirect(pages)
  if (broken !== undefined)
    return yield* wikiError(
      operation,
      "corrupt",
      `Redirect ${broken.page.pageId} has a missing target or cycle`,
      { pageId: broken.page.pageId }
    )
  return snapshotOf(head, pages)
})

const excerpts = new WeakMap<ParsedWikiPage, string | null>()
const mapVersion = ({
  resourceId,
  path,
  state,
  versionId
}: ResourceVersion): WikiResourceVersion => ({
  resourceId,
  path,
  state,
  versionId
})
const WIKI_EDIT_ACTIONS: ReadonlySet<string> = new Set<WikiEditAction>([
  WIKI_CHANGE_ACTION.update,
  WIKI_CHANGE_ACTION.move,
  WIKI_CHANGE_ACTION.archive,
  WIKI_CHANGE_ACTION.restore
])

export const mapHistory = (
  commit: Commit
): Pick<
  WikiHistoryCommit,
  "commitId" | "parent" | "actor" | "origin" | "reason" | "timestamp" | "changes"
> => ({
  commitId: commit.commitId,
  parent:
    commit.parentId === null
      ? { kind: WIKI_COMMIT_PARENT.root }
      : { kind: WIKI_COMMIT_PARENT.commit, id: commit.parentId },
  actor: commit.actor,
  origin: commit.origin,
  reason: commit.reason,
  timestamp: commit.timestamp,
  changes: commit.changes.flatMap((c): ReadonlyArray<WikiHistoryChange> => {
    if (c.after === null) return []
    if (c.before === null)
      return [{ action: WIKI_CHANGE_ACTION.create, after: mapVersion(c.after) }]
    return WIKI_EDIT_ACTIONS.has(c.action)
      ? [
          {
            action: c.action as WikiEditAction,
            before: mapVersion(c.before),
            after: mapVersion(c.after)
          }
        ]
      : []
  })
})

export const pageLifecycle = (page: ParsedWikiPage): WikiPageLifecycle =>
  page.redirectTo === null
    ? { kind: WIKI_PAGE_LIFECYCLE.active }
    : { kind: WIKI_PAGE_LIFECYCLE.redirect, to: page.redirectTo }

const moment = (at: string | null | undefined): WikiMoment =>
  at === null || at === undefined ? { kind: WIKI_MOMENT.unrecorded } : { kind: WIKI_MOMENT.at, at }

export const summary = (record: PageRecord, head: string, times?: PageTimes): WikiPageSummary => {
  if (!excerpts.has(record.page)) excerpts.set(record.page, wikiPageExcerpt(record.page.body))
  const excerpt = excerpts.get(record.page) ?? null
  return {
    pageId: record.page.pageId,
    path: record.resource.path,
    resourceState: record.resource.state,
    title: record.page.title,
    excerpt:
      excerpt === null ? { kind: WIKI_EXCERPT.blank } : { kind: WIKI_EXCERPT.text, text: excerpt },
    aliases: record.page.aliases,
    lifecycle: pageLifecycle(record.page),
    metadata: record.page.metadata,
    version: record.resource.versionId,
    repositoryHead: head,
    created: moment(times?.createdAt),
    updated: moment(times?.updatedAt)
  }
}

export const detail = (record: PageRecord, head: string, times?: PageTimes): WikiPage => ({
  ...summary(record, head, times),
  content: record.page.content
})
