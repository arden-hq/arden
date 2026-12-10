import { WIKI_PAGE_LIFECYCLE } from "@arden-hq/protocol/wiki"
import { cutBytes } from "@arden-hq/std/text"
import {
  CHANGE_ACTION,
  type Commit,
  type ManagedFileRepositoryShape
} from "@arden-hq/revisions/effect"
import { Effect } from "effect"

import type { SpaceStore } from "../persistence/spaces/store.js"
import type { WikiPageReadStat, WikiReadStore } from "../persistence/wiki-reads/store.js"
import { GLOBAL_WIKI_LOCATION_AUTHORITY } from "./authority.js"
import { shownToRuns } from "./change.js"
import {
  PAGE_KIND,
  RECORD_PRODUCER,
  pageKind,
  recordFolders,
  type RecordFolders
} from "./collections.js"
import { archiveWithRedirects, commitWiki } from "./commit.js"
import { cascadeArchivePage, type WikiCommitPoint } from "./commit-write-types.js"
import { isContentStepOrigin } from "./content-steps.js"
import { mapRev, wikiError, type WikiError } from "./errors.js"
import { renderWikiHygieneBrief, scanWikiHygiene } from "./lint.js"
import {
  WIKI_COMMIT_SOURCE,
  WIKI_ORIGIN_KIND,
  decodeWikiOrigin,
  isOwnerOrigin,
  wikiOriginSource
} from "./origin.js"
import { pageWikiLinks } from "./page.js"
import {
  activeRunPages,
  loadSnapshot,
  pageNameIndex,
  resolveWikiLinkTarget,
  type PageTimes,
  type Snapshot
} from "./snapshot.js"

const MAX_CACHED_HISTORY_IDS = 2_048
const MAX_RANGE_COMMITS = 12
const MAX_DIFF_BYTES = 16 * 1_024
const MAX_BRIEF_BYTES = 96 * 1_024
const MAX_RELATED_PAGES = 20
const MAX_SWEEP_BATCH = 50
const MAX_REDIRECT_SWEEP_BATCH = 200
const MAX_CURRENT_PAGE_BYTES = 2 * 1_024 * 1_024
const MAX_CURRENT_WIKI_BYTES = 32 * 1_024 * 1_024
const STORAGE_METADATA =
  /^([+-]?\s*(?:-\s*)?["']?(?:page_id|generated_from_revision)["']?\s*:\s*).*$/gimu

export const WIKI_MAINTENANCE_PREPARATION = {
  idle: "idle",
  advance: "advance",
  review: "review"
} as const
export type WikiMaintenancePreparation =
  | {
      readonly kind: typeof WIKI_MAINTENANCE_PREPARATION.idle
      readonly head: string | null
      readonly hygieneFingerprint?: string | null
    }
  | {
      readonly kind: typeof WIKI_MAINTENANCE_PREPARATION.advance
      readonly head: string
      readonly sourceHead: string
    }
  | {
      readonly kind: typeof WIKI_MAINTENANCE_PREPARATION.review
      readonly sourceHead: string
      readonly markdown: string
      readonly hygieneFingerprint?: string | null
    }
export interface WikiMaintenancePrepareInput {
  readonly processedHead: string | null
  readonly sweepRetention?: boolean
  readonly includeHygiene?: boolean
  readonly lastHygieneFingerprint?: string | null
  readonly now?: Date
}
interface WikiRetentionSweepResult {
  readonly archived: number
  readonly head: string | null
}
export interface WikiMaintenanceMethods {
  readonly prepare: (
    input: WikiMaintenancePrepareInput
  ) => Effect.Effect<WikiMaintenancePreparation, WikiError>
  readonly sweepRetention: (now?: Date) => Effect.Effect<WikiRetentionSweepResult, WikiError>
}

interface PageChange {
  readonly before: { readonly path: string } | null
  readonly after: { readonly path: string } | null
}

const sourceCategory = (commit: Commit): string => {
  const source = wikiOriginSource(decodeWikiOrigin(commit.origin))
  return source === WIKI_COMMIT_SOURCE.automation ? "scheduled automation" : source
}
const changedPaths = (c: PageChange) =>
  [c.before?.path, c.after?.path].filter((p) => p !== undefined)
const changesPage = (c: PageChange) => changedPaths(c).some((p) => p.endsWith(".md"))
const isExcludedCollection = (folders: RecordFolders, path: string): boolean => {
  const kind = pageKind(folders, path)
  if (kind.kind === PAGE_KIND.knowledge) return false
  switch (kind.folder.producer.kind) {
    case RECORD_PRODUCER.import:
    case RECORD_PRODUCER.automation:
      return true
  }
}
const isReviewable = (folders: RecordFolders, c: PageChange) =>
  changesPage(c) && shownToRuns(c) && !changedPaths(c).some((p) => isExcludedCollection(folders, p))

const directReferences = (
  snapshot: Snapshot
): ReadonlyMap<string, ReadonlyArray<string | null>> => {
  const byId = new Map(snapshot.pages.map((r) => [r.page.pageId, r] as const))
  const names = pageNameIndex(snapshot.pages)
  return new Map(
    snapshot.pages
      .filter((r) => r.page.lifecycle === WIKI_PAGE_LIFECYCLE.active)
      .map(
        (r) =>
          [
            r.page.pageId,
            pageWikiLinks(r).map((t) => resolveWikiLinkTarget(byId, names, r.page.pageId, t))
          ] as const
      )
  )
}

const candidatePageIds = (
  changedIds: ReadonlySet<string>,
  refs: ReadonlyMap<string, ReadonlyArray<string | null>>
): ReadonlyArray<string> => {
  const related = new Set(changedIds)
  for (const id of changedIds)
    for (const target of refs.get(id) ?? []) if (target !== null) related.add(target)
  for (const [sourceId, out] of refs)
    if (out.some((t) => t !== null && changedIds.has(t))) related.add(sourceId)
  return [...[...changedIds].sort(), ...[...related].filter((id) => !changedIds.has(id)).sort()]
}

const isMaintenanceSystemCommit = (origin: string): boolean => {
  const decoded = decodeWikiOrigin(origin)
  return (
    decoded.kind === WIKI_ORIGIN_KIND.system &&
    (decoded.name === "wiki.retention" || decoded.name === "wiki.daily_retention_upgrade")
  )
}

export const makeWikiMaintenanceMethods = (
  repository: ManagedFileRepositoryShape,
  options: {
    readonly commitPoint?: WikiCommitPoint | undefined
    readonly wikiReads?: WikiReadStore["Service"] | undefined
    readonly pageTimes?:
      | ((head: string | null) => Effect.Effect<ReadonlyMap<string, PageTimes>, WikiError>)
      | undefined
    readonly spaces?: Pick<SpaceStore["Service"], "activeBindings"> | undefined
  } = {}
): WikiMaintenanceMethods => {
  let historyCache:
    | {
        readonly head: string
        readonly stopBefore: string | null
        readonly ids: ReadonlyArray<string>
      }
    | undefined
  let snapshotCache:
    | {
        readonly snapshot: Snapshot
        readonly folders: RecordFolders
        readonly references: ReadonlyMap<string, ReadonlyArray<string | null>>
      }
    | undefined

  const assertHeadUnchanged = Effect.fn("WikiMaintenance.assertHeadUnchanged")(function* (
    baseHead: string
  ) {
    if ((yield* mapRev(repository.currentRevision, "list")) !== baseHead)
      return yield* wikiError(
        "list",
        "conflict",
        "Memory changed while preparing Maintenance evidence"
      )
  })

  const loadReadTelemetry = (): Effect.Effect<{
    readonly readStats: ReadonlyMap<string, WikiPageReadStat>
    readonly telemetrySince: string | null
  }> =>
    options.wikiReads === undefined
      ? Effect.succeed({ readStats: new Map(), telemetrySince: null })
      : Effect.all({
          readStats: options.wikiReads
            .listAll()
            .pipe(Effect.catchCause(() => Effect.succeed(new Map<string, WikiPageReadStat>()))),
          telemetrySince: options.wikiReads
            .recordingSince()
            .pipe(Effect.catchCause(() => Effect.succeed(null)))
        })

  const touchedByOwner = (pageId: string): Effect.Effect<boolean> =>
    repository.history({ resourceId: pageId, limit: 10 }).pipe(
      Effect.map((commits) =>
        commits.some((commit) => isOwnerOrigin(decodeWikiOrigin(commit.origin)))
      ),
      Effect.catchCause(() => Effect.succeed(true))
    )

  const loadLastChangedAt = (
    head: string
  ): Effect.Effect<ReadonlyMap<string, string> | undefined> =>
    options.pageTimes === undefined
      ? Effect.succeed(undefined)
      : options.pageTimes(head).pipe(
          Effect.map((times) => {
            const changed = new Map<string, string>()
            for (const [pageId, entry] of times) {
              if (entry.updatedAt !== null) changed.set(pageId, entry.updatedAt)
            }
            return changed
          }),
          Effect.catchCause((cause) =>
            Effect.logWarning("Could not load Wiki page timestamps for hygiene scan", cause).pipe(
              Effect.as(undefined)
            )
          )
        )

  const loadSpacePageIds = (): Effect.Effect<ReadonlySet<string>, WikiError> =>
    options.spaces === undefined
      ? Effect.succeed(new Set<string>())
      : options.spaces.activeBindings().pipe(
          Effect.map(
            (rows): ReadonlySet<string> =>
              new Set(rows.map((row) => row.page_id).filter((id): id is string => id !== null))
          ),
          Effect.mapError((cause) =>
            wikiError("list", "storage", "Could not load Space page bindings", { cause })
          )
        )

  const sweepRetention = Effect.fn("WikiMaintenance.sweepRetention")(function* (now?: Date) {
    const baseHead = yield* mapRev(repository.currentRevision, "list")
    if (baseHead === null || options.commitPoint === undefined)
      return { archived: 0, head: baseHead }
    const snapshot = yield* loadSnapshot(repository, "list", undefined, {
      at: baseHead,
      maxPageBytes: MAX_CURRENT_PAGE_BYTES,
      maxTotalBytes: MAX_CURRENT_WIKI_BYTES,
      pageLimitMessage: "Wiki Maintenance current page exceeds the scan limit",
      totalLimitMessage: "Wiki Maintenance current Memory exceeds the scan limit"
    })
    const spacePageIds = yield* loadSpacePageIds()
    const lastChangedAt = yield* loadLastChangedAt(baseHead)
    const report = scanWikiHygiene(snapshot, {
      ...(now === undefined ? {} : { now }),
      ...(lastChangedAt === undefined ? {} : { lastChangedAt }),
      spacePageIds
    })
    const activeById = new Map(
      activeRunPages(snapshot.pages).map((r) => [r.page.pageId, r] as const)
    )
    const candidateTargets = [
      ...report.intradayDuplicates.map((d) => d.pageId),
      ...report.retentionExpired.map((e) => e.pageId)
    ]
      .filter((id, index, all) => all.indexOf(id) === index && !spacePageIds.has(id))
      .flatMap((id) => {
        const rec = activeById.get(id)
        return rec === undefined ? [] : [rec.resource]
      })
    const targets: Array<(typeof candidateTargets)[number]> = []
    for (const resource of candidateTargets) {
      if (targets.length >= MAX_SWEEP_BATCH) break
      if (yield* touchedByOwner(resource.resourceId)) continue
      targets.push(resource)
    }
    const baseWrites = archiveWithRedirects(snapshot.wholeSet, targets)
    const alreadyArchived = new Set(baseWrites.map((write) => write.operation.resourceId))
    const redirectById = new Map(
      snapshot.pages
        .filter((r) => r.page.lifecycle === WIKI_PAGE_LIFECYCLE.redirect)
        .map((r) => [r.page.pageId, r.resource] as const)
    )
    const staleRedirectWrites = report.staleRedirects
      .filter((r) => !alreadyArchived.has(r.pageId) && !spacePageIds.has(r.pageId))
      .slice(0, MAX_REDIRECT_SWEEP_BATCH)
      .flatMap((r) => {
        const resource = redirectById.get(r.pageId)
        return resource === undefined ? [] : [cascadeArchivePage(resource)]
      })
    const writes = [...baseWrites, ...staleRedirectWrites]
    if (writes.length === 0) return { archived: 0, head: baseHead }
    const archivedCount = targets.length + staleRedirectWrites.length
    const committed = yield* commitWiki(
      options.commitPoint,
      {
        actor: "system:wiki_retention",
        origin: { kind: "system", name: "wiki.retention" },
        authority: GLOBAL_WIKI_LOCATION_AUTHORITY,
        reason: `Archive ${archivedCount} retention-expired record or stale redirect page(s)`,
        expectedRevision: baseHead
      },
      writes
    ).pipe(
      Effect.mapError((cause) =>
        wikiError("archive", "conflict", "Could not archive retention-expired pages", { cause })
      )
    )
    historyCache = undefined
    snapshotCache = undefined
    return { archived: archivedCount, head: committed.commit.commitId }
  })

  return {
    sweepRetention,
    prepare: Effect.fn("WikiMaintenance.prepare")(function* (input: WikiMaintenancePrepareInput) {
      if (input.sweepRetention === true) {
        yield* sweepRetention(input.now).pipe(
          Effect.catchCause((cause) => Effect.logWarning("Wiki retention sweep skipped", cause))
        )
      }
      const baseHead = yield* mapRev(repository.currentRevision, "list")
      if (baseHead === null) return { kind: "idle", head: null } as const
      if (historyCache?.head !== baseHead) historyCache = undefined
      let cachedEnd = -1
      if (historyCache !== undefined) {
        if (input.processedHead === historyCache.stopBefore) cachedEnd = historyCache.ids.length
        else if (input.processedHead !== null)
          cachedEnd = historyCache.ids.indexOf(input.processedHead)
      }
      let ids: ReadonlyArray<string>
      if (historyCache !== undefined && cachedEnd >= 0) {
        ids = historyCache.ids.slice(0, cachedEnd)
      } else {
        const commits = yield* mapRev(
          repository.history({ start: baseHead, stopBefore: input.processedHead, limit: null }),
          "list"
        )
        ids = commits.map((c) => c.commitId)
        historyCache =
          ids.length <= MAX_CACHED_HISTORY_IDS
            ? { head: baseHead, stopBefore: input.processedHead, ids }
            : undefined
      }
      const sourceIds = ids.slice(-MAX_RANGE_COMMITS)
      const sourceHead = sourceIds[0]
      if (sourceHead === undefined) {
        if (input.includeHygiene !== true) return { kind: "idle", head: baseHead } as const
        const snapshot = yield* loadSnapshot(repository, "list", undefined, {
          at: baseHead,
          maxPageBytes: MAX_CURRENT_PAGE_BYTES,
          maxTotalBytes: MAX_CURRENT_WIKI_BYTES,
          pageLimitMessage: "Wiki Maintenance current page exceeds the scan limit",
          totalLimitMessage: "Wiki Maintenance current Memory exceeds the scan limit"
        })
        const { readStats, telemetrySince } = yield* loadReadTelemetry()
        const lastChangedAt = yield* loadLastChangedAt(baseHead)
        const spacePageIds = yield* loadSpacePageIds().pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Could not load Space page bindings for hygiene scan", cause).pipe(
              Effect.as(new Set<string>())
            )
          )
        )
        const hygiene = scanWikiHygiene(snapshot, {
          readStats,
          telemetrySince,
          ...(input.now === undefined ? {} : { now: input.now }),
          ...(lastChangedAt === undefined ? {} : { lastChangedAt }),
          spacePageIds
        })
        if (hygiene.actionableFingerprint === null)
          return { kind: "idle", head: baseHead, hygieneFingerprint: null } as const
        if (hygiene.actionableFingerprint === input.lastHygieneFingerprint)
          return { kind: "idle", head: baseHead } as const
        const brief = renderWikiHygieneBrief(hygiene)
        if (brief === undefined)
          return { kind: "idle", head: baseHead, hygieneFingerprint: null } as const
        return {
          kind: "review",
          sourceHead: baseHead,
          hygieneFingerprint: hygiene.actionableFingerprint,
          markdown: [
            "## Scheduled whole-wiki hygiene pass",
            `Pinned Wiki state for this pass: ${baseHead}`,
            brief
          ].join("\n\n")
        } as const
      }
      const sources = yield* Effect.forEach(
        sourceIds,
        (id) => mapRev(repository.inspectCommit(id), "list"),
        { concurrency: 8 }
      )
      const candidates = sources.filter(
        (s) =>
          decodeWikiOrigin(s.origin).kind !== WIKI_ORIGIN_KIND.upkeep &&
          !isMaintenanceSystemCommit(s.origin) &&
          !isContentStepOrigin(s.origin) &&
          s.changes.some(changesPage)
      )
      if (candidates.length === 0) return { kind: "advance", head: baseHead, sourceHead } as const
      if (snapshotCache?.snapshot.head !== sourceHead) {
        const snapshot = yield* loadSnapshot(repository, "list", undefined, {
          at: sourceHead,
          maxPageBytes: MAX_CURRENT_PAGE_BYTES,
          maxTotalBytes: MAX_CURRENT_WIKI_BYTES,
          pageLimitMessage: "Wiki Maintenance current page exceeds the scan limit",
          totalLimitMessage: "Wiki Maintenance current Memory exceeds the scan limit"
        })
        yield* assertHeadUnchanged(baseHead)
        snapshotCache = {
          snapshot,
          folders: recordFolders(snapshot.pages),
          references: directReferences(snapshot)
        }
      }
      const { snapshot, folders, references } = snapshotCache
      const reviewable = (c: PageChange) => isReviewable(folders, c)
      const reviewSources = candidates.filter((s) => s.changes.some(reviewable))
      if (reviewSources.length === 0)
        return { kind: "advance", head: baseHead, sourceHead } as const
      const changes = reviewSources.flatMap((source) =>
        source.changes.filter(reviewable).map((change) => ({ source, change }))
      )
      const changedPageIds = new Set(
        changes.flatMap(({ change }) => {
          const id = (change.after ?? change.before)?.resourceId
          return id === undefined ? [] : [id]
        })
      )
      const activeById = new Map(
        activeRunPages(snapshot.pages).map((r) => [r.page.pageId, r] as const)
      )
      const pages = candidatePageIds(changedPageIds, references).flatMap((id) => {
        const r = activeById.get(id)
        return r === undefined || isExcludedCollection(folders, r.resource.path) ? [] : [r]
      })
      const rangeSection = [
        "## Contiguous revision range under review",
        `After processed revision: ${input.processedHead ?? "start of retained history"}`,
        `Advance through revision after success: ${sourceHead}`,
        `Pinned Wiki state for this range: ${sourceHead}`,
        "Source revisions (oldest to newest; source claims may have different evidence dates):",
        ...[...sources]
          .reverse()
          .map(
            (s) =>
              `- ${s.commitId} — ${s.timestamp} — ${sourceCategory(s)} — ${reviewSources.includes(s) ? "review" : "structural skip"} — ${s.reason}`
          )
      ].join("\n")
      const sections = [rangeSection]
      let briefBytes = Buffer.byteLength(rangeSection, "utf8")
      let omitted = 0
      for (const { source, change } of changes) {
        const resource = change.after ?? change.before
        if (resource === null) continue
        const diff = yield* mapRev(
          repository.diffVersionsPage(
            change.before,
            change.action === CHANGE_ACTION.archive ? null : change.after,
            {
              offset: 0,
              limit: MAX_DIFF_BYTES + 1,
              sourceByteLimit: MAX_CURRENT_PAGE_BYTES
            }
          ),
          "list",
          resource.resourceId
        )
        const masked = cutBytes(
          diff.unifiedDiff.replace(STORAGE_METADATA, "$1[opaque]"),
          MAX_DIFF_BYTES,
          {
            suffix: "\n[diff truncated; read the page for its current state]"
          }
        )
        const section = `### Revision ${source.commitId}: ${change.action} ${resource.path}\n\`\`\`diff\n${masked}\n\`\`\``
        const bytes = Buffer.byteLength(section, "utf8")
        if (briefBytes + bytes > MAX_BRIEF_BYTES) {
          omitted += 1
          continue
        }
        briefBytes += bytes
        sections.push(section)
      }
      if (omitted > 0)
        sections.push(
          `(${omitted} further changes omitted; read the changed pages for their current state)`
        )
      sections.push(
        [
          "## Discovery starting points (not a complete review scope)",
          "These paths and links are pinned to the range end above. Live reads can be newer; never overwrite newer evidence. Unlinked summaries can also contradict the changed facts.",
          ...pages.slice(0, MAX_RELATED_PAGES).map((r) => `- ${r.resource.path} — ${r.page.title}`),
          ...(pages.length > MAX_RELATED_PAGES
            ? [
                `(${pages.length - MAX_RELATED_PAGES} more related pages exist; find them with wiki_links)`
              ]
            : [])
        ].join("\n")
      )
      let hygieneFingerprint: string | null | undefined
      if (input.includeHygiene === true && sourceHead === baseHead) {
        const { readStats, telemetrySince } = yield* loadReadTelemetry()
        const lastChangedAt = yield* loadLastChangedAt(baseHead)
        const spacePageIds = yield* loadSpacePageIds().pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Could not load Space page bindings for hygiene scan", cause).pipe(
              Effect.as(new Set<string>())
            )
          )
        )
        const hygiene = scanWikiHygiene(snapshot, {
          readStats,
          telemetrySince,
          ...(input.now === undefined ? {} : { now: input.now }),
          ...(lastChangedAt === undefined ? {} : { lastChangedAt }),
          spacePageIds
        })
        if (hygiene.actionableFingerprint === null) {
          hygieneFingerprint = null
        } else if (hygiene.actionableFingerprint !== input.lastHygieneFingerprint) {
          const hygieneBrief = renderWikiHygieneBrief(hygiene)
          if (hygieneBrief !== undefined) {
            sections.push(hygieneBrief)
            hygieneFingerprint = hygiene.actionableFingerprint
          }
        }
      }
      yield* assertHeadUnchanged(baseHead)
      return {
        kind: "review",
        sourceHead,
        markdown: sections.join("\n\n"),
        ...(hygieneFingerprint === undefined ? {} : { hygieneFingerprint })
      } as const
    })
  }
}
