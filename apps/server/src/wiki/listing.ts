import {
  CHANGE_ACTION,
  CorruptRepositoryError,
  RESOURCE_STATE,
  type Commit,
  type ManagedFileRepositoryShape,
  type RevisionError
} from "@arden-hq/revisions/effect"
import { IsoDateTimeStringSchema } from "@arden-hq/protocol/effect/common"
import {
  WIKI_LIST_START,
  WIKI_NEXT_PAGE,
  WIKI_PAGE_LIFECYCLE,
  WIKI_PAGE_LIST,
  WIKI_PAGE_MAX_LIMIT,
  type WikiArchivedPages,
  type WikiPage,
  type WikiPageListOptions,
  type WikiPagePage
} from "@arden-hq/protocol/wiki"
import { DateTime, Deferred, Effect, Exit, Option, Schema } from "effect"

import { decodeOpaque, encodeOpaque } from "../lib/opaque-ref.js"
import { shownToRuns } from "./change.js"
import { isCodeOwnedPage } from "./code-owned-pages.js"
import { mapRev, wikiError, type WikiError } from "./errors.js"
import {
  detail,
  loadSnapshot,
  notFound,
  readRecord,
  summary,
  type PageRecord,
  type PageTimes,
  type Snapshot
} from "./snapshot.js"

interface WikiChangesPage {
  readonly entries: ReadonlyArray<{
    readonly revision: string
    readonly timestamp: string
    readonly actor: string
    readonly origin: string
    readonly reason: string
    readonly changes: ReadonlyArray<{
      readonly action: string
      readonly path: string
      readonly beforePath: string | null
      readonly afterPath: string | null
    }>
  }>
  readonly hasMore: boolean
}

export interface WikiListingMethods {
  readonly head: () => Effect.Effect<string | null, WikiError>
  readonly snapshot: () => Effect.Effect<Snapshot, WikiError>
  readonly list: (options: WikiPageListOptions) => Effect.Effect<WikiPagePage, WikiError>
  readonly listArchived: () => Effect.Effect<WikiArchivedPages, WikiError>
  readonly listChanges: (input: {
    readonly since: string
    readonly offset: number
    readonly limit: number
  }) => Effect.Effect<WikiChangesPage, WikiError>
  readonly read: (pageId: string) => Effect.Effect<WikiPage, WikiError>
  readonly pageTimes: (
    head: string | null
  ) => Effect.Effect<ReadonlyMap<string, PageTimes>, WikiError>
}

type TimeMap = ReadonlyMap<string, PageTimes>

const deriveTimestamps = Effect.fn("Wiki.deriveTimestamps")(function* (
  repository: Pick<ManagedFileRepositoryShape, "inspectCommit">,
  head: string,
  base: { readonly head: string; readonly times: TimeMap } | undefined
): Effect.fn.Return<TimeMap, RevisionError> {
  const mutable = new Map<string, { createdAt: string | null; updatedAt: string | null }>()
  const seen = new Set<string>()
  let cursor: string | null = head
  while (cursor !== null) {
    if (cursor === base?.head) {
      const merged = new Map(base.times)
      for (const [id, t] of mutable)
        merged.set(id, {
          createdAt: base.times.get(id)?.createdAt ?? t.createdAt,
          updatedAt: t.updatedAt ?? base.times.get(id)?.updatedAt ?? null
        })
      return merged
    }
    if (seen.has(cursor))
      return yield* new CorruptRepositoryError({
        message: `commit history contains a cycle at ${cursor}`
      })
    seen.add(cursor)
    const commit: Commit = yield* repository.inspectCommit(cursor)
    for (const change of commit.changes) {
      const v = change.after ?? change.before
      if (v === null) continue
      const times = mutable.get(v.resourceId) ?? { createdAt: null, updatedAt: null }
      times.updatedAt ??= commit.timestamp
      if (change.action === CHANGE_ACTION.create) times.createdAt = commit.timestamp
      mutable.set(v.resourceId, times)
    }
    cursor = commit.parentId
  }
  return mutable
})

const makeTimestampCache = (repository: Pick<ManagedFileRepositoryShape, "inspectCommit">) => {
  const byHead = new Map<string, Deferred.Deferred<TimeMap, RevisionError>>()
  let latest: { readonly head: string; readonly times: TimeMap } | undefined
  const touch = (head: string, value: Deferred.Deferred<TimeMap, RevisionError>) => {
    byHead.delete(head)
    byHead.set(head, value)
    while (byHead.size > 4) {
      const oldest = byHead.keys().next().value
      if (oldest === undefined) return
      byHead.delete(oldest)
    }
  }
  const forHead = (head: string): Effect.Effect<TimeMap, RevisionError> =>
    Effect.suspend(() => {
      const cached = byHead.get(head)
      if (cached !== undefined) {
        touch(head, cached)
        return Deferred.await(cached)
      }
      const pending = Deferred.makeUnsafe<TimeMap, RevisionError>()
      touch(head, pending)
      return Effect.uninterruptible(
        deriveTimestamps(repository, head, latest).pipe(
          Effect.onExit((exit) =>
            Effect.suspend(() => {
              if (Exit.isFailure(exit) && byHead.get(head) === pending) byHead.delete(head)
              if (Exit.isSuccess(exit)) latest = { head, times: exit.value }
              return Deferred.done(pending, exit)
            })
          )
        )
      )
    })
  return {
    forHead,
    forPages: (
      head: string | null,
      ids: ReadonlySet<string>
    ): Effect.Effect<TimeMap, RevisionError> =>
      head === null || ids.size === 0
        ? Effect.succeed(new Map())
        : forHead(head).pipe(
            Effect.map(
              (all) =>
                new Map(
                  [...ids].map((id) => [id, all.get(id) ?? { createdAt: null, updatedAt: null }])
                )
            )
          )
  }
}

const WikiListCursorSchema = Schema.Struct({
  repositoryHead: Schema.NullOr(
    Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(512))
  ),
  path: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4_096)),
  pageId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(512)),
  includeRedirects: Schema.Boolean
})
type WikiListCursor = typeof WikiListCursorSchema.Type

const compareText = (a: string, b: string): number => {
  if (a === b) return 0
  return a < b ? -1 : 1
}

const compareWikiPage = (a: PageRecord, b: PageRecord): number =>
  compareText(a.resource.path, b.resource.path) || compareText(a.page.pageId, b.page.pageId)

export const makeWikiListingMethods = (
  repository: ManagedFileRepositoryShape
): WikiListingMethods => {
  const pageTimestamps = makeTimestampCache(repository)
  const head = Effect.fn("Wiki.head")(function* () {
    return yield* mapRev(repository.currentRevision, "list")
  })
  let cached: Snapshot | undefined
  const snapshot = Effect.fn("Wiki.snapshot")(function* () {
    const current = yield* head()
    if (cached?.head === current) return cached
    cached = yield* loadSnapshot(repository, "list", cached)
    return cached
  })
  const shownIn = (limit: number) =>
    mapRev(repository.history({ limit }), "list").pipe(
      Effect.map((read) => ({
        complete: read.length < limit,
        commits: read.flatMap((c) => {
          const changes = c.changes.filter(shownToRuns)
          return changes.length === 0 ? [] : [{ ...c, changes }]
        })
      }))
    )

  return {
    head,
    snapshot,
    list: Effect.fn("Wiki.list")(function* (
      options: WikiPageListOptions
    ): Effect.fn.Return<WikiPagePage, WikiError> {
      const current = yield* snapshot()
      const { includeRedirects, limit, start } = options
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > WIKI_PAGE_MAX_LIMIT)
        return yield* wikiError("list", "invalid", "Invalid Memory page limit")
      const cursor =
        start.kind === WIKI_LIST_START.after
          ? yield* Option.match(decodeOpaque(WikiListCursorSchema, start.cursor), {
              onNone: () => wikiError("list", "invalid", "Invalid Memory page cursor"),
              onSome: Effect.succeed
            })
          : null
      if (
        cursor !== null &&
        (cursor.repositoryHead !== current.head || cursor.includeRedirects !== includeRedirects)
      )
        return yield* wikiError("list", "conflict", "Memory changed while reading pages")
      const currentHead = current.head
      if (currentHead === null) return { kind: WIKI_PAGE_LIST.empty }
      const shown = (
        includeRedirects
          ? [...current.wholeSet]
          : current.wholeSet.filter((r) => r.page.lifecycle === WIKI_PAGE_LIFECYCLE.active)
      )
        .sort(compareWikiPage)
        .filter(
          (r) =>
            cursor === null ||
            r.resource.path > cursor.path ||
            (r.resource.path === cursor.path && r.page.pageId > cursor.pageId)
        )
      const selected = shown.slice(0, limit)
      const last = selected.at(-1)
      const times = yield* mapRev(
        pageTimestamps.forPages(currentHead, new Set(selected.map((r) => r.page.pageId))),
        "list"
      )
      return {
        kind: WIKI_PAGE_LIST.snapshot,
        repositoryHead: currentHead,
        pages: selected.map((r) => summary(r, currentHead, times.get(r.page.pageId))),
        next:
          shown.length > limit && last !== undefined
            ? {
                kind: WIKI_NEXT_PAGE.more,
                cursor: encodeOpaque({
                  repositoryHead: currentHead,
                  path: last.resource.path,
                  pageId: last.page.pageId,
                  includeRedirects
                } satisfies WikiListCursor)
              }
            : { kind: WIKI_NEXT_PAGE.end }
      }
    }),
    listArchived: Effect.fn("Wiki.listArchived")(function* (): Effect.fn.Return<
      WikiArchivedPages,
      WikiError
    > {
      const currentHead = yield* head()
      if (currentHead === null) return { kind: WIKI_PAGE_LIST.empty }
      const archivedResources = (yield* mapRev(
        repository.listResources({ at: currentHead, includeArchived: true }),
        "list"
      )).filter(
        (r) =>
          r.state === RESOURCE_STATE.archived && r.path.endsWith(".md") && !isCodeOwnedPage(r.path)
      )
      const records: PageRecord[] = []
      for (const resource of archivedResources) {
        const record = yield* readRecord(repository, "list", resource)
        if (record.page.lifecycle === WIKI_PAGE_LIFECYCLE.active) records.push(record)
      }
      const times = yield* mapRev(
        pageTimestamps.forPages(currentHead, new Set(records.map((r) => r.page.pageId))),
        "list"
      )
      const sorted = [...records].sort((a, b) => {
        const aTime = times.get(a.page.pageId)?.updatedAt ?? ""
        const bTime = times.get(b.page.pageId)?.updatedAt ?? ""
        return compareText(bTime, aTime) || compareWikiPage(a, b)
      })
      return {
        kind: WIKI_PAGE_LIST.snapshot,
        repositoryHead: currentHead,
        pages: sorted.map((r) => summary(r, currentHead, times.get(r.page.pageId)))
      }
    }),
    listChanges: Effect.fn("Wiki.listChanges")(function* (input) {
      if (
        !Number.isSafeInteger(input.offset) ||
        input.offset < 0 ||
        input.offset > 10_000 ||
        !Number.isSafeInteger(input.limit) ||
        input.limit < 1 ||
        input.limit > 200
      )
        return yield* wikiError("list", "invalid", "Invalid Memory change page bounds")
      const since = yield* Schema.decodeUnknownEffect(IsoDateTimeStringSchema)(input.since).pipe(
        Effect.mapError((cause) =>
          wikiError("list", "invalid", "Invalid Memory change timestamp", { cause })
        )
      )
      const sinceDt = DateTime.make(since)
      if (Option.isNone(sinceDt))
        return yield* wikiError("list", "invalid", "Invalid Memory change timestamp")
      const wanted = input.offset + input.limit + 1
      let fetchLimit = wanted
      let read = yield* shownIn(fetchLimit)
      while (!read.complete && read.commits.length < wanted) {
        fetchLimit += wanted - read.commits.length
        read = yield* shownIn(fetchLimit)
      }
      const recent: Array<(typeof read.commits)[number]> = []
      for (const commit of read.commits) {
        const ts = DateTime.make(commit.timestamp)
        if (Option.isNone(ts))
          return yield* wikiError("list", "corrupt", "Memory history contains an invalid timestamp")
        if (DateTime.toEpochMillis(ts.value) >= DateTime.toEpochMillis(sinceDt.value))
          recent.push(commit)
      }
      const visible = recent.slice(input.offset, input.offset + input.limit)
      const entries = yield* Effect.try({
        try: () =>
          visible.map((c) => ({
            revision: c.commitId,
            timestamp: c.timestamp,
            actor: c.actor,
            origin: c.origin,
            reason: c.reason,
            changes: c.changes.map((ch) => {
              const path = ch.after?.path ?? ch.before?.path
              if (path === undefined) throw new Error("revision change has no path")
              return {
                action: ch.action,
                path,
                beforePath: ch.before?.path ?? null,
                afterPath: ch.after?.path ?? null
              }
            })
          })),
        catch: (cause) =>
          wikiError("list", "corrupt", "Memory history contains an invalid change", { cause })
      })
      return { entries, hasMore: recent.length > input.offset + visible.length }
    }),
    read: Effect.fn("Wiki.read")(function* (pageId: string) {
      const current = yield* snapshot()
      const currentHead = current.head
      if (currentHead === null) return yield* notFound("read", pageId)
      const active = current.wholeSet.find((c) => c.page.pageId === pageId)
      const record =
        active !== undefined
          ? active
          : yield* Effect.gen(function* () {
              const resource = yield* mapRev(
                repository.get(pageId, { at: currentHead }),
                "read",
                pageId
              )
              if (
                resource === null ||
                !resource.path.endsWith(".md") ||
                isCodeOwnedPage(resource.path)
              )
                return yield* notFound("read", pageId)
              return yield* readRecord(repository, "read", resource)
            })
      const times = yield* mapRev(
        pageTimestamps.forPages(currentHead, new Set([pageId])),
        "read",
        pageId
      )
      return detail(record, currentHead, times.get(pageId))
    }),
    pageTimes: Effect.fn("Wiki.pageTimes")(function* (at: string | null) {
      return at === null
        ? new Map<string, PageTimes>()
        : yield* mapRev(pageTimestamps.forHead(at), "list")
    })
  }
}
