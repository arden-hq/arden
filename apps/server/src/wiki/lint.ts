import { APP_DESTINATION_REF_KIND, collectBareArdenRefs } from "@arden-hq/protocol/destinations"
import { PATH_SEGMENT } from "@arden-hq/revisions/effect"
import { WIKI_PAGE_LIFECYCLE } from "@arden-hq/protocol/wiki"
import { sha256Hex } from "@arden-hq/std/hash"
import { posix } from "node:path"

import { isStandingFactsPage, KNOWLEDGE_PAGE_SOFT_CHARS } from "../memory/core-memory.js"
import type { WikiPageReadStat } from "../persistence/wiki-reads/store.js"
import { currentMillis } from "../runtime/clock.js"
import { isCodeOwnedPage } from "./code-owned-pages.js"
import {
  markedProducer,
  PAGE_KIND,
  pageKind,
  RECORD_PRODUCER,
  recordFolders
} from "./collections.js"
import { extractCalendarDay, extractFilenameClockSeconds } from "./dated.js"
import { isReadme, normal, pageWikiLinks } from "./page.js"
import {
  activeRunPages,
  pageNameIndex,
  redirectTargetAt,
  resolveWikiLinkTarget,
  type PageRecord,
  type Snapshot
} from "./snapshot.js"

const SHINGLE_WORD = /[\p{L}\p{N}]+/gu
const MEMORY_HREF_LINK = /\]\(arden:memory\/([^)#?\s]+)(?:[?#][^)\s]*)?\)/giu
const SHINGLE_SIZE = 4
const MIN_DEDUP_SHINGLES = 12
const CHRONOLOGICAL_SHARE = 0.7
const MIN_STUB_BODY_CHARS = 80
const DORMANT_FOLDER_MIN_PAGES = 20
const DORMANT_FOLDER_DAYS = 30
const COLD_PAGE_MIN_TELEMETRY = 5
const COLD_UNREAD_DAYS = 30
const COLD_STALE_READ_DAYS = 60
const REDIRECT_RETENTION_DAYS = 14
const DAY_MS = 24 * 60 * 60 * 1_000
const MAX_REPORT_ITEMS = 12

interface FolderRetentionPolicy {
  readonly retentionDays?: number
  readonly maxPages?: number
  readonly dedupPerDay: boolean
}

interface IntradayDuplicate {
  readonly pageId: string
  readonly path: string
  readonly versionId: string
  readonly keptPath: string
  readonly day: string
  readonly similarity: number
}

interface RetentionExpiredPage {
  readonly pageId: string
  readonly path: string
  readonly versionId: string
  readonly directory: string
  readonly reason: string
}

interface StaleRedirectPage {
  readonly pageId: string
  readonly path: string
  readonly versionId: string
}

interface OversizedWikiPage {
  readonly pageId: string
  readonly path: string
  readonly chars: number
  readonly softLimit: number
}

interface StubWikiPage {
  readonly pageId: string
  readonly path: string
  readonly contentChars: number
}

interface BrokenWikiLink {
  readonly pageId: string
  readonly path: string
  readonly target: string
}

interface DormantRecordFolder {
  readonly directory: string
  readonly pages: number
  readonly latestDay: string
  readonly daysIdle: number
}

interface ColdWikiPage {
  readonly pageId: string
  readonly path: string
  readonly daysSinceActivity: number
  readonly readCount: number
}

export interface WikiHygieneReport {
  readonly activePages: number
  readonly redirectCount: number
  readonly oversized: ReadonlyArray<OversizedWikiPage>
  readonly stubs: ReadonlyArray<StubWikiPage>
  readonly brokenLinks: ReadonlyArray<BrokenWikiLink>
  readonly orphans: ReadonlyArray<string>
  readonly coldPages: ReadonlyArray<ColdWikiPage>
  readonly dormantRecordFolders: ReadonlyArray<DormantRecordFolder>
  readonly intradayDuplicates: ReadonlyArray<IntradayDuplicate>
  readonly retentionExpired: ReadonlyArray<RetentionExpiredPage>
  readonly staleRedirects: ReadonlyArray<StaleRedirectPage>
  readonly actionableFingerprint: string | null
  readonly isClean: boolean
}

const dayEpochMs = (day: string): number => Date.parse(`${day}T00:00:00.000Z`)

const readPositiveInt = (value: unknown): number | undefined => {
  if (typeof value === "number" && Number.isInteger(value) && value >= 1) return value
  if (typeof value === "string" && /^\d+$/u.test(value.trim())) {
    const parsed = Number.parseInt(value.trim(), 10)
    return parsed >= 1 ? parsed : undefined
  }
  return undefined
}

export const parseFolderRetention = (readme: PageRecord | undefined): FolderRetentionPolicy => {
  if (readme === undefined) return { dedupPerDay: false }
  const meta = readme.page.metadata
  const retentionDays = readPositiveInt(meta["retention_days"] ?? meta["retentionDays"])
  const maxPages = readPositiveInt(meta["max_pages"] ?? meta["maxPages"])
  const rawDedup = meta["dedup_per_day"] ?? meta["dedupPerDay"]
  const dedupPerDay = rawDedup === true || rawDedup === "true"
  return {
    ...(retentionDays === undefined ? {} : { retentionDays }),
    ...(maxPages === undefined ? {} : { maxPages }),
    dedupPerDay
  }
}

const stripTimestamps = (body: string): string =>
  body
    .replace(/\b\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:?\d{2})?)?\b/gu, " ")
    .toLowerCase()

const normalizedClauses = (body: string): ReadonlyArray<string> =>
  stripTimestamps(body)
    .split(/(?:\r?\n|[.!?]+(?:\s+|$))/u)
    .map((part) => part.replace(/\s+/gu, " ").trim())
    .filter((part) => part.length > 0)

const bodyShingleSet = (body: string): ReadonlySet<string> => {
  const words = [...stripTimestamps(body).matchAll(SHINGLE_WORD)].map(([w]) => w)
  const shingles = new Set<string>()
  for (let i = 0; i + SHINGLE_SIZE <= words.length; i += 1) {
    shingles.add(words.slice(i, i + SHINGLE_SIZE).join(" "))
  }
  return shingles
}

const isLosslessSuperset = (
  older: { readonly clauses: ReadonlyArray<string>; readonly shingles: ReadonlySet<string> },
  newer: { readonly normalizedText: string; readonly shingles: ReadonlySet<string> }
): number | undefined => {
  if (older.shingles.size < MIN_DEDUP_SHINGLES || newer.shingles.size < older.shingles.size)
    return undefined
  if (older.clauses.length === 0) return undefined
  for (const clause of older.clauses) {
    if (!newer.normalizedText.includes(clause)) return undefined
  }
  let shared = 0
  for (const shingle of older.shingles) {
    if (newer.shingles.has(shingle)) shared += 1
  }
  const containment = shared / older.shingles.size
  return containment >= 0.95 ? containment : undefined
}

const nonHeadingContentLength = (body: string): number =>
  body.replace(/^#{1,6}\s+.*$/gmu, "").replace(/\s+/gu, "").length

const compareSameDayNewestFirst = (
  left: PageRecord,
  right: PageRecord,
  lastChangedAt: ReadonlyMap<string, string> | undefined
): number => {
  const leftClock = extractFilenameClockSeconds(left.resource.path)
  const rightClock = extractFilenameClockSeconds(right.resource.path)
  if (leftClock !== undefined && rightClock !== undefined && leftClock !== rightClock)
    return rightClock - leftClock
  const leftTs = lastChangedAt?.get(left.page.pageId)
  const rightTs = lastChangedAt?.get(right.page.pageId)
  if (leftTs !== undefined && rightTs !== undefined && leftTs !== rightTs) {
    const diff = Date.parse(rightTs) - Date.parse(leftTs)
    if (Number.isFinite(diff) && diff !== 0) return diff
  }
  return posix
    .basename(right.resource.path)
    .localeCompare(posix.basename(left.resource.path), undefined, { numeric: true })
}

const isExemptKnowledgePage = (record: PageRecord): boolean =>
  isReadme(record.resource.path) ||
  isStandingFactsPage({ path: record.resource.path, pageId: record.page.pageId }) ||
  isCodeOwnedPage(record.resource.path)

const computeActionableFingerprint = (input: {
  readonly oversized: ReadonlyArray<OversizedWikiPage>
  readonly stubs: ReadonlyArray<StubWikiPage>
  readonly brokenLinks: ReadonlyArray<BrokenWikiLink>
  readonly coldPages: ReadonlyArray<ColdWikiPage>
}): string | null => {
  if (
    input.oversized.length === 0 &&
    input.stubs.length === 0 &&
    input.brokenLinks.length === 0 &&
    input.coldPages.length === 0
  )
    return null
  const payload = JSON.stringify({
    oversized: input.oversized
      .slice(0, MAX_REPORT_ITEMS)
      .map((o) => [o.path, Math.floor(o.chars / 2_000)]),
    stubs: input.stubs.slice(0, MAX_REPORT_ITEMS).map((s) => s.path),
    brokenLinks: input.brokenLinks.slice(0, MAX_REPORT_ITEMS).map((b) => [b.path, b.target]),
    coldPages: input.coldPages.slice(0, MAX_REPORT_ITEMS).map((c) => c.path)
  })
  return sha256Hex(payload)
}

export interface ScanWikiHygieneOptions {
  readonly now?: Date
  readonly readStats?: ReadonlyMap<string, WikiPageReadStat>
  readonly telemetrySince?: string | null
  readonly lastChangedAt?: ReadonlyMap<string, string>
  readonly spacePageIds?: ReadonlySet<string>
}

export const scanWikiHygiene = (
  snapshot: Snapshot,
  options: ScanWikiHygieneOptions = {}
): WikiHygieneReport => {
  const nowMs = options.now === undefined ? currentMillis() : options.now.getTime()
  const active = activeRunPages(snapshot.pages)
  const redirects = snapshot.pages.filter((r) => r.page.lifecycle === WIKI_PAGE_LIFECYCLE.redirect)
  const redirectCount = redirects.length
  const redirectById = new Map(redirects.map((r) => [r.page.pageId, r] as const))
  const redirectIdByNormalPath = new Map(
    redirects.map((r) => [normal(r.resource.path), r.page.pageId] as const)
  )
  const referencedRedirectIds = new Set<string>()
  for (const redirect of redirects) {
    if (redirect.page.redirectTo !== null) {
      referencedRedirectIds.add(redirect.page.redirectTo)
    }
  }
  const spacePageIds = options.spacePageIds ?? new Set<string>()
  const folders = recordFolders(active)
  const byId = new Map(snapshot.pages.map((r) => [r.page.pageId, r] as const))
  const names = pageNameIndex(snapshot.pages)

  const inboundCount = new Map<string, number>()
  const brokenLinks: Array<BrokenWikiLink> = []
  const pageIdByNormalPath = new Map(
    active.map((record) => [normal(record.resource.path), record.page.pageId] as const)
  )
  for (const record of active) {
    for (const target of pageWikiLinks(record)) {
      if (target.page === null) continue
      const directCandidates = names.get(normal(target.page))
      if (directCandidates !== undefined) {
        for (const candidateId of directCandidates) {
          if (redirectById.has(candidateId)) referencedRedirectIds.add(candidateId)
        }
      }
      const resolved = resolveWikiLinkTarget(byId, names, record.page.pageId, target)
      if (resolved === null) {
        brokenLinks.push({
          pageId: record.page.pageId,
          path: record.resource.path,
          target: target.page
        })
      } else if (resolved !== record.page.pageId) {
        inboundCount.set(resolved, (inboundCount.get(resolved) ?? 0) + 1)
      }
    }
    const countMemoryPath = (rawPath: string) => {
      const normalized = normal(rawPath)
      const directRedirectId = redirectIdByNormalPath.get(normalized)
      if (directRedirectId !== undefined) referencedRedirectIds.add(directRedirectId)
      const targetId =
        pageIdByNormalPath.get(normalized) ?? redirectTargetAt(snapshot, rawPath)?.page.pageId
      if (targetId !== undefined && targetId !== record.page.pageId) {
        inboundCount.set(targetId, (inboundCount.get(targetId) ?? 0) + 1)
      }
    }
    for (const match of record.page.body.matchAll(MEMORY_HREF_LINK)) {
      const rawTarget = match[1]
      if (rawTarget === undefined) continue
      let decoded = rawTarget
      try {
        decoded = decodeURIComponent(rawTarget)
      } catch {
        decoded = rawTarget
      }
      countMemoryPath(decoded)
    }
    for (const bare of collectBareArdenRefs(record.page.body)) {
      if (
        bare.destination.kind === APP_DESTINATION_REF_KIND.memory &&
        typeof bare.destination.path === "string"
      ) {
        countMemoryPath(bare.destination.path)
      }
    }
  }

  const isArchivableProducerRecord = (record: PageRecord): boolean => {
    if (spacePageIds.has(record.page.pageId)) return false
    if ((inboundCount.get(record.page.pageId) ?? 0) > 0) return false
    const kind = pageKind(folders, record.resource.path)
    if (kind.kind !== PAGE_KIND.record || kind.folder.producer.kind !== RECORD_PRODUCER.automation)
      return false
    return markedProducer(record.page) === kind.folder.producer.automationId
  }

  const readmesByDir = new Map<string, PageRecord>()
  const pagesByDir = new Map<string, Array<PageRecord>>()
  for (const record of active) {
    const dir = posix.dirname(record.resource.path)
    const key = dir === PATH_SEGMENT.current ? "" : dir
    if (isReadme(record.resource.path)) {
      readmesByDir.set(normal(key), record)
      continue
    }
    const list = pagesByDir.get(key)
    if (list === undefined) pagesByDir.set(key, [record])
    else list.push(record)
  }

  const intradayDuplicates: Array<IntradayDuplicate> = []
  const retentionExpired: Array<RetentionExpiredPage> = []
  const dormantRecordFolders: Array<DormantRecordFolder> = []
  const retiredIds = new Set<string>()

  for (const [dir, entries] of pagesByDir) {
    if (dir === "") continue
    const dated = entries.flatMap((record) => {
      const day = extractCalendarDay(record.resource.path, "any")
      return day === undefined ? [] : [{ record, day }]
    })
    const isChronological =
      dated.length >= 2 && dated.length / entries.length >= CHRONOLOGICAL_SHARE
    const policy = parseFolderRetention(readmesByDir.get(normal(dir)))

    if (isChronological && policy.dedupPerDay) {
      const byDay = new Map<string, Array<PageRecord>>()
      for (const item of dated) {
        const list = byDay.get(item.day)
        if (list === undefined) byDay.set(item.day, [item.record])
        else list.push(item.record)
      }
      for (const [day, sameDay] of byDay) {
        if (sameDay.length < 2) continue
        const ordered = [...sameDay].sort((a, b) =>
          compareSameDayNewestFirst(a, b, options.lastChangedAt)
        )
        const kept: Array<{
          readonly record: PageRecord
          readonly normalizedText: string
          readonly shingles: ReadonlySet<string>
        }> = []
        for (const candidate of ordered) {
          const shingles = bodyShingleSet(candidate.page.body)
          const clauses = normalizedClauses(candidate.page.body)
          const normalizedText = stripTimestamps(candidate.page.body).replace(/\s+/gu, " ").trim()
          let duplicateOf: { readonly path: string; readonly similarity: number } | undefined
          if (shingles.size >= MIN_DEDUP_SHINGLES && isArchivableProducerRecord(candidate)) {
            for (const keeper of kept) {
              const similarity = isLosslessSuperset({ clauses, shingles }, keeper)
              if (similarity !== undefined) {
                duplicateOf = {
                  path: keeper.record.resource.path,
                  similarity
                }
                break
              }
            }
          }
          if (duplicateOf !== undefined) {
            retiredIds.add(candidate.page.pageId)
            intradayDuplicates.push({
              pageId: candidate.page.pageId,
              path: candidate.resource.path,
              versionId: candidate.resource.versionId,
              keptPath: duplicateOf.path,
              day,
              similarity: Number(duplicateOf.similarity.toFixed(2))
            })
          } else {
            kept.push({ record: candidate, normalizedText, shingles })
          }
        }
      }
    }

    const survivingDated = dated
      .filter((item) => !retiredIds.has(item.record.page.pageId))
      .sort(
        (a, b) =>
          b.day.localeCompare(a.day) ||
          compareSameDayNewestFirst(a.record, b.record, options.lastChangedAt)
      )

    if (policy.retentionDays !== undefined) {
      const cutoffMs = nowMs - policy.retentionDays * DAY_MS
      for (const item of survivingDated) {
        if (!isArchivableProducerRecord(item.record)) continue
        if (dayEpochMs(item.day) < cutoffMs) {
          retiredIds.add(item.record.page.pageId)
          retentionExpired.push({
            pageId: item.record.page.pageId,
            path: item.record.resource.path,
            versionId: item.record.resource.versionId,
            directory: dir,
            reason: `older than ${policy.retentionDays}d retention`
          })
        }
      }
    }

    if (policy.maxPages !== undefined) {
      const eligible = survivingDated.filter(
        (item) =>
          !retiredIds.has(item.record.page.pageId) && isArchivableProducerRecord(item.record)
      )
      for (const item of eligible.slice(policy.maxPages)) {
        retiredIds.add(item.record.page.pageId)
        retentionExpired.push({
          pageId: item.record.page.pageId,
          path: item.record.resource.path,
          versionId: item.record.resource.versionId,
          directory: dir,
          reason: `beyond max_pages=${policy.maxPages}`
        })
      }
    }

    if (isChronological && survivingDated.length >= DORMANT_FOLDER_MIN_PAGES) {
      const newest = survivingDated[0]
      if (newest !== undefined) {
        const daysIdle = Math.floor((nowMs - dayEpochMs(newest.day)) / DAY_MS)
        if (daysIdle >= DORMANT_FOLDER_DAYS) {
          dormantRecordFolders.push({
            directory: dir,
            pages: survivingDated.length,
            latestDay: newest.day,
            daysIdle
          })
        }
      }
    }
  }

  const oversized: Array<OversizedWikiPage> = []
  const stubs: Array<StubWikiPage> = []
  const orphans: Array<string> = []
  const coldPages: Array<ColdWikiPage> = []
  const telemetrySinceMs =
    options.telemetrySince !== undefined && options.telemetrySince !== null
      ? Date.parse(options.telemetrySince)
      : Number.NaN
  const telemetryReady =
    options.readStats !== undefined &&
    options.readStats.size >= COLD_PAGE_MIN_TELEMETRY &&
    Number.isFinite(telemetrySinceMs) &&
    nowMs - telemetrySinceMs >= COLD_UNREAD_DAYS * DAY_MS

  for (const record of active) {
    if (
      !isStandingFactsPage({ path: record.resource.path, pageId: record.page.pageId }) &&
      !isCodeOwnedPage(record.resource.path) &&
      pageKind(folders, record.resource.path).kind === PAGE_KIND.knowledge &&
      record.page.body.length > KNOWLEDGE_PAGE_SOFT_CHARS
    ) {
      oversized.push({
        pageId: record.page.pageId,
        path: record.resource.path,
        chars: record.page.body.length,
        softLimit: KNOWLEDGE_PAGE_SOFT_CHARS
      })
    }

    if (isExemptKnowledgePage(record)) continue
    if (pageKind(folders, record.resource.path).kind !== PAGE_KIND.knowledge) continue
    if (extractCalendarDay(record.resource.path, "any") !== undefined) continue

    if (!spacePageIds.has(record.page.pageId)) {
      const contentChars = nonHeadingContentLength(record.page.body)
      if (contentChars < MIN_STUB_BODY_CHARS) {
        stubs.push({
          pageId: record.page.pageId,
          path: record.resource.path,
          contentChars
        })
      }
    }

    if (posix.dirname(record.resource.path) === PATH_SEGMENT.current) continue
    if ((inboundCount.get(record.page.pageId) ?? 0) === 0) orphans.push(record.resource.path)

    if (telemetryReady && options.lastChangedAt !== undefined) {
      const stat = options.readStats.get(record.page.pageId)
      const updatedAt = options.lastChangedAt.get(record.page.pageId)
      if (updatedAt !== undefined) {
        const daysSinceUpdate = Math.floor((nowMs - Date.parse(updatedAt)) / DAY_MS)
        if (stat === undefined || stat.readCount === 0) {
          if (Number.isFinite(daysSinceUpdate) && daysSinceUpdate >= COLD_UNREAD_DAYS) {
            coldPages.push({
              pageId: record.page.pageId,
              path: record.resource.path,
              daysSinceActivity: daysSinceUpdate,
              readCount: 0
            })
          }
        } else {
          const daysSinceRead = Math.floor((nowMs - Date.parse(stat.lastReadAt)) / DAY_MS)
          if (
            Number.isFinite(daysSinceRead) &&
            Number.isFinite(daysSinceUpdate) &&
            daysSinceRead >= COLD_STALE_READ_DAYS &&
            daysSinceUpdate >= COLD_STALE_READ_DAYS
          ) {
            coldPages.push({
              pageId: record.page.pageId,
              path: record.resource.path,
              daysSinceActivity: Math.min(daysSinceRead, daysSinceUpdate),
              readCount: stat.readCount
            })
          }
        }
      }
    }
  }

  const staleRedirects: Array<StaleRedirectPage> = []
  const redirectCutoffMs = nowMs - REDIRECT_RETENTION_DAYS * DAY_MS
  for (const redirect of redirects) {
    if (spacePageIds.has(redirect.page.pageId)) continue
    if (referencedRedirectIds.has(redirect.page.pageId)) continue
    const updatedAt = options.lastChangedAt?.get(redirect.page.pageId)
    if (updatedAt === undefined) continue
    const updatedMs = Date.parse(updatedAt)
    if (!Number.isFinite(updatedMs) || updatedMs > redirectCutoffMs) continue
    staleRedirects.push({
      pageId: redirect.page.pageId,
      path: redirect.resource.path,
      versionId: redirect.resource.versionId
    })
  }

  oversized.sort((a, b) => b.chars - a.chars || a.path.localeCompare(b.path))
  stubs.sort((a, b) => a.contentChars - b.contentChars || a.path.localeCompare(b.path))
  brokenLinks.sort((a, b) => a.path.localeCompare(b.path) || a.target.localeCompare(b.target))
  orphans.sort()
  coldPages.sort(
    (a, b) => b.daysSinceActivity - a.daysSinceActivity || a.path.localeCompare(b.path)
  )
  dormantRecordFolders.sort((a, b) => b.pages - a.pages)
  intradayDuplicates.sort((a, b) => a.path.localeCompare(b.path))
  retentionExpired.sort((a, b) => a.path.localeCompare(b.path))
  staleRedirects.sort((a, b) => a.path.localeCompare(b.path))

  const actionableFingerprint = computeActionableFingerprint({
    oversized,
    stubs,
    brokenLinks,
    coldPages
  })
  const isClean = actionableFingerprint === null

  return {
    activePages: active.length,
    redirectCount,
    oversized,
    stubs,
    brokenLinks,
    orphans,
    coldPages,
    dormantRecordFolders,
    intradayDuplicates,
    retentionExpired,
    staleRedirects,
    actionableFingerprint,
    isClean
  }
}

export const renderWikiHygieneBrief = (report: WikiHygieneReport): string | undefined => {
  if (report.actionableFingerprint === null) return undefined
  const lines: Array<string> = [
    "## Whole-wiki hygiene scan",
    `Active pages: ${report.activePages} (${report.redirectCount} redirect stubs on disk).`
  ]
  if (report.oversized.length > 0) {
    lines.push(
      `### Oversized pages (${report.oversized.length} over ${KNOWLEDGE_PAGE_SOFT_CHARS} chars — condense repetition or split distinct subjects):`,
      ...report.oversized
        .slice(0, MAX_REPORT_ITEMS)
        .map((item) => `- ${item.path} (${item.chars} chars)`)
    )
  }
  if (report.stubs.length > 0) {
    lines.push(
      `### Empty or stub pages (${report.stubs.length} under ${MIN_STUB_BODY_CHARS} chars — fill, merge, or archive):`,
      ...report.stubs
        .slice(0, MAX_REPORT_ITEMS)
        .map((item) => `- ${item.path} (${item.contentChars} chars)`)
    )
  }
  if (report.brokenLinks.length > 0) {
    lines.push(
      `### Broken wikilinks (${report.brokenLinks.length} — fix target path or remove dead link):`,
      ...report.brokenLinks
        .slice(0, MAX_REPORT_ITEMS)
        .map((item) => `- ${item.path} -> [[${item.target}]]`)
    )
  }
  if (report.coldPages.length > 0) {
    lines.push(
      `### Cold pages (${report.coldPages.length} unread or untouched for >= ${COLD_UNREAD_DAYS}d — mark completed/superseded or archive if obsolete):`,
      ...report.coldPages
        .slice(0, MAX_REPORT_ITEMS)
        .map((item) => `- ${item.path} (${item.daysSinceActivity}d idle, ${item.readCount} reads)`)
    )
  }
  if (report.dormantRecordFolders.length > 0) {
    lines.push(
      `### Dormant dated folders (informational for the user — do not edit record-folder contracts):`,
      ...report.dormantRecordFolders
        .slice(0, MAX_REPORT_ITEMS)
        .map(
          (item) =>
            `- ${item.directory}/ (${item.pages} pages, latest ${item.latestDay}, idle ${item.daysIdle}d)`
        )
    )
  }
  if (report.orphans.length > 0) {
    lines.push(
      `### Unlinked pages (${report.orphans.length} with 0 inbound links; top ${Math.min(report.orphans.length, 8)}):`,
      ...report.orphans.slice(0, 8).map((path) => `- ${path}`)
    )
  }
  return lines.join("\n")
}
