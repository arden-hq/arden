import {
  PATH_SEGMENT,
  RESOURCE_STATE,
  WORKING_FILE_CHANGE_KIND,
  type AdoptableWorkingChange,
  type CommitResult,
  type ManagedFileRepositoryShape,
  type ResourceVersion,
  type RevisionError
} from "@arden-hq/revisions/effect"
import { WIKI_PAGE_LIFECYCLE } from "@arden-hq/protocol/wiki"
import { isWithin } from "@arden-hq/std/paths"
import { Effect, Option } from "effect"
import { posix } from "node:path"

import {
  KNOWLEDGE_PAGE_HARD_CHARS,
  corePageBudget,
  createRefusal,
  knowledgePageLimitRefusal,
  overPageLimit,
  pageLimitRefusal
} from "../memory/core-memory.js"
import type { SpaceStoreError } from "../persistence/spaces/store.js"
import {
  GLOBAL_WIKI_LOCATION_AUTHORITY,
  requireNewPagePlace,
  requireWikiWritePaths,
  resolveWikiWriteBoundary,
  type WikiWriteBoundary
} from "./authority.js"
import { codeOwnedPage, isCodeOwnedPage } from "./code-owned-pages.js"
import {
  PAGE_KIND,
  pageKind,
  producingAutomation,
  recordFolders,
  type RecordFolders
} from "./collections.js"
import {
  WIKI_PAGE_ACTION,
  WikiCommitRuleError,
  archivePage,
  cascadeArchivePage,
  decoder,
  type PageVersion,
  type WikiCommitError,
  type WikiCommitPoint,
  type WikiPageAction,
  type WikiWrite,
  type WikiWriter
} from "./commit-write-types.js"
import { wikiError, type WikiError } from "./errors.js"
import {
  guardedLines,
  openRetractions,
  putBack,
  retractionRefusal,
  type OpenRetraction
} from "./forgotten.js"
import {
  WIKI_ORIGIN_KIND,
  encodeWikiOrigin,
  isAutomatedOrigin,
  isCaptureWriter,
  isOutsideEdit,
  isOwnerOrigin,
  isProducer,
  isSpacePageWriter,
  isUpkeep,
  type WikiCommitIdentity,
  type WikiCommitOrigin
} from "./origin.js"
import {
  aliasesAreHuman,
  isReadme,
  namesTakenAt,
  parseWikiPage,
  takesName,
  type ParsedWikiPage
} from "./page.js"
import {
  brokenRedirect,
  incomingRedirects,
  loadSnapshot,
  redirectTargetId,
  type PageRecord,
  type Snapshot
} from "./snapshot.js"
import { spacePageCheck } from "./space-index.js"

export { archivePage, createPage, mergePage, movePage, updatePage } from "./commit-write-types.js"

export const archiveWithRedirects = (
  pages: ReadonlyArray<PageRecord>,
  targets: ReadonlyArray<PageVersion>
): ReadonlyArray<WikiWrite> => {
  const targetIds = new Set(targets.map((target) => target.resourceId))
  const redirects = incomingRedirects(pages, targetIds)
  return [
    ...targets.map((target) => archivePage(target)),
    ...redirects.map((redirect) => cascadeArchivePage(redirect.resource))
  ]
}

interface ResolvedWrite {
  readonly action: WikiPageAction
  readonly cascade: boolean
  readonly resourceId: string
  readonly before: ResourceVersion | null
  readonly path: { readonly before: string | undefined; readonly after: string | undefined }
  readonly given: Uint8Array | undefined
  readonly page: Option.Option<ParsedWikiPage>
  readonly beforeContent: Effect.Effect<Uint8Array | null, RevisionError>
  readonly pageBefore: Effect.Effect<Option.Option<ParsedWikiPage>, RevisionError>
}

interface CommitView {
  readonly repository: ManagedFileRepositoryShape
  readonly origin: WikiCommitOrigin
  readonly folders: Effect.Effect<RecordFolders, RevisionError>
  readonly occupied: Effect.Effect<ReadonlyMap<string, string>, RevisionError>
  readonly archivedIds: ReadonlySet<string>
  readonly sameCommitDirs: ReadonlySet<string>
  readonly guarded: Effect.Effect<ReadonlyMap<string, OpenRetraction>, RevisionError>
  readonly spaceOwns: (pageId: string, path: string) => Effect.Effect<boolean, SpaceStoreError>
  readonly snapshot: Effect.Effect<Snapshot, WikiError>
  readonly boundary: Effect.Effect<WikiWriteBoundary | undefined, WikiError>
}

const ruleError = (rule: WikiCommitRuleError["rule"], message: string): WikiCommitRuleError =>
  new WikiCommitRuleError({ rule, message })

const readPage = (
  bytes: Uint8Array | null | undefined
): Effect.Effect<Option.Option<ParsedWikiPage>> =>
  bytes === null || bytes === undefined
    ? Effect.succeed(Option.none())
    : parseWikiPage(decoder.decode(bytes)).pipe(Effect.option)

const resolveWrite = Effect.fn("Wiki.resolveWrite")(function* (
  repository: ManagedFileRepositoryShape,
  write: WikiWrite
): Effect.fn.Return<ResolvedWrite, RevisionError> {
  const { action, operation } = write
  const cascade = write.action === WIKI_PAGE_ACTION.archive && write.cascade
  const before = operation._tag === "Create" ? null : yield* repository.get(operation.resourceId)
  const moved = "path" in operation ? operation.path : undefined
  const given = "content" in operation ? operation.content : undefined
  const beforeContent = yield* Effect.cached(
    before === null ? Effect.succeed(null) : repository.readVersion(before)
  )
  return {
    action,
    cascade,
    resourceId: operation.resourceId,
    before,
    path: {
      before: before?.path,
      after: operation._tag === "Archive" ? undefined : (moved ?? before?.path)
    },
    given,
    page: yield* readPage(given),
    beforeContent,
    pageBefore: yield* Effect.cached(beforeContent.pipe(Effect.flatMap(readPage)))
  }
})

const currentRecordFolders = Effect.fn("Wiki.currentRecordFolders")(function* (
  repository: ManagedFileRepositoryShape,
  active: Effect.Effect<ReadonlyArray<ResourceVersion>, RevisionError>
): Effect.fn.Return<RecordFolders, RevisionError> {
  const pages = yield* Effect.forEach(
    (yield* active).filter((r) => isReadme(r.path)),
    (resource) =>
      repository
        .readVersion(resource)
        .pipe(
          Effect.flatMap(readPage),
          Effect.map(Option.map((page): PageRecord => ({ resource, page })))
        )
  )
  return recordFolders(pages.flatMap(Option.toArray))
})

const occupiedAfter = (
  active: ReadonlyArray<ResourceVersion>,
  writes: ReadonlyArray<ResolvedWrite>
): ReadonlyMap<string, string> => {
  const paths = new Map(active.map((r) => [r.resourceId, r.path] as const))
  for (const w of writes) {
    if (w.path.after === undefined) paths.delete(w.resourceId)
    else paths.set(w.resourceId, w.path.after)
  }
  return paths
}

const readmeBesideItsPage = (one: string, other: string): boolean => {
  const [readme, page] = isReadme(one) ? [one, other] : [other, one]
  return isReadme(readme) && `${posix.dirname(readme)}.md`.toLowerCase() === page.toLowerCase()
}

const pageBody = (bytes: Uint8Array): Effect.Effect<string> => {
  const text = decoder.decode(bytes)
  return parseWikiPage(text).pipe(
    Effect.map((p) => {
      const summary = typeof p.metadata["summary"] === "string" ? p.metadata["summary"] : ""
      return summary === "" ? p.body : `${summary}\n${p.body}`
    }),
    Effect.orElseSucceed(() => text)
  )
}

const wasUnmerged = Effect.fn("Wiki.wasUnmerged")(function* (
  repository: ManagedFileRepositoryShape,
  resourceId: string
): Effect.fn.Return<boolean, RevisionError> {
  for (const commit of yield* repository.history({ resourceId, limit: null })) {
    const version = commit.changes.find(
      (c) => (c.after ?? c.before)?.resourceId === resourceId
    )?.after
    if (version?.state !== RESOURCE_STATE.active) continue
    const earlier = yield* readPage(yield* repository.readVersion(version))
    if (Option.isSome(earlier) && earlier.value.lifecycle === WIKI_PAGE_LIFECYCLE.redirect)
      return true
  }
  return false
})

const isCascadeArchivedRedirect = Effect.fn("Wiki.isCascadeArchivedRedirect")(function* (
  { snapshot, archivedIds, origin }: Pick<CommitView, "snapshot" | "archivedIds" | "origin">,
  w: ResolvedWrite
): Effect.fn.Return<boolean, WikiCommitError> {
  if (w.action !== WIKI_PAGE_ACTION.archive || !w.cascade) return false
  const page = yield* w.pageBefore
  if (Option.isNone(page) || page.value.lifecycle !== WIKI_PAGE_LIFECYCLE.redirect) return false
  if (origin.kind === WIKI_ORIGIN_KIND.system && origin.name === "wiki.retention") return true
  const target = redirectTargetId((yield* snapshot).wholeSet, w.resourceId)
  return target !== null && archivedIds.has(target)
})

const keepsCodeOwnedPage = (origin: WikiCommitOrigin, w: ResolvedWrite): boolean => {
  if (w.action === "archive") return false
  if (w.action === "move" && w.path.after !== w.path.before) return false
  if (
    (w.action === "create" || w.action === "new_page" || w.action === "publish") &&
    w.before === null
  )
    return codeOwnedPage(w.path.after ?? "")?.madeBy === origin.kind
  return Option.isNone(w.page) || w.page.value.lifecycle === WIKI_PAGE_LIFECYCLE.active
}

type CommitRule = {
  readonly binds?: (origin: WikiCommitOrigin) => boolean
  readonly check: (view: CommitView, write: ResolvedWrite) => Effect.Effect<void, WikiCommitError>
}

const COMMIT_RULES: ReadonlyArray<CommitRule> = [
  {
    check: (_v, w) => {
      const refused =
        w.action === "new_page" && w.path.after !== undefined
          ? createRefusal(w.path.after)
          : undefined
      return refused === undefined
        ? Effect.void
        : wikiError("create", refused.code, refused.message)
    }
  },
  {
    check: Effect.fn("Wiki.requireActivePage")(function* (view, w) {
      if (w.action !== "edit" && w.action !== "archive" && w.action !== "merge") return
      const page = yield* w.pageBefore
      if (Option.isNone(page) || page.value.lifecycle === WIKI_PAGE_LIFECYCLE.active) return
      if (yield* isCascadeArchivedRedirect(view, w)) return
      return yield* w.action === "edit"
        ? wikiError("update", "invalid", "Only active Memory pages can be updated", {
            pageId: w.resourceId
          })
        : wikiError(w.action, "invalid", "Only active Memory pages can be retired", {
            pageId: w.resourceId
          })
    })
  },
  {
    check: Effect.fn("Wiki.requireWithinBoundary")(function* (view, w) {
      if (yield* isCascadeArchivedRedirect(view, w)) return
      yield* requireWikiWritePaths(
        yield* view.boundary,
        "update",
        [w.path.before, w.path.after].filter((p) => p !== undefined)
      )
    })
  },
  {
    check: Effect.fn("Wiki.requirePlacedNewPage")(function* (
      { snapshot, boundary, spaceOwns, sameCommitDirs },
      w
    ) {
      if (w.action === "new_page" && w.path.after !== undefined)
        yield* requireNewPagePlace(
          yield* snapshot,
          yield* boundary,
          spaceOwns,
          w.path.after,
          sameCommitDirs
        )
    })
  },
  {
    check: Effect.fn("Wiki.requireDirectoryEmptied")(function* (view, w) {
      const path = w.path.before
      if ((w.action !== "archive" && w.action !== "merge") || path === undefined || !isReadme(path))
        return
      if (yield* isCascadeArchivedRedirect(view, w)) return
      const dir = posix.dirname(path)
      const after = yield* view.occupied
      if (
        [...after].some(
          ([id, other]) => id !== w.resourceId && isReadme(other) && posix.dirname(other) === dir
        )
      )
        return
      const child = (yield* view.snapshot).wholeSet.find((r) => {
        if (r.page.pageId === w.resourceId || r.page.lifecycle !== WIKI_PAGE_LIFECYCLE.active)
          return false
        const target = after.get(r.page.pageId)
        return target !== undefined && isWithin(`/${dir}`, `/${target}`)
      })
      if (child !== undefined)
        return yield* wikiError(w.action, "blocked", `Active Memory pages remain in ${dir}`, {
          pageId: w.resourceId
        })
    })
  },
  {
    check: Effect.fn("Wiki.requireRedirectTargetKept")(function* ({ snapshot, archivedIds }, w) {
      if (w.action !== "archive") return
      const { wholeSet } = yield* snapshot
      const remaining = wholeSet.filter((r) => !archivedIds.has(r.page.pageId))
      if (brokenRedirect(remaining) === undefined) return
      const broken = incomingRedirects(wholeSet, new Set([w.resourceId])).find(
        (r) => !archivedIds.has(r.page.pageId)
      )
      if (broken !== undefined)
        return yield* wikiError(
          "archive",
          "invalid",
          `Page is still the target of redirect ${broken.page.pageId}`,
          {
            pageId: w.resourceId
          }
        )
    })
  },
  {
    check: Effect.fn("Wiki.requireSpacePageKept")(function* ({ origin, spaceOwns }, w) {
      const path = w.path.before
      if (path === undefined) return
      const retires = w.action === "merge" || w.path.after !== path
      if (!retires && !(w.action === "restore_version" && isCaptureWriter(origin))) return
      if (!(yield* spaceOwns(w.resourceId, path))) return
      return yield* ruleError(
        "space",
        retires
          ? `${path} is a Space's own page. Move or archive the Space first. Nothing was saved.`
          : `${path} belongs to a Space. Capture does not restore an earlier version of a Space's page. Nothing was saved.`
      )
    })
  },
  {
    check: Effect.fn("Wiki.requireNameFree")(function* ({ occupied }, w) {
      const path = w.path.after
      if (
        path === undefined ||
        (w.before?.state === RESOURCE_STATE.active && w.path.before === path)
      )
        return
      const wanted = namesTakenAt([path])
      for (const [resourceId, other] of yield* occupied) {
        if (
          resourceId === w.resourceId ||
          !takesName(wanted, other) ||
          readmeBesideItsPage(path, other)
        )
          continue
        return yield* ruleError(
          "names",
          `${path} would take a path or link name that ${other} holds. Nothing was saved. Choose another path.`
        )
      }
    })
  },
  {
    binds: (origin) => !isOwnerOrigin(origin),
    check: (_v, w) =>
      w.before === null ||
      w.action === "merge" ||
      Option.isNone(w.page) ||
      w.page.value.lifecycle !== "redirect"
        ? Effect.void
        : ruleError(
            "retire",
            `${w.before.path} would become a redirect, which only a merge makes. Nothing was saved.`
          )
  },
  {
    check: (_v, { page, resourceId }) =>
      Option.isNone(page) || aliasesAreHuman(page.value.title, page.value.aliases)
        ? Effect.void
        : ruleError(
            "aliases",
            `Memory page ${resourceId} keeps a path or a repeated name as an alias`
          )
  },
  {
    binds: isUpkeep,
    check: Effect.fn("Wiki.requireNotRecord")(function* (view, w) {
      if (yield* isCascadeArchivedRedirect(view, w)) return
      for (const path of [w.path.before, w.path.after]) {
        if (path === undefined) continue
        const kind = pageKind(yield* view.folders, path)
        if (kind.kind === PAGE_KIND.knowledge) continue
        return yield* ruleError(
          "records",
          `${path} is ${kind.kind === PAGE_KIND.record ? "a record" : "the contract"} of ${kind.folder.directory}/, kept as its producer wrote it. ` +
            "Wiki Maintenance reads it but does not change it. Nothing was saved. Put what it says on a subject page instead."
        )
      }
    })
  },
  {
    check: Effect.fn("Wiki.requireNoMoveIntoRecords")(function* ({ folders }, w) {
      if (w.action !== "move" || w.path.after === undefined) return
      const producer = producingAutomation(yield* folders, w.path.after)
      if (producer !== undefined)
        return yield* ruleError(
          "records",
          `${w.path.after} is in the record folder of Automation ${producer}, which only it fills, by publishing reports. Nothing was moved.`
        )
    })
  },
  {
    binds: isAutomatedOrigin,
    check: Effect.fn("Wiki.requireAutomatedRecordWrite")(function* (view, w) {
      if (w.action === "create" || w.action === "new_page" || w.action === "publish") {
        if (w.before !== null || w.path.after === undefined) return
        const producer = producingAutomation(yield* view.folders, w.path.after)
        if (
          producer !== undefined &&
          !(w.action === WIKI_PAGE_ACTION.publish && isProducer(view.origin, producer))
        )
          return yield* ruleError(
            "records",
            `${w.path.after} is in the record folder of Automation ${producer}; only that Automation adds pages to it, by publishing reports. Nothing was saved.`
          )
        return
      }
      if (
        (w.action === "move" || w.action === "archive" || w.action === "merge") &&
        w.path.before !== undefined
      ) {
        if (yield* isCascadeArchivedRedirect(view, w)) return
        const producer = producingAutomation(yield* view.folders, w.path.before)
        if (producer !== undefined)
          return yield* ruleError(
            "records",
            `${w.path.before} belongs to the record folder of Automation ${producer}. An Automation run does not move, archive or merge away its pages. Nothing was saved.`
          )
      }
    })
  },
  {
    binds: isAutomatedOrigin,
    check: Effect.fn("Wiki.requireAutomatedRetirement")(function* (view, w) {
      if ((w.action !== "archive" && w.action !== "merge") || w.path.before === undefined) return
      if (yield* isCascadeArchivedRedirect(view, w)) return
      if (posix.dirname(w.path.before) === PATH_SEGMENT.current)
        return yield* ruleError(
          "retire",
          `${w.path.before} is at the Memory root. An Automation run does not archive or merge it. Nothing was saved.`
        )
      if (w.action === "merge" && (yield* wasUnmerged(view.repository, w.resourceId)))
        return yield* ruleError(
          "retire",
          `${w.path.before} was merged before and then restored, so it stays its own page. Leave it.`
        )
    })
  },
  {
    binds: (origin) => !isOutsideEdit(origin),
    check: Effect.fn("Wiki.refuseGrowthOverLimit")(function* ({ origin, folders }, w) {
      const path = w.path.after
      if (path === undefined) return
      const coreBudget = corePageBudget({ path, pageId: w.resourceId })
      if (coreBudget !== undefined) {
        const overAt = (at: string, page: Option.Option<ParsedWikiPage>) =>
          Option.isNone(page)
            ? undefined
            : overPageLimit({ path: at, pageId: w.resourceId, body: page.value.body })
        const over = overAt(path, w.given === undefined ? yield* w.pageBefore : w.page)
        if (over === undefined) return
        const was =
          w.before?.state === RESOURCE_STATE.active
            ? overAt(w.before.path, yield* w.pageBefore)
            : undefined
        if (was === undefined || over.chars > was.chars)
          return yield* ruleError("size", pageLimitRefusal(isOwnerOrigin(origin), path, over))
        return
      }
      if (isCodeOwnedPage(path)) return
      if (pageKind(yield* folders, path).kind !== PAGE_KIND.knowledge) return
      const nextPage = w.given === undefined ? yield* w.pageBefore : w.page
      if (Option.isNone(nextPage) || nextPage.value.body.length <= KNOWLEDGE_PAGE_HARD_CHARS) return
      const prevPage =
        w.before?.state === RESOURCE_STATE.active ? yield* w.pageBefore : Option.none()
      const prevChars = Option.isSome(prevPage) ? prevPage.value.body.length : 0
      if (prevChars <= KNOWLEDGE_PAGE_HARD_CHARS || nextPage.value.body.length > prevChars)
        return yield* ruleError("size", knowledgePageLimitRefusal(path, nextPage.value.body.length))
    })
  },
  {
    check: Effect.fn("Wiki.requireCodeOwnedPageKept")(function* ({ origin }, w) {
      const path = [w.path.before, w.path.after].find((c) => c !== undefined && isCodeOwnedPage(c))
      if (path === undefined) return
      if (!isOwnerOrigin(origin))
        return yield* ruleError(
          "code_owned",
          `${path} is kept by Arden for the owner. Nothing was saved; leave it unchanged.`
        )
      if (!keepsCodeOwnedPage(origin, w))
        return yield* ruleError(
          "code_owned",
          `${path} cannot be made, moved, renamed, merged or archived by hand. Nothing was saved. ${path} ${codeOwnedPage(path)?.holds ?? ""}`
        )
    })
  },
  {
    binds: (origin) => !isOwnerOrigin(origin) && !isSpacePageWriter(origin),
    check: Effect.fn("Wiki.requireNoRetractedLine")(function* ({ guarded }, w) {
      const path = w.path.after
      if (path === undefined || isCodeOwnedPage(path)) return
      const lines = yield* guarded
      if (lines.size === 0) return
      const source = w.given ?? (w.action === "restore_archived" ? yield* w.beforeContent : null)
      if (source === null) return
      const after = yield* pageBody(source)
      const had =
        w.before?.state === RESOURCE_STATE.active
          ? yield* pageBody((yield* w.beforeContent) ?? new Uint8Array())
          : undefined
      const entry = putBack(lines, had, after)
      if (entry !== undefined) return yield* ruleError("retraction", retractionRefusal(path, entry))
    })
  }
]

export const requireCommitRules = Effect.fn("Wiki.requireCommitRules")(function* (
  { repository, spaces }: WikiCommitPoint,
  { origin, authority }: WikiWriter,
  writes: ReadonlyArray<WikiWrite>
): Effect.fn.Return<void, WikiCommitError> {
  const resolved = yield* Effect.forEach(writes, (w) => resolveWrite(repository, w))
  const active = yield* Effect.cached(repository.listResources())
  const snapshot = yield* Effect.cached(loadSnapshot(repository, "update"))
  const view: CommitView = {
    repository,
    origin,
    folders: yield* Effect.cached(currentRecordFolders(repository, active)),
    occupied: yield* Effect.cached(
      active.pipe(Effect.map((list) => occupiedAfter(list, resolved)))
    ),
    archivedIds: new Set(
      resolved.filter((w) => w.action === WIKI_PAGE_ACTION.archive).map((w) => w.resourceId)
    ),
    sameCommitDirs: new Set(
      resolved
        .filter((w) => w.path.after !== undefined && isReadme(w.path.after))
        .map((w) => {
          const dir = posix.dirname(w.path.after ?? "")
          return dir === "." ? "" : dir.toLowerCase()
        })
    ),
    guarded: yield* Effect.cached(openRetractions(repository).pipe(Effect.map(guardedLines))),
    spaceOwns: yield* spacePageCheck(spaces),
    snapshot,
    boundary: yield* Effect.cached(
      authority._tag === GLOBAL_WIKI_LOCATION_AUTHORITY._tag
        ? Effect.succeed(undefined)
        : snapshot.pipe(
            Effect.flatMap((pages) => resolveWikiWriteBoundary(spaces, authority, pages, "update"))
          )
    )
  }
  for (const rule of COMMIT_RULES) {
    if (rule.binds !== undefined && !rule.binds(origin)) continue
    for (const w of resolved) yield* rule.check(view, w)
  }
})

export const commitWiki = (
  point: WikiCommitPoint,
  options: WikiCommitIdentity & WikiWriter & { readonly expectedRevision: string | null },
  writes: ReadonlyArray<WikiWrite>
): Effect.Effect<CommitResult, WikiCommitError> =>
  requireCommitRules(point, options, writes).pipe(
    Effect.andThen(
      point.repository.commit({
        actor: options.actor,
        origin: encodeWikiOrigin(options.origin),
        reason: options.reason,
        operations: writes.map((w) => w.operation),
        ...(options.expectedRevision === null
          ? { expectedHead: null, enforceExpectedHead: true }
          : { expectedHead: options.expectedRevision }),
        ...(options.replayKey === undefined ? {} : { idempotencyKey: options.replayKey })
      })
    )
  )

export const commitOutsideChange = (
  point: WikiCommitPoint,
  options: WikiCommitIdentity & WikiWriter & { readonly expectedRevision: string | null },
  change: AdoptableWorkingChange
): Effect.Effect<CommitResult, WikiCommitError> =>
  requireCommitRules(point, options, [
    change.kind === WORKING_FILE_CHANGE_KIND.changed
      ? {
          action: "edit",
          operation: {
            _tag: "Update",
            resourceId: change.resource.resourceId,
            expectedVersion: change.resource.versionId,
            content: change.content
          }
        }
      : archivePage(change.resource)
  ]).pipe(
    Effect.andThen(
      point.repository.adoptWorkingChange(change, {
        actor: options.actor,
        origin: encodeWikiOrigin(options.origin),
        reason: options.reason,
        expectedHead: options.expectedRevision
      })
    )
  )
