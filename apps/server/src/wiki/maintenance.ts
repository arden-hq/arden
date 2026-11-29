import { WIKI_PAGE_LIFECYCLE } from "@arden-hq/protocol/wiki"
import { cutBytes } from "@arden-hq/std/text"
import {
  CHANGE_ACTION,
  type Commit,
  type ManagedFileRepositoryShape
} from "@arden-hq/revisions/effect"
import { Effect } from "effect"

import { shownToRuns } from "./change.js"
import {
  PAGE_KIND,
  RECORD_PRODUCER,
  pageKind,
  recordFolders,
  type RecordFolders
} from "./collections.js"
import { isContentStepOrigin } from "./content-steps.js"
import { mapRev, wikiError, type WikiError } from "./errors.js"
import {
  WIKI_COMMIT_SOURCE,
  WIKI_ORIGIN_KIND,
  decodeWikiOrigin,
  wikiOriginSource
} from "./origin.js"
import { pageWikiLinks } from "./page.js"
import {
  activeRunPages,
  loadSnapshot,
  pageNameIndex,
  resolveWikiLinkTarget,
  type Snapshot
} from "./snapshot.js"

const MAX_CACHED_HISTORY_IDS = 2_048
const MAX_RANGE_COMMITS = 12
const MAX_DIFF_BYTES = 16 * 1_024
const MAX_BRIEF_BYTES = 96 * 1_024
const MAX_RELATED_PAGES = 20
const MAX_CURRENT_PAGE_BYTES = 256 * 1_024
const MAX_CURRENT_WIKI_BYTES = 8 * 1_024 * 1_024
const STORAGE_METADATA =
  /^([+-]?\s*(?:-\s*)?["']?(?:page_id|generated_from_revision)["']?\s*:\s*).*$/gimu

export const WIKI_MAINTENANCE_PREPARATION = {
  idle: "idle",
  advance: "advance",
  review: "review"
} as const
export type WikiMaintenancePreparation =
  | { readonly kind: typeof WIKI_MAINTENANCE_PREPARATION.idle; readonly head: string | null }
  | {
      readonly kind: typeof WIKI_MAINTENANCE_PREPARATION.advance
      readonly head: string
      readonly sourceHead: string
    }
  | {
      readonly kind: typeof WIKI_MAINTENANCE_PREPARATION.review
      readonly sourceHead: string
      readonly markdown: string
    }
export interface WikiMaintenancePrepareInput {
  readonly processedHead: string | null
}
export interface WikiMaintenanceMethods {
  readonly prepare: (
    input: WikiMaintenancePrepareInput
  ) => Effect.Effect<WikiMaintenancePreparation, WikiError>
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
const isImportRecord = (folders: RecordFolders, path: string): boolean => {
  const k = pageKind(folders, path)
  return k.kind !== PAGE_KIND.knowledge && k.folder.producer.kind === RECORD_PRODUCER.import
}
const isReviewable = (folders: RecordFolders, c: PageChange) =>
  changesPage(c) && shownToRuns(c) && !changedPaths(c).some((p) => isImportRecord(folders, p))
const readOnlyMark = (folders: RecordFolders, path: string): string => {
  const { kind } = pageKind(folders, path)
  return kind === PAGE_KIND.knowledge
    ? ""
    : ` (${kind === PAGE_KIND.record ? "record" : "folder contract"}; read only)`
}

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

export const makeWikiMaintenanceMethods = (
  repository: ManagedFileRepositoryShape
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

  return {
    prepare: Effect.fn("WikiMaintenance.prepare")(function* (input: WikiMaintenancePrepareInput) {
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
      if (sourceHead === undefined) return { kind: "idle", head: baseHead } as const
      const sources = yield* Effect.forEach(
        sourceIds,
        (id) => mapRev(repository.inspectCommit(id), "list"),
        { concurrency: 8 }
      )
      const candidates = sources.filter(
        (s) =>
          decodeWikiOrigin(s.origin).kind !== WIKI_ORIGIN_KIND.upkeep &&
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
        return r === undefined || isImportRecord(folders, r.resource.path) ? [] : [r]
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
        const section = `### Revision ${source.commitId}: ${change.action} ${resource.path}${readOnlyMark(folders, resource.path)}\n\`\`\`diff\n${masked}\n\`\`\``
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
          ...pages
            .slice(0, MAX_RELATED_PAGES)
            .map(
              (r) =>
                `- ${r.resource.path} — ${r.page.title}${readOnlyMark(folders, r.resource.path)}`
            ),
          ...(pages.length > MAX_RELATED_PAGES
            ? [
                `(${pages.length - MAX_RELATED_PAGES} more related pages exist; find them with wiki_links)`
              ]
            : [])
        ].join("\n")
      )
      yield* assertHeadUnchanged(baseHead)
      return { kind: "review", sourceHead, markdown: sections.join("\n\n") } as const
    })
  }
}
