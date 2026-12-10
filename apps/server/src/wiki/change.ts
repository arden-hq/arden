import { CHANGE_ENTRY_VERSION } from "@arden-hq/protocol/chat"
import {
  CHANGE_ACTION,
  PATH_SEGMENT,
  RESOURCE_STATE,
  type CollectionReport,
  type Commit,
  type ManagedFileRepositoryShape,
  type ResourceChange,
  type ResourceVersion
} from "@arden-hq/revisions/effect"
import {
  WIKI_DIFF_BASE,
  WIKI_LINK_ANCHOR,
  WIKI_LINK_LABEL,
  WIKI_LINK_STATUS,
  WIKI_PAGE_LIFECYCLE,
  WIKI_RESTORE_SIDE,
  type WikiDiffRouteOptions,
  type WikiHistoryRouteOptions,
  type WikiLink,
  type WikiPage,
  type WikiPageDiff,
  type WikiPageHistoryResponse,
  type WikiPageLinks,
  type WikiRestoreSide,
  type WikiVersionDiff,
  type WikiVersionDiffRouteOptions
} from "@arden-hq/protocol/wiki"
import { diffLines } from "diff"
import { Effect } from "effect"
import { posix } from "node:path"

import type { WikiLocationAuthority } from "./authority.js"
import { isCodeOwnedPage } from "./code-owned-pages.js"
import { decoder, restoreArchivedPage, restoreVersion } from "./commit-write-types.js"
import { WIKI_ERROR_REASON, mapRev, wikiError, type WikiError } from "./errors.js"
import {
  WIKI_ORIGIN_KIND,
  decodeWikiOrigin,
  wikiOriginChat,
  wikiOriginSource,
  type WikiCommitIdentity,
  type WikiCommitOrigin,
  type WikiCommitSource
} from "./origin.js"
import { pageIn, writerOf, type WikiChanges } from "./page-change.js"
import {
  isReadme,
  namesTakenAt,
  pageWikiLinks,
  replacementContent,
  takesName,
  type WikiLinkToken
} from "./page.js"
import {
  directoryReadme,
  mapHistory,
  nameTakenBy,
  notFound,
  pageNameIndex,
  readRecord,
  resolveWikiLinkTarget,
  type PageRecord,
  type Snapshot
} from "./snapshot.js"

const CHANGE_DIFF_CHARS = 12_000
const MIN_PAGE_CHARS = 400
const CHANGE_SEARCH_COMMITS = 2_000
const VERSION_SEARCH_COMMITS = 500
const VERSION_DIFF_CHARS = 65_536
const RESTORE_SIDES: ReadonlyArray<WikiRestoreSide> = ["after", "before"]

export interface WikiChangeRead {
  readonly timestamp: string
  readonly actor: string
  readonly source: WikiCommitSource
  readonly reason: string
  readonly pages: ReadonlyArray<{
    readonly action: string
    readonly path: string
    readonly beforePath: string | null
    readonly afterPath: string | null
  }>
  readonly diffs: ReadonlyArray<{
    readonly path: string
    readonly action: string
    readonly offset: number
    readonly endOffset: number
    readonly complete: boolean
    readonly text: string
  }>
  readonly next: { readonly path: string; readonly offset: number } | undefined
}

interface WikiChangeName {
  readonly path: string
  readonly pageId: string | undefined
  readonly at: string | undefined
}

export interface WikiChangeMethods {
  readonly changeAt: (name: WikiChangeName) => Effect.Effect<Commit, WikiError>
  readonly readChange: (
    input: WikiChangeName & { readonly offset: number }
  ) => Effect.Effect<WikiChangeRead, WikiError>
}

export const WIKI_LINE_ORIGIN = {
  added: "added",
  ambiguous: "ambiguous",
  absent: "absent",
  older: "older"
} as const
type WikiLineOrigin =
  | {
      readonly kind: typeof WIKI_LINE_ORIGIN.added
      readonly line: string
      readonly timestamp: string
      readonly actor: string
      readonly origin: WikiCommitOrigin
      readonly reason: string
    }
  | { readonly kind: typeof WIKI_LINE_ORIGIN.ambiguous; readonly lines: number }
  | { readonly kind: typeof WIKI_LINE_ORIGIN.absent }
  | { readonly kind: typeof WIKI_LINE_ORIGIN.older; readonly searched: number }

interface WikiPageChat {
  readonly sessionId: string
  readonly savedAt: string
}

export interface WikiHistoryMethods {
  readonly prepareHistory: () => Effect.Effect<void, WikiError>
  readonly collectHistory: (options: {
    readonly gracePeriodDays: number
  }) => Effect.Effect<CollectionReport, WikiError>
  readonly history: (
    pageId: string,
    options: WikiHistoryRouteOptions
  ) => Effect.Effect<WikiPageHistoryResponse, WikiError>
  readonly diff: (
    pageId: string,
    options: WikiDiffRouteOptions
  ) => Effect.Effect<WikiPageDiff, WikiError>
  readonly versionDiff: (
    pageId: string,
    options: WikiVersionDiffRouteOptions
  ) => Effect.Effect<WikiVersionDiff, WikiError>
  readonly links: (
    pageId: string
  ) => Effect.Effect<
    Pick<WikiPageLinks, "pageId" | "repositoryHead" | "outgoing" | "backlinks">,
    WikiError
  >
  readonly pageChats: (
    pageIds: ReadonlyArray<string>
  ) => Effect.Effect<ReadonlyMap<string, ReadonlyArray<WikiPageChat>>, WikiError>
  readonly lineOrigin: (pageId: string, text: string) => Effect.Effect<WikiLineOrigin, WikiError>
}

type WikiRestoreVersion = { readonly commitId: string; readonly side: WikiRestoreSide }
type WikiRestoreAuth = {
  readonly pageId: string
  readonly authority: WikiLocationAuthority
  readonly commit: WikiCommitIdentity
}

export interface WikiRestoreMethods {
  readonly restore: (
    input: WikiRestoreAuth & {
      readonly version: WikiRestoreVersion
      readonly expectedVersion: string
      readonly expectedHead: string
    }
  ) => Effect.Effect<WikiPage, WikiError>
  readonly contentToRestore: (
    input: WikiRestoreAuth & { readonly version: WikiRestoreVersion; readonly head: string }
  ) => Effect.Effect<string, WikiError>
  readonly restoreArchived: (
    input: WikiRestoreAuth & { readonly expectedVersion: string; readonly expectedHead: string }
  ) => Effect.Effect<WikiPage, WikiError>
}

export const shownPathToRuns = (path: string): boolean => !isCodeOwnedPage(path)
export const shownToRuns = (change: {
  readonly before: { readonly path: string } | null
  readonly after: { readonly path: string } | null
}): boolean =>
  [change.before?.path, change.after?.path].every((p) => p === undefined || shownPathToRuns(p))

const touches =
  (name: WikiChangeName) =>
  (c: ResourceChange): boolean =>
    name.pageId === undefined
      ? c.before?.path === name.path || c.after?.path === name.path
      : (c.after ?? c.before)?.resourceId === name.pageId

const pathOf = (c: ResourceChange): string => (c.after ?? c.before)?.path ?? ""
const live = (v: ResourceVersion | null): ResourceVersion | null =>
  v?.state === RESOURCE_STATE.archived ? null : v
const changeForPage = (commit: Commit, pageId: string) =>
  commit.changes.find((c) => (c.after ?? c.before)?.resourceId === pageId)

const readVersionText = (
  repository: ManagedFileRepositoryShape,
  pageId: string,
  version: ResourceVersion | null
): Effect.Effect<string, WikiError> =>
  version === null
    ? Effect.succeed("")
    : mapRev(repository.readVersion(version), "history", pageId).pipe(
        Effect.map((b) => decoder.decode(b))
      )

const activeHeadResource = Effect.fn("Wiki.activeHeadResource")(function* (
  repository: ManagedFileRepositoryShape,
  pageId: string,
  requireMarkdown: boolean
) {
  const head = yield* mapRev(repository.currentRevision, "history", pageId)
  if (head === null) return yield* notFound("history", pageId)
  const resource = yield* mapRev(repository.get(pageId, { at: head }), "history", pageId)
  if (
    resource === null ||
    resource.state !== RESOURCE_STATE.active ||
    (requireMarkdown && !resource.path.endsWith(".md"))
  )
    return yield* notFound("history", pageId)
  return { head, resource }
})

export const makeWikiChangeMethods = (
  repository: ManagedFileRepositoryShape
): WikiChangeMethods => {
  const changeAt = Effect.fn("Wiki.changeAt")(function* (name: WikiChangeName) {
    const until = name.at === undefined ? undefined : Date.parse(name.at)
    if (until !== undefined && Number.isNaN(until))
      return yield* wikiError("history", "invalid", `${name.at ?? ""} is not a time.`)
    const commits = yield* mapRev(
      repository.history({ resourceId: name.pageId ?? null, limit: CHANGE_SEARCH_COMMITS }),
      "history",
      name.pageId
    )
    const ofPage = commits.filter((c) =>
      c.changes.some((ch) => shownToRuns(ch) && touches(name)(ch))
    )
    const found =
      ofPage.find((c) => c.timestamp === name.at) ??
      ofPage.find((c) => until === undefined || Date.parse(c.timestamp) <= until)
    if (found !== undefined) return found
    const oldest = ofPage.at(-1)
    return yield* wikiError(
      "history",
      "not_found",
      oldest === undefined
        ? `No saved Memory change to ${name.path} was found.`
        : `${name.path} had no saved change at or before ${name.at ?? ""}; its oldest change found was saved ${oldest.timestamp}.`
    )
  })

  const readChange = Effect.fn("Wiki.readChange")(function* (
    input: WikiChangeName & { readonly offset: number }
  ) {
    const commit = yield* changeAt(input)
    const changes = commit.changes.filter(shownToRuns)
    const start = changes.findIndex(touches(input))
    const diffs: Array<WikiChangeRead["diffs"][number]> = []
    let budget = CHANGE_DIFF_CHARS
    let next: WikiChangeRead["next"]
    for (const [index, change] of changes.entries()) {
      if (index < start) continue
      const offset = index === start ? input.offset : 0
      if (index > start && budget < MIN_PAGE_CHARS) {
        next = { path: pathOf(change), offset: 0 }
        break
      }
      const target = change.action === CHANGE_ACTION.archive ? null : change.after
      if (
        change.before !== null &&
        target !== null &&
        change.before.blobId === change.after?.blobId
      ) {
        diffs.push({
          path: pathOf(change),
          action: change.action,
          offset: 0,
          endOffset: 0,
          complete: true,
          text: ""
        })
        continue
      }
      const page = yield* mapRev(
        repository.diffVersionsPage(change.before, target, { offset, limit: budget }),
        "diff",
        (change.after ?? change.before)?.resourceId
      )
      diffs.push({
        path: pathOf(change),
        action: change.action,
        offset: page.offset,
        endOffset: page.endOffset,
        complete: !page.hasMore,
        text: page.unifiedDiff
      })
      if (page.hasMore) {
        next = { path: pathOf(change), offset: page.endOffset }
        break
      }
      budget -= page.endOffset - page.offset
    }
    return {
      timestamp: commit.timestamp,
      actor: commit.actor,
      source: wikiOriginSource(decodeWikiOrigin(commit.origin)),
      reason: commit.reason,
      pages: changes.map((c) => ({
        action: c.action,
        path: pathOf(c),
        beforePath: c.before?.path ?? null,
        afterPath: c.after?.path ?? null
      })),
      diffs,
      next
    }
  })
  return { changeAt, readChange }
}

const restoreErr = (reason: WikiError["reason"], message: string, pageId: string) =>
  wikiError("restore", reason, message, { pageId })

const contentRestoring = Effect.fn("Wiki.contentRestoring")(function* (
  repository: ManagedFileRepositoryShape,
  current: PageRecord,
  pageHistory: ReadonlyArray<Commit>,
  { commitId, side }: WikiRestoreVersion
) {
  const { pageId } = current.page
  const invalid = (msg: string) => restoreErr("invalid", msg, pageId)
  if (side === WIKI_RESTORE_SIDE.before && current.page.lifecycle !== WIKI_PAGE_LIFECYCLE.active)
    return yield* invalid("Only active Memory pages can be restored")
  const selected = pageHistory.find((c) => c.commitId === commitId)
  if (selected === undefined)
    return yield* restoreErr(
      "not_found",
      `Revision is not a reachable page change: ${commitId}`,
      pageId
    )
  const matching = selected.changes.filter((c) => (c.after ?? c.before)?.resourceId === pageId)
  const change = matching.length === 1 ? matching[0] : undefined
  let resource: ResourceVersion
  if (side === WIKI_RESTORE_SIDE.after) {
    if (change?.after?.state !== RESOURCE_STATE.active)
      return yield* invalid(
        "Selected revision does not contain one active version of this Memory page"
      )
    resource = change.after
  } else {
    if (decodeWikiOrigin(selected.origin).kind !== WIKI_ORIGIN_KIND.upkeep)
      return yield* invalid("Commit is not a Wiki Maintenance change")
    if (change?.action !== CHANGE_ACTION.update || change.before === null || change.after === null)
      return yield* invalid("Maintenance commit must contain exactly one page update")
    if (
      pageHistory[0]?.commitId !== commitId ||
      current.resource.versionId !== change.after.versionId
    )
      return yield* restoreErr(
        "conflict",
        `Memory page changed after Maintenance commit ${commitId}`,
        pageId
      )
    resource = change.before
  }
  const historical = yield* readRecord(repository, "restore", resource, "invalid")
  if (historical.page.lifecycle !== WIKI_PAGE_LIFECYCLE.active)
    return yield* invalid("Selected revision is not an active Memory page")
  const content = yield* replacementContent("restore", pageId, historical.page.content)
  return { content, unchanged: content === current.page.content }
})

export const makeWikiRestoreMethods = (
  repository: ManagedFileRepositoryShape,
  changes: WikiChanges
): WikiRestoreMethods => {
  const restorePlan = (input: {
    readonly pageId: string
    readonly version: WikiRestoreVersion
    readonly head: string
  }) =>
    Effect.fn("Wiki.planRestore")(function* (snapshot: Snapshot) {
      const current = yield* pageIn("restore", snapshot, input.pageId)
      const pageHistory = yield* mapRev(
        repository.history({ resourceId: input.pageId, start: input.head, limit: null }),
        "restore",
        input.pageId
      )
      const value = yield* contentRestoring(repository, current, pageHistory, input.version)
      return { writes: [restoreVersion(current.resource, value.content)], value }
    })

  return {
    contentToRestore: (input) =>
      changes
        .preview(writerOf("restore", input), restorePlan(input))
        .pipe(Effect.map(({ content }) => content)),
    restore: (input) => {
      const writer = writerOf("restore", input, input.expectedHead, [input])
      return changes
        .change(writer, (snapshot) =>
          restorePlan({ ...input, head: input.expectedHead })(snapshot).pipe(
            Effect.tap((p) => (p.value.unchanged ? changes.check(writer, p.writes) : Effect.void)),
            Effect.map((p) => (p.value.unchanged ? { ...p, writes: [] } : p))
          )
        )
        .pipe(Effect.andThen(changes.saved("restore", input.pageId)))
    },
    restoreArchived: (input) =>
      changes
        .change(
          writerOf("restore", input),
          Effect.fn("Wiki.planRestoreArchived")(function* (snapshot) {
            const resource = yield* mapRev(
              repository.get(input.pageId, { at: snapshot.head }),
              "restore",
              input.pageId
            )
            if (resource === null) return yield* notFound("restore", input.pageId)
            if (resource.state !== RESOURCE_STATE.archived)
              return yield* restoreErr(
                "invalid",
                "Only archived Memory pages can be restored",
                input.pageId
              )
            if (
              snapshot.head !== input.expectedHead ||
              resource.versionId !== input.expectedVersion
            )
              return yield* restoreErr("conflict", "Memory page changed", input.pageId)
            const archived = yield* readRecord(repository, "restore", resource)
            if (archived.page.lifecycle !== WIKI_PAGE_LIFECYCLE.active)
              return yield* restoreErr(
                "invalid",
                "Archived page is not an active Memory page",
                input.pageId
              )
            const own = posix.dirname(resource.path)
            const directory = isReadme(resource.path) ? posix.dirname(own) : own
            if (
              directory !== PATH_SEGMENT.current &&
              directoryReadme(snapshot.wholeSet, directory) === undefined
            )
              return yield* restoreErr(
                "blocked",
                `Restore the Memory folder ${directory} first`,
                input.pageId
              )
            const taken = nameTakenBy(snapshot, resource.path)
            if (taken !== undefined)
              return yield* restoreErr(
                "conflict",
                `Memory path or link name is taken by ${taken.resource.path}`,
                input.pageId
              )
            const companionRedirects = yield* restorableCompanionRedirects(
              repository,
              snapshot,
              resource
            )
            return {
              writes: [
                restoreArchivedPage(resource),
                ...companionRedirects.map((redirect) => restoreArchivedPage(redirect.resource))
              ],
              value: undefined
            }
          })
        )
        .pipe(Effect.andThen(changes.saved("restore", input.pageId)))
  }
}

const restorableCompanionRedirects = Effect.fn("Wiki.restorableCompanionRedirects")(function* (
  repository: ManagedFileRepositoryShape,
  snapshot: Snapshot,
  restoredTarget: ResourceVersion
): Effect.fn.Return<ReadonlyArray<PageRecord>, WikiError> {
  const history = yield* mapRev(
    repository.history({ resourceId: restoredTarget.resourceId, start: snapshot.head, limit: 1 }),
    "restore",
    restoredTarget.resourceId
  )
  const archiveCommit = history[0]
  if (archiveCommit === undefined) return []
  const restoredDir = isReadme(restoredTarget.path) ? posix.dirname(restoredTarget.path) : null
  const reservedPaths = [restoredTarget.path]
  const candidates: Array<PageRecord> = []
  for (const change of archiveCommit.changes) {
    if (
      change.action !== CHANGE_ACTION.archive ||
      change.after?.state !== RESOURCE_STATE.archived ||
      change.after.resourceId === restoredTarget.resourceId
    )
      continue
    const current = yield* mapRev(
      repository.get(change.after.resourceId, { at: snapshot.head }),
      "restore",
      change.after.resourceId
    )
    if (current?.state !== RESOURCE_STATE.archived || current.versionId !== change.after.versionId)
      continue
    const record = yield* readRecord(repository, "restore", current)
    if (record.page.lifecycle !== WIKI_PAGE_LIFECYCLE.redirect || record.page.redirectTo === null)
      continue
    const dir = posix.dirname(current.path)
    if (
      dir !== PATH_SEGMENT.current &&
      dir !== restoredDir &&
      directoryReadme(snapshot.wholeSet, dir) === undefined
    )
      continue
    if (nameTakenBy(snapshot, current.path) !== undefined) continue
    const wanted = namesTakenAt([current.path])
    if (reservedPaths.some((other) => takesName(wanted, other))) continue
    reservedPaths.push(current.path)
    candidates.push(record)
  }
  const liveIds = new Set(snapshot.wholeSet.map((r) => r.page.pageId))
  liveIds.add(restoredTarget.resourceId)
  let kept = candidates
  for (;;) {
    const allowed = new Set([...liveIds, ...kept.map((r) => r.page.pageId)])
    const next = kept.filter((r) => r.page.redirectTo !== null && allowed.has(r.page.redirectTo))
    if (next.length === kept.length) return kept
    kept = next
  }
})

export const makeWikiHistoryMethods = (
  repository: ManagedFileRepositoryShape,
  snapshot: () => Effect.Effect<Snapshot, WikiError>,
  { searchCommits = VERSION_SEARCH_COMMITS }: { readonly searchCommits?: number } = {}
): WikiHistoryMethods => {
  const indexed = new Map<
    string,
    { readonly head: string | null; readonly chats: ReadonlyArray<WikiPageChat> }
  >()
  return {
    prepareHistory: () => mapRev(repository.prepareHistory(), "history"),
    collectHistory: (options) =>
      mapRev(repository.collect({ gracePeriodMs: options.gracePeriodDays * 86_400_000 }), "list"),
    history: Effect.fn("Wiki.history")(function* (
      pageId: string,
      options: WikiHistoryRouteOptions
    ) {
      const { head, resource } = yield* activeHeadResource(repository, pageId, true)
      const current = yield* readRecord(repository, "history", resource)
      const commits = yield* mapRev(
        repository.history({ resourceId: pageId, start: head, limit: options.limit }),
        "history",
        pageId
      )
      const summaries = yield* Effect.forEach(
        commits,
        Effect.fn("Wiki.historySummary")(function* (commit: Commit) {
          const change = changeForPage(commit, pageId)
          if (change === undefined)
            return yield* wikiError(
              "history",
              "storage",
              "Page history commit has no matching change",
              { pageId }
            )
          let addedLines = 0
          let removedLines = 0
          for (const part of diffLines(
            yield* readVersionText(repository, pageId, change.before),
            yield* readVersionText(repository, pageId, change.after)
          )) {
            if (part.added) addedLines += part.count
            else if (part.removed) removedLines += part.count
          }
          const restorable = yield* Effect.filter(RESTORE_SIDES, (side) =>
            contentRestoring(repository, current, commits, {
              commitId: commit.commitId,
              side
            }).pipe(
              Effect.map(({ unchanged }) => !unchanged),
              Effect.catchIf(
                (e) =>
                  e.reason === WIKI_ERROR_REASON.invalid || e.reason === WIKI_ERROR_REASON.conflict,
                () => Effect.succeed(false)
              )
            )
          )
          return { ...mapHistory(commit), addedLines, removedLines, restorable }
        }),
        { concurrency: 8 }
      )
      return { pageId, repositoryHead: head, commits: summaries }
    }),
    diff: Effect.fn("Wiki.diff")(function* (pageId: string, options: WikiDiffRouteOptions) {
      const { base, target } = options
      const page = yield* mapRev(
        repository.diffPage(
          base.kind === WIKI_DIFF_BASE.version ? base.version : null,
          target,
          pageId,
          {
            offset: options.offset,
            limit: options.limit,
            tail: false
          }
        ),
        "diff",
        pageId
      )
      return {
        offset: page.offset,
        endOffset: page.endOffset,
        base,
        target,
        hasMore: page.hasMore,
        unifiedDiff: page.unifiedDiff
      }
    }),
    versionDiff: Effect.fn("Wiki.versionDiff")(function* (
      pageId: string,
      options: WikiVersionDiffRouteOptions
    ) {
      const head = yield* mapRev(repository.currentRevision, "diff")
      if (head === null) return yield* notFound("diff", pageId)
      const commits = yield* mapRev(
        repository.history({ resourceId: pageId, start: head, limit: VERSION_SEARCH_COMMITS }),
        "diff",
        pageId
      )
      const known = new Map<string, ResourceVersion>()
      for (const c of commits)
        for (const ch of c.changes)
          for (const v of [ch.before, ch.after])
            if (v?.resourceId === pageId) known.set(v.versionId, v)
      const after = known.get(options.after)
      const before =
        options.before === CHANGE_ENTRY_VERSION.absent ? null : known.get(options.before)
      if (after === undefined || before === undefined) return yield* notFound("diff", pageId)
      const page = yield* mapRev(
        repository.diffVersionsPage(live(before), live(after), {
          offset: 0,
          limit: VERSION_DIFF_CHARS
        }),
        "diff",
        pageId
      )
      return { hasMore: page.hasMore, unifiedDiff: page.unifiedDiff }
    }),
    links: Effect.fn("Wiki.links")(function* (pageId: string) {
      const current = yield* snapshot()
      const byId = new Map(current.wholeSet.map((r) => [r.page.pageId, r] as const))
      const record = byId.get(pageId)
      if (
        record === undefined ||
        record.page.lifecycle !== WIKI_PAGE_LIFECYCLE.active ||
        current.head === null
      )
        return yield* notFound("links", pageId)
      const names = pageNameIndex(current.wholeSet)
      const ref = (sourcePageId: string, token: WikiLinkToken): WikiLink => {
        const targetPageId = resolveWikiLinkTarget(byId, names, sourcePageId, token)
        const fields = {
          sourcePageId,
          target:
            token.fragment === null ? (token.page ?? "") : `${token.page ?? ""}#${token.fragment}`,
          anchor:
            token.fragment === null
              ? { kind: WIKI_LINK_ANCHOR.page }
              : { kind: WIKI_LINK_ANCHOR.heading, heading: token.fragment },
          label:
            token.alias === null
              ? { kind: WIKI_LINK_LABEL.target }
              : { kind: WIKI_LINK_LABEL.alias, alias: token.alias }
        }
        return targetPageId === null
          ? { ...fields, status: WIKI_LINK_STATUS.unresolved }
          : { ...fields, status: WIKI_LINK_STATUS.resolved, targetPageId }
      }
      const outgoing = pageWikiLinks(record).map((t) => ref(pageId, t))
      const backlinks: WikiLink[] = []
      for (const source of current.wholeSet) {
        for (const token of pageWikiLinks(source)) {
          const item = ref(source.page.pageId, token)
          if (item.status === WIKI_LINK_STATUS.resolved && item.targetPageId === pageId)
            backlinks.push(item)
        }
      }
      return { pageId, repositoryHead: current.head, outgoing, backlinks }
    }),
    pageChats: Effect.fn("Wiki.pageChats")(function* (pageIds: ReadonlyArray<string>) {
      const result = new Map<string, ReadonlyArray<WikiPageChat>>()
      if (pageIds.length === 0) return result
      const previousIndex = new Map(indexed)
      const head = yield* mapRev(repository.currentRevision, "list")
      for (const pageId of new Set(pageIds)) {
        const prev = previousIndex.get(pageId)
        if (prev !== undefined && prev.head === head) {
          result.set(pageId, prev.chats)
          continue
        }
        const newer =
          head === null
            ? []
            : yield* mapRev(
                repository.history({
                  resourceId: pageId,
                  start: head,
                  stopBefore: prev?.head ?? null,
                  limit: null
                }),
                "list"
              )
        const chats: WikiPageChat[] = []
        const seen = new Set<string>()
        for (const commit of newer) {
          const sessionId = wikiOriginChat(decodeWikiOrigin(commit.origin))
          if (sessionId === undefined || seen.has(sessionId)) continue
          seen.add(sessionId)
          chats.push({ sessionId, savedAt: commit.timestamp })
        }
        if (head !== null)
          for (const c of prev?.chats ?? []) if (!seen.has(c.sessionId)) chats.push(c)
        if (indexed.get(pageId) === prev) indexed.set(pageId, { head, chats })
        result.set(pageId, chats)
      }
      return result
    }),
    lineOrigin: Effect.fn("Wiki.lineOrigin")(function* (pageId: string, text: string) {
      const { head, resource } = yield* activeHeadResource(repository, pageId, false)
      const readLines = (v: ResourceVersion | null) =>
        readVersionText(repository, pageId, v).pipe(
          Effect.map((content) => (v === null ? [] : content.split("\n").map((l) => l.trim())))
        )
      const wanted = text.trim()
      const holding = new Set((yield* readLines(resource)).filter((l) => l.includes(wanted)))
      const [line] = holding
      if (wanted === "" || line === undefined) return { kind: "absent" } satisfies WikiLineOrigin
      if (holding.size > 1)
        return { kind: "ambiguous", lines: holding.size } satisfies WikiLineOrigin
      const commits = yield* mapRev(
        repository.history({ resourceId: pageId, start: head, limit: searchCommits }),
        "history",
        pageId
      )
      for (const commit of commits) {
        const change = changeForPage(commit, pageId)
        if (change === undefined || (yield* readLines(live(change.before))).includes(line)) continue
        return {
          kind: "added",
          line,
          timestamp: commit.timestamp,
          actor: commit.actor,
          origin: decodeWikiOrigin(commit.origin),
          reason: commit.reason
        } satisfies WikiLineOrigin
      }
      if (commits.length >= searchCommits)
        return { kind: "older", searched: commits.length } satisfies WikiLineOrigin
      return yield* wikiError(
        "history",
        "storage",
        "Page history does not reach its first version",
        { pageId }
      )
    })
  }
}
