import { PATH_SEGMENT, RESOURCE_STATE } from "@arden-hq/revisions/effect"
import { WIKI_PAGE_LIFECYCLE, WIKI_REPORT_FIELDS } from "@arden-hq/protocol/wiki"
import { byteLength, clipLine } from "@arden-hq/std/text"
import { parseCalendarDay } from "@arden-hq/std/time"
import type { Nodes } from "mdast"
import { fromMarkdown } from "mdast-util-from-markdown"
import { posix } from "node:path"

import { isReadme, normal, wikiPageSummary, type ParsedWikiPage } from "./page.js"
import { activeRunPages, type PageRecord, type RunPage } from "./snapshot.js"

export const DIRECTORY_CONTRACT_HEADINGS = [
  "Purpose",
  "Producers",
  "Consumers",
  "Boundaries",
  "Retention"
] as const

const hasText = (node: Nodes): boolean => {
  if (node.type === "html" || node.type === "definition") return false
  if ("value" in node) return node.value.trim().length > 0
  return "children" in node && node.children.some(hasText)
}

export const directorySections = (body: string): ReadonlyMap<string, string> => {
  const nodes = fromMarkdown(body).children
  const sections = new Map<string, string>()
  for (const [index, node] of nodes.entries()) {
    if (node.type !== "heading" || node.depth !== 2) continue
    const start = node.position?.end.offset
    if (start === undefined) continue
    const name = node.children.map((c) => ("value" in c ? c.value : "")).join("")
    const following = nodes.slice(index + 1)
    const boundary = following.findIndex((n) => n.type === "heading" && n.depth <= 2)
    const content = boundary < 0 ? following : following.slice(0, boundary)
    const end = boundary < 0 ? undefined : following[boundary]?.position?.start.offset
    sections.set(name, content.some(hasText) ? body.slice(start, end).trim() : "")
  }
  return sections
}

const pageSections = new WeakMap<ParsedWikiPage, ReadonlyMap<string, string>>()
const sectionsOf = (page: ParsedWikiPage): ReadonlyMap<string, string> => {
  let sections = pageSections.get(page)
  if (sections === undefined) {
    sections = directorySections(page.body)
    pageSections.set(page, sections)
  }
  return sections
}

export const IMPORTED_DIRECTORY = "imported"
export const isImportedPath = (path: string): boolean =>
  path.toLowerCase().startsWith(`${IMPORTED_DIRECTORY}/`)

export const RECORD_PRODUCER = { automation: "automation", import: "import" } as const
type RecordProducer =
  | { readonly kind: typeof RECORD_PRODUCER.automation; readonly automationId: string }
  | { readonly kind: typeof RECORD_PRODUCER.import }
interface RecordFolder {
  readonly directory: string
  readonly producer: RecordProducer
}

const IMPORTED_FOLDER: RecordFolder = {
  directory: IMPORTED_DIRECTORY,
  producer: { kind: RECORD_PRODUCER.import }
}

export const PAGE_KIND = { knowledge: "knowledge", contract: "contract", record: "record" } as const
export type PageKind =
  | { readonly kind: typeof PAGE_KIND.knowledge }
  | { readonly kind: typeof PAGE_KIND.contract; readonly folder: RecordFolder }
  | {
      readonly kind: typeof PAGE_KIND.record
      readonly folder: RecordFolder
      readonly day: string | undefined
    }
export type RecordFolders = ReadonlyMap<string, RecordFolder>

export const markedProducer = (page: ParsedWikiPage): string | undefined => {
  const producer = page.metadata[WIKI_REPORT_FIELDS.automationId]
  return typeof producer === "string" && producer.length > 0 ? producer : undefined
}

export const recordFolders = (pages: ReadonlyArray<PageRecord>): RecordFolders => {
  const folders = new Map<string, RecordFolder>([[normal(IMPORTED_DIRECTORY), IMPORTED_FOLDER]])
  for (const r of pages) {
    const { path } = r.resource
    if (
      r.resource.state !== RESOURCE_STATE.active ||
      r.page.lifecycle !== WIKI_PAGE_LIFECYCLE.active ||
      !isReadme(path) ||
      posix.dirname(path) === PATH_SEGMENT.current
    )
      continue
    const automationId = markedProducer(r.page)
    let producer: RecordProducer | undefined
    if (isImportedPath(path)) producer = IMPORTED_FOLDER.producer
    else if (automationId !== undefined) producer = { kind: "automation", automationId }
    if (producer !== undefined) {
      const directory = posix.dirname(path)
      folders.set(normal(directory), { directory, producer })
    }
  }
  return folders
}

const DAY_PREFIX = /^(\d{4}-\d{2}-\d{2})(?:$|[^\d])/u
const dayOfName = (path: string): string | undefined => {
  const day = DAY_PREFIX.exec(posix.basename(path, posix.extname(path)))?.[1]
  return day !== undefined && parseCalendarDay(day) !== undefined ? day : undefined
}

export const pageKind = (folders: RecordFolders, path: string): PageKind => {
  const own = folders.get(normal(posix.dirname(path)))
  if (own !== undefined && isReadme(path)) return { kind: "contract", folder: own }
  for (
    let at = posix.dirname(path);
    at !== PATH_SEGMENT.current && at !== posix.sep;
    at = posix.dirname(at)
  ) {
    const folder = folders.get(normal(at))
    if (folder !== undefined)
      return {
        kind: "record",
        folder,
        day: folder.producer.kind === "automation" ? dayOfName(path) : undefined
      }
  }
  return { kind: "knowledge" }
}

export const producingAutomation = (folders: RecordFolders, path: string): string | undefined => {
  const kind = pageKind(folders, path)
  return kind.kind !== "knowledge" && kind.folder.producer.kind === "automation"
    ? kind.folder.producer.automationId
    : undefined
}

export interface WikiCollection {
  readonly directory: string
  readonly path: string
  readonly pageId: string
  readonly version: string
  readonly title: string
  readonly purpose: string
  readonly producers: string
  readonly consumers: string
  readonly records: string
  readonly producer: string | undefined
  readonly contract: "complete" | "incomplete"
  readonly pageCount: number
}

const excerpt = (text: string | undefined): string => clipLine(text ?? "", 240)

export const wikiCollections = (pages: ReadonlyArray<RunPage>): ReadonlyArray<WikiCollection> => {
  const active = activeRunPages(pages)
  const folders = recordFolders(active)
  const directPages = new Map<string, number>()
  for (const page of active) {
    const key = posix.dirname(page.resource.path).toLowerCase()
    directPages.set(key, (directPages.get(key) ?? 0) + 1)
  }
  return active
    .filter(
      (r) => isReadme(r.resource.path) && posix.dirname(r.resource.path) !== PATH_SEGMENT.current
    )
    .map((r): WikiCollection => {
      const directory = posix.dirname(r.resource.path)
      const sections = sectionsOf(r.page)
      const kind = pageKind(folders, r.resource.path)
      return {
        directory,
        path: r.resource.path,
        pageId: r.page.pageId,
        version: r.resource.versionId,
        title: r.page.title,
        purpose: excerpt(sections.get("Purpose")),
        producers: excerpt(sections.get("Producers")),
        consumers: excerpt(sections.get("Consumers")),
        records: excerpt(sections.get("Records")),
        producer:
          kind.kind === "contract" && kind.folder.producer.kind === "automation"
            ? kind.folder.producer.automationId
            : undefined,
        contract: DIRECTORY_CONTRACT_HEADINGS.every((h) => sections.get(h))
          ? "complete"
          : "incomplete",
        pageCount: (directPages.get(directory.toLowerCase()) ?? 1) - 1
      }
    })
    .sort((a, b) => a.directory.localeCompare(b.directory))
}

export const renderCollection = (c: WikiCollection): string =>
  [
    `- ${c.path}: ${c.purpose || excerpt(c.title)}`,
    `(${c.pageCount} direct pages; ${c.contract} contract)`,
    ...(c.producers ? [`Producers (declared): ${c.producers}`] : []),
    ...(c.consumers ? [`Read for: ${c.consumers}`] : []),
    ...(c.records ? [`Records: ${c.records}`] : [])
  ].join(" ")

interface MemoryIndexLine {
  readonly path: string
  readonly summary: string | null
}
interface MemoryIndexFold {
  readonly folder: string
  readonly pages: number
}
export interface MemoryIndex {
  readonly root: string
  readonly lines: ReadonlyArray<MemoryIndexLine>
  readonly folded: ReadonlyArray<MemoryIndexFold>
  readonly unlisted: number
  readonly text: string
  readonly bytes: number
}

const indexLine = ({ path, summary }: MemoryIndexLine): string =>
  summary === null ? `- ${path}` : `- ${path}: ${summary}`
const foldLine = (folder: string): string => `- ${folder === "" ? "(top level)" : folder}/ (folded)`
const folderKey = (path: string): string => {
  const folder = posix.dirname(path)
  return folder === PATH_SEGMENT.current ? "" : folder
}

export const memoryIndex = (
  pages: ReadonlyArray<RunPage>,
  options: {
    readonly root: string
    readonly maxBytes: number
    readonly leaveOut?: (r: PageRecord) => boolean
  }
): MemoryIndex => {
  const prefix = options.root === "" ? "" : `${options.root}/`.toLowerCase()
  const listed = activeRunPages(pages)
    .filter(
      (r) => r.resource.path.toLowerCase().startsWith(prefix) && options.leaveOut?.(r) !== true
    )
    .map((r) => ({ path: r.resource.path, summary: wikiPageSummary(r.page, 120) }))
    .sort((a, b) => a.path.localeCompare(b.path))
  const byFolder = new Map<string, Array<MemoryIndexLine>>()
  for (const line of listed) {
    const key = folderKey(line.path)
    byFolder.set(key, [...(byFolder.get(key) ?? []), line])
  }
  const lineBytes = (lines: ReadonlyArray<MemoryIndexLine>) =>
    lines.reduce((sum, l) => sum + byteLength(indexLine(l)) + 1, 0)
  const folded: Array<MemoryIndexFold> = []
  let bytes = lineBytes(listed)
  while (bytes > options.maxBytes) {
    const next = [...byFolder]
      .filter(([f]) => !folded.some((x) => x.folder === f))
      .map(([folder, lines]) => ({
        folder,
        lines,
        saves: lineBytes(lines) - byteLength(foldLine(folder)) - 1
      }))
      .filter((c) => c.saves > 0)
      .sort(
        (a, b) =>
          Number(a.folder === options.root) - Number(b.folder === options.root) ||
          b.lines.length - a.lines.length ||
          a.folder.localeCompare(b.folder)
      )[0]
    if (next === undefined) break
    folded.push({ folder: next.folder, pages: next.lines.length })
    bytes -= next.saves
  }
  const foldedSet = new Set(folded.map((f) => f.folder))
  const entries = [
    ...listed
      .filter((l) => !foldedSet.has(folderKey(l.path)))
      .map((line) => ({ key: line.path, text: indexLine(line), line, fold: undefined })),
    ...folded.map((fold) => ({
      key: `${fold.folder}/`,
      text: foldLine(fold.folder),
      line: undefined,
      fold
    }))
  ].sort((a, b) => a.key.localeCompare(b.key))
  let shown = entries.length
  let shownBytes = entries.reduce((sum, e) => sum + byteLength(e.text) + 1, 0) - 1
  while (shown > 0 && shownBytes > options.maxBytes) {
    shown -= 1
    shownBytes -= byteLength(entries[shown]?.text ?? "") + 1
  }
  const kept = entries.slice(0, shown)
  const text = kept.map((e) => e.text).join("\n")
  return {
    root: options.root,
    lines: kept.flatMap((e) => (e.line === undefined ? [] : [e.line])),
    folded: folded.filter((f) => kept.some((e) => e.fold === f)),
    unlisted: entries
      .slice(shown)
      .reduce((sum, e) => sum + (e.fold === undefined ? 1 : e.fold.pages), 0),
    text,
    bytes: byteLength(text)
  }
}
