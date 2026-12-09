import { PATH_SEGMENT } from "@arden-hq/revisions/effect"
import { byteLength } from "@arden-hq/std/text"
import { posix } from "node:path"
import { currentMillis } from "../runtime/clock.js"
import { extractCalendarDay } from "./dated.js"
import { activeRunPages, type PageRecord, type RunPage } from "./snapshot.js"

const MAX_TITLE_CHARS = 48
const MAX_SUMMARY_CHARS = 140
const MAX_EXPAND_FOLDER_PAGES = 40
const MAX_RECENT_DAYS = 7
const DORMANT_INDEX_DAYS = 30
const DAY_MS = 24 * 60 * 60 * 1000
const CHRONOLOGICAL_MIN_PAGES = 8
const CHRONOLOGICAL_RATIO = 0.6
const SLUG_SEPARATORS = /[-_\s]+/gu
const COMPACT_TITLE_SLUG = /^(?:readme|index|main|overview|notes?|home|\d[\d-]*)$/iu

interface BuiltMemoryIndexFold {
  readonly folder: string
  readonly pages: number
}

export interface BuiltMemoryIndex {
  readonly text: string
  readonly bytes: number
  readonly listed: number
  readonly folded: ReadonlyArray<BuiltMemoryIndexFold>
  readonly unlisted: number
}

interface FolderGroup {
  readonly folder: string
  readonly depth: number
  readonly pages: ReadonlyArray<RunPage>
  readonly chronological: boolean
  readonly datedCount: number
  readonly dateRange: readonly [string, string] | undefined
  readonly latestDatedFiles: ReadonlyArray<string>
  readonly readmeTitle: string | undefined
}

const folderKey = (path: string): string => {
  const folder = posix.dirname(path)
  return folder === PATH_SEGMENT.current ? "" : folder
}

const folderDepth = (folder: string): number => (folder === "" ? 0 : folder.split("/").length)

const topLevelFolder = (folder: string): string => {
  const slash = folder.indexOf("/")
  return slash < 0 ? folder : folder.slice(0, slash)
}

const basenameNoExt = (path: string): string => {
  const base = posix.basename(path)
  return base.toLowerCase().endsWith(".md") ? base.slice(0, -3) : base
}

const normalizedSlug = (value: string): string =>
  value
    .normalize("NFC")
    .toLowerCase()
    .replace(SLUG_SEPARATORS, " ")
    .replace(/[^a-z0-9\p{L}\p{N} ]+/gu, "")
    .trim()

const clipTitle = (title: string): string => {
  const clean = title.trim().replace(/\s+/gu, " ")
  if (clean.length <= MAX_TITLE_CHARS) return clean
  return `${clean.slice(0, MAX_TITLE_CHARS - 1).trimEnd()}…`
}

const isReadmePath = (path: string): boolean => posix.basename(path).toLowerCase() === "readme.md"

const clipSummary = (value: string): string => {
  const clean = value.trim().replace(/\s+/gu, " ")
  if (clean.length <= MAX_SUMMARY_CHARS) return clean
  return `${clean.slice(0, MAX_SUMMARY_CHARS - 1).trimEnd()}…`
}

const pageSummary = (record: PageRecord): string | undefined => {
  const raw = record.page.metadata["summary"]
  if (typeof raw !== "string") return undefined
  const clean = clipSummary(raw)
  return clean.length > 0 ? clean : undefined
}

const formatVerbosePageLine = (record: PageRecord): string => {
  const path = record.resource.path
  const summary = pageSummary(record)
  if (summary !== undefined) return `- ${path} — ${summary}`
  const title = clipTitle(record.page.title)
  if (title.length === 0) return `- ${path}`
  const baseSlug = normalizedSlug(basenameNoExt(path))
  const titleSlug = normalizedSlug(title)
  if (titleSlug === baseSlug || titleSlug === "") return `- ${path}`
  return `- ${path} — ${title}`
}

const formatCompactFile = (record: PageRecord, folder: string): string => {
  const relative =
    folder === "" ? record.resource.path : posix.relative(folder, record.resource.path)
  const stem = basenameNoExt(record.resource.path)
  const title = clipTitle(record.page.title)
  if (title.length === 0) return relative
  const titleSlug = normalizedSlug(title)
  const baseSlug = normalizedSlug(stem)
  if (titleSlug === baseSlug || titleSlug === "") return relative
  if (isReadmePath(record.resource.path) || COMPACT_TITLE_SLUG.test(stem))
    return `${relative} (${title})`
  return relative
}

const formatCompactFolderLine = (group: FolderGroup): string => {
  const items = group.pages.map((record) => formatCompactFile(record, group.folder)).join(", ")
  if (group.folder === "") return `- (root): ${items}`
  return `- ${group.folder}/: ${items}`
}

const sortFolderPages = (pages: ReadonlyArray<RunPage>): ReadonlyArray<RunPage> =>
  [...pages].sort((left, right) => {
    const readmeDiff =
      Number(isReadmePath(right.resource.path)) - Number(isReadmePath(left.resource.path))
    if (readmeDiff !== 0) return readmeDiff
    return left.resource.path.localeCompare(right.resource.path)
  })

const formatDateRange = (dateRange: readonly [string, string] | undefined): string => {
  if (dateRange === undefined) return ""
  if (dateRange[0] === dateRange[1]) return `, ${dateRange[0]}`
  return `, ${dateRange[0]} to ${dateRange[1]}`
}

const subtractCalendarDays = (isoDate: string, days: number): string => {
  const millis = Date.parse(`${isoDate}T00:00:00.000Z`)
  if (Number.isNaN(millis)) return isoDate
  return new Date(millis - days * DAY_MS).toISOString().slice(0, 10)
}

const latestDatedPerDay = (
  datedItems: ReadonlyArray<{ readonly date: string; readonly relative: string }>,
  nowMs: number
): ReadonlyArray<string> => {
  const lastDate = datedItems.at(-1)?.date
  if (lastDate === undefined) return []
  const lastDateMs = Date.parse(`${lastDate}T00:00:00.000Z`)
  const daysStale = Number.isFinite(lastDateMs) ? Math.floor((nowMs - lastDateMs) / DAY_MS) : 0
  const maxEntries = daysStale >= DORMANT_INDEX_DAYS ? 1 : MAX_RECENT_DAYS
  const cutoff = subtractCalendarDays(lastDate, maxEntries - 1)
  const latestByDay = new Map<string, string>()
  for (const item of datedItems) {
    if (item.date < cutoff) continue
    latestByDay.set(item.date, item.relative)
  }
  return [...latestByDay.entries()]
    .sort(([left], [right]) => right.localeCompare(left))
    .slice(0, maxEntries)
    .map(([, relative]) => relative)
}

const formatCollapsedFolder = (group: FolderGroup, maxLatestCount = 0): string => {
  const count = group.pages.length
  const range = formatDateRange(group.dateRange)
  let label = `${count} ${count === 1 ? "page" : "pages"}`
  if (group.chronological) {
    label =
      group.datedCount === count
        ? `${count} dated entries${range}`
        : `${count} entries (${group.datedCount} dated${range})`
  }
  const hasDistinctTitle =
    group.readmeTitle !== undefined &&
    group.readmeTitle !== "" &&
    normalizedSlug(group.readmeTitle) !== normalizedSlug(posix.basename(group.folder))
  const detail = hasDistinctTitle ? `, ${group.readmeTitle}` : ""
  const latestFiles = maxLatestCount > 0 ? group.latestDatedFiles.slice(0, maxLatestCount) : []
  const latest = latestFiles.length > 0 ? `; latest: ${latestFiles.join(", ")}` : ""
  if (group.folder === "") return `- (root) (${label}) — search with wiki_search`
  return `- ${group.folder}/ (${label}${detail}${latest}) — wiki_search(directory=${JSON.stringify(group.folder)})`
}

const buildGroups = (
  pages: ReadonlyArray<RunPage>,
  byTopLevel: boolean,
  nowMs: number
): ReadonlyArray<FolderGroup> => {
  const buckets = new Map<string, Array<RunPage>>()
  for (const record of pages) {
    const exact = folderKey(record.resource.path)
    const key = byTopLevel && exact !== "" ? topLevelFolder(exact) : exact
    const list = buckets.get(key)
    if (list === undefined) buckets.set(key, [record])
    else list.push(record)
  }
  return [...buckets.entries()]
    .sort(([left], [right]) => {
      if (left === "" && right !== "") return -1
      if (right === "" && left !== "") return 1
      return left.localeCompare(right)
    })
    .map(([folder, items]): FolderGroup => {
      const sorted = sortFolderPages(items)
      const datedItems = sorted
        .flatMap((record) => {
          const date = extractCalendarDay(record.resource.path, "any")
          return date === undefined
            ? []
            : [
                {
                  date,
                  relative:
                    folder === ""
                      ? record.resource.path
                      : posix.relative(folder, record.resource.path)
                }
              ]
        })
        .sort((left, right) => {
          const dateDiff = left.date.localeCompare(right.date)
          if (dateDiff !== 0) return dateDiff
          return left.relative.localeCompare(right.relative)
        })
      const chronological =
        folder !== "" &&
        sorted.length >= CHRONOLOGICAL_MIN_PAGES &&
        datedItems.length / sorted.length >= CHRONOLOGICAL_RATIO
      const firstDate = datedItems[0]?.date
      const lastDate = datedItems.at(-1)?.date
      const dateRange: readonly [string, string] | undefined =
        chronological && firstDate !== undefined && lastDate !== undefined
          ? [firstDate, lastDate]
          : undefined
      const latestDatedFiles = chronological ? latestDatedPerDay(datedItems, nowMs) : []
      const readme = sorted.find(
        (record) => isReadmePath(record.resource.path) && folderKey(record.resource.path) === folder
      )
      const readmeTitle = readme === undefined ? undefined : clipTitle(readme.page.title)
      return {
        folder,
        depth: folderDepth(folder),
        pages: sorted,
        chronological,
        datedCount: datedItems.length,
        dateRange,
        latestDatedFiles,
        readmeTitle
      }
    })
}

const joinBytes = (lines: ReadonlyArray<string>): number => {
  if (lines.length === 0) return 0
  return lines.reduce((sum, line) => sum + byteLength(line), 0) + (lines.length - 1)
}

const morePagesLine = (remaining: number): string =>
  `- (+${remaining} more ${remaining === 1 ? "page" : "pages"}; call wiki_search or wiki_list_pages)`

const moreFoldersLine = (remaining: number): string =>
  `- (+${remaining} more ${remaining === 1 ? "folder" : "folders"}; call wiki_list_pages)`

const renderRootCapped = (
  rootPages: ReadonlyArray<RunPage>,
  maxBytes: number
): {
  readonly lines: ReadonlyArray<string>
  readonly listed: number
  readonly unlisted: number
} => {
  const kept: Array<string> = []
  let used = 0
  for (let i = 0; i < rootPages.length; i += 1) {
    const record = rootPages[i]
    if (record === undefined) continue
    const line = formatVerbosePageLine(record)
    const lineSize = byteLength(line) + (kept.length === 0 ? 0 : 1)
    const remainingAfter = rootPages.length - (i + 1)
    const trailerSize = remainingAfter > 0 ? byteLength(morePagesLine(remainingAfter)) + 1 : 0
    if (used + lineSize + trailerSize > maxBytes) {
      const unlisted = rootPages.length - i
      const trailer = morePagesLine(unlisted)
      if (used + (kept.length === 0 ? 0 : 1) + byteLength(trailer) <= maxBytes) kept.push(trailer)
      return { lines: kept, listed: i, unlisted }
    }
    kept.push(line)
    used += lineSize
  }
  return { lines: kept, listed: rootPages.length, unlisted: 0 }
}

export const buildMemoryIndex = (
  pages: ReadonlyArray<RunPage>,
  options: {
    readonly maxBytes: number
    readonly leaveOut?: (record: PageRecord) => boolean
    readonly now?: Date
  }
): BuiltMemoryIndex => {
  const maxBytes = Math.max(0, options.maxBytes)
  const nowMs = options.now === undefined ? currentMillis() : options.now.getTime()
  const active = activeRunPages(pages).filter((record) => options.leaveOut?.(record) !== true)
  if (active.length === 0 || maxBytes === 0) {
    return { text: "", bytes: 0, listed: 0, folded: [], unlisted: active.length }
  }

  let groups = buildGroups(active, false, nowMs)
  if (groups.length === 1 && groups[0]?.folder === "") {
    const flat = renderRootCapped(groups[0].pages, maxBytes)
    const text = flat.lines.join("\n")
    return {
      text,
      bytes: byteLength(text),
      listed: flat.listed,
      folded: [],
      unlisted: flat.unlisted
    }
  }

  const allVerboseLines = groups.flatMap((group) => group.pages.map(formatVerbosePageLine))
  if (groups.every((group) => !group.chronological) && joinBytes(allVerboseLines) <= maxBytes) {
    const text = allVerboseLines.join("\n")
    return {
      text,
      bytes: byteLength(text),
      listed: active.length,
      folded: [],
      unlisted: 0
    }
  }

  const collapsedOf = (list: ReadonlyArray<FolderGroup>) =>
    list.map((group) => ({ group, summary: formatCollapsedFolder(group) }))

  let entries = collapsedOf(groups)
  if (joinBytes(entries.map((entry) => entry.summary)) > maxBytes) {
    groups = buildGroups(active, true, nowMs)
    entries = collapsedOf(groups)
  }

  if (joinBytes(entries.map((entry) => entry.summary)) > maxBytes) {
    const keptLines: Array<string> = []
    const folded: Array<BuiltMemoryIndexFold> = []
    let used = 0
    let unlisted = 0
    for (let i = 0; i < entries.length; i += 1) {
      const entry = entries[i]
      if (entry === undefined) continue
      const lineSize = byteLength(entry.summary) + (keptLines.length === 0 ? 0 : 1)
      const remainingFolders = entries.length - (i + 1)
      const trailerSize =
        remainingFolders > 0 ? byteLength(moreFoldersLine(remainingFolders)) + 1 : 0
      if (used + lineSize + trailerSize > maxBytes) {
        const skippedFolders = entries.slice(i)
        unlisted = skippedFolders.reduce((sum, skipped) => sum + skipped.group.pages.length, 0)
        const trailer = moreFoldersLine(skippedFolders.length)
        if (used + (keptLines.length === 0 ? 0 : 1) + byteLength(trailer) <= maxBytes)
          keptLines.push(trailer)
        break
      }
      keptLines.push(entry.summary)
      folded.push({ folder: entry.group.folder, pages: entry.group.pages.length })
      used += lineSize
    }
    const text = keptLines.join("\n")
    return { text, bytes: byteLength(text), listed: 0, folded, unlisted }
  }

  const expandedLines = new Map<string, string>()
  let currentBytes = joinBytes(entries.map((entry) => entry.summary))

  const expandable = [...entries]
    .filter(
      (entry) =>
        !entry.group.chronological &&
        (entry.group.folder === "" || entry.group.pages.length <= MAX_EXPAND_FOLDER_PAGES)
    )
    .sort((left, right) => {
      const depthDiff = left.group.depth - right.group.depth
      if (depthDiff !== 0) return depthDiff
      const sizeDiff = left.group.pages.length - right.group.pages.length
      if (sizeDiff !== 0) return sizeDiff
      return left.group.folder.localeCompare(right.group.folder)
    })

  for (const candidate of expandable) {
    const compact = formatCompactFolderLine(candidate.group)
    const delta = byteLength(compact) - byteLength(candidate.summary)
    if (currentBytes + delta <= maxBytes) {
      expandedLines.set(candidate.group.folder, compact)
      currentBytes += delta
    }
  }

  const enrichedChronological = new Map<string, string>()
  const chronologicalEntries = [...entries]
    .filter(
      (entry) =>
        entry.group.chronological &&
        entry.group.latestDatedFiles.length > 0 &&
        !expandedLines.has(entry.group.folder)
    )
    .sort((left, right) => {
      const leftDate = left.group.dateRange?.[1] ?? ""
      const rightDate = right.group.dateRange?.[1] ?? ""
      const dateDiff = rightDate.localeCompare(leftDate)
      if (dateDiff !== 0) return dateDiff
      return left.group.folder.localeCompare(right.group.folder)
    })

  for (const candidate of chronologicalEntries) {
    const total = candidate.group.latestDatedFiles.length
    const counts = [...new Set([total, 5, 3, 2, 1].filter((n) => n > 0 && n <= total))]
    for (const count of counts) {
      const enriched = formatCollapsedFolder(candidate.group, count)
      const delta = byteLength(enriched) - byteLength(candidate.summary)
      if (currentBytes + delta <= maxBytes) {
        enrichedChronological.set(candidate.group.folder, enriched)
        currentBytes += delta
        break
      }
    }
  }

  const outputLines: Array<string> = []
  const folded: Array<BuiltMemoryIndexFold> = []
  let listed = 0
  let unlisted = 0

  for (const entry of entries) {
    const compact = expandedLines.get(entry.group.folder)
    if (compact !== undefined) {
      outputLines.push(compact)
      listed += entry.group.pages.length
      continue
    }
    if (entry.group.folder === "") {
      const otherBytes = currentBytes - byteLength(entry.summary)
      const rootBudget = Math.max(0, maxBytes - otherBytes - (entries.length > 1 ? 1 : 0))
      const capped = renderRootCapped(entry.group.pages, rootBudget)
      if (capped.listed > 0) {
        outputLines.push(...capped.lines)
        listed += capped.listed
        unlisted += capped.unlisted
        continue
      }
    }
    outputLines.push(enrichedChronological.get(entry.group.folder) ?? entry.summary)
    folded.push({ folder: entry.group.folder, pages: entry.group.pages.length })
  }

  const text = outputLines.join("\n")
  return {
    text,
    bytes: byteLength(text),
    listed,
    folded,
    unlisted
  }
}
