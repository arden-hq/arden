import { PATH_SEGMENT } from "@arden-hq/revisions/effect"
import { cutText, foldSpace } from "@arden-hq/std/text"
import { WIKI_PAGE_LIFECYCLE, type WikiPage } from "@arden-hq/protocol/wiki"
import { DateTime, Effect, Option, Schema } from "effect"
import { fromMarkdown } from "mdast-util-from-markdown"
import { posix } from "node:path"
import { parseDocument, stringify } from "yaml"

import { isCodeOwnedPage } from "./code-owned-pages.js"
import { type WikiError, wikiError, WikiPageFormatError, type WikiOperation } from "./errors.js"

const InstantSchema = Schema.NonEmptyString.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/u),
  Schema.makeFilter((v) =>
    Option.isSome(DateTime.make(v)) ? undefined : "Provide a valid ISO timestamp"
  )
)

export const ObservationPeriodSchema = Schema.Struct({
  start: InstantSchema.annotate({
    description: "Observation start, ISO 8601 with Z or an offset."
  }),
  end: InstantSchema.annotate({ description: "Observation end, ISO 8601 with Z or an offset." })
}).check(
  Schema.makeFilter((p) =>
    DateTime.isGreaterThanOrEqualTo(DateTime.makeUnsafe(p.end), DateTime.makeUnsafe(p.start))
      ? undefined
      : "Observation end must not precede its start"
  )
)

export type ObservationPeriod = typeof ObservationPeriodSchema.Type

export const formatObservationPeriod = (p: ObservationPeriod): string =>
  `${DateTime.formatIso(DateTime.makeUnsafe(p.start))} to ${DateTime.formatIso(DateTime.makeUnsafe(p.end))}`

export const canonicalWikiPath = (value: string): string | undefined => {
  if (value.length === 0 || value.startsWith("/") || value.includes("\\")) return undefined
  const n = posix.normalize(value)
  return n === PATH_SEGMENT.current || n.split("/")[0] === PATH_SEGMENT.parent || n !== value
    ? undefined
    : n
}

const UTF8_FATAL = new TextDecoder("utf-8", { fatal: true })

export const decodeUtf8 = (bytes: Uint8Array): string | undefined => {
  try {
    return UTF8_FATAL.decode(bytes)
  } catch {
    return undefined
  }
}

const shortStr = (max: number) =>
  Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(max))
const decodeFrontmatter = Schema.decodeUnknownEffect(
  Schema.StructWithRest(
    Schema.Struct({
      page_id: shortStr(512),
      title: shortStr(4_096),
      aliases: Schema.Array(shortStr(4_096)).check(Schema.isMaxLength(100)),
      lifecycle: Schema.Literals(["active", "redirect"] as const),
      redirect_to: Schema.optionalKey(shortStr(512))
    }),
    [Schema.Record(Schema.String, Schema.Json)]
  )
)
const RESERVED = new Set(["page_id", "title", "aliases", "lifecycle", "redirect_to"])
const GENERATED_TOKEN = /<!--\s*\/?\s*generated\s*-->/iu
const REVISION_FIELDS = [
  "content_hash",
  "content_sha256",
  "content_revision",
  "current_hash",
  "current_revision",
  "hash",
  "page_hash",
  "page_revision",
  "revision",
  "revision_id",
  "sha256"
]

export interface ParsedWikiPage {
  readonly pageId: string
  readonly title: string
  readonly aliases: ReadonlyArray<string>
  readonly lifecycle: "active" | "redirect"
  readonly redirectTo: string | null
  readonly metadata: WikiPage["metadata"]
  readonly body: string
  readonly content: string
}

export type WikiPageContent = Omit<ParsedWikiPage, "content">

export interface WikiPageChanges {
  readonly title?: string
  readonly summary?: string
  readonly aliases?: ReadonlyArray<string>
  readonly body?: string
  readonly observation_period?: ObservationPeriod
  readonly source_refs?: ReadonlyArray<string>
}

const fail = (message: string, cause?: unknown) =>
  new WikiPageFormatError({ message, ...(cause === undefined ? {} : { cause }) })

const tryFormat = <A>(fn: () => A, message: string) =>
  Effect.try({
    try: fn,
    catch: (cause) => (cause instanceof WikiPageFormatError ? cause : fail(message, cause))
  })

const splitPage = (content: string): readonly [string, string] => {
  if (!content.startsWith("---\n")) throw fail("page must begin with a YAML frontmatter boundary")
  const close = content.indexOf("\n---\n", 4)
  if (close < 0) throw fail("page frontmatter is missing its closing boundary")
  return [content.slice(4, close), content.slice(close + 5)]
}

const parseYamlDoc = (source: string) => {
  const doc = parseDocument(source, {
    schema: "core",
    strict: true,
    stringKeys: true,
    uniqueKeys: true
  })
  if (doc.errors.length > 0) throw fail("invalid YAML frontmatter", doc.errors[0])
  return doc
}

export const normal = (value: string): string => value.trim().toLowerCase()
export const isReadme = (path: string): boolean =>
  posix.basename(path).toLowerCase() === "readme.md"

const pageNamesForPath = (path: string): ReadonlyArray<string> => {
  const names = [path, ...(path.endsWith(".md") ? [path.slice(0, -3)] : [])]
  if (isReadme(path)) {
    const dir = posix.dirname(path)
    if (dir !== PATH_SEGMENT.current) names.push(dir, `${dir}.md`)
  }
  return names
}

export const nameKeys = (path: string): ReadonlyArray<string> => pageNamesForPath(path).map(normal)
export const namesTakenAt = (paths: Iterable<string>): Set<string> =>
  new Set([...paths].flatMap(nameKeys))
export const takesName = (taken: ReadonlySet<string>, path: string): boolean =>
  nameKeys(path).some((key) => taken.has(key))

const PATH_SPELLING = /^(?:[a-z0-9][a-z0-9._-]*\/)*(?:[a-z0-9][a-z0-9._-]*|README)(?:\.md)?$/u
const isPathName = (name: string): boolean =>
  PATH_SPELLING.test(name) && (name.includes("/") || name.endsWith(".md") || name === "README")

export const pageAliases = (
  title: string,
  aliases: ReadonlyArray<string>
): { readonly names: ReadonlyArray<string>; readonly paths: ReadonlyArray<string> } => {
  const trimmed = aliases.map((a) => a.trim()).filter((a) => a.length > 0)
  const paths = trimmed.filter(isPathName)
  const spellings = new Set(paths.flatMap((p) => [...pageNamesForPath(p), `${p}.md`]))
  const seen = new Set([normal(title)])
  const names: Array<string> = []
  for (const alias of trimmed) {
    const key = normal(alias)
    if (isPathName(alias) || spellings.has(alias) || seen.has(key)) continue
    seen.add(key)
    names.push(alias)
  }
  return { names, paths }
}

const sameNames = (a: ReadonlyArray<string>, b: ReadonlyArray<string>): boolean =>
  a.length === b.length && a.every((v, i) => v === b[i])

export const aliasesAreHuman = (title: string, aliases: ReadonlyArray<string>): boolean =>
  sameNames(pageAliases(title, aliases).names, aliases)

const validateBodyAndAliases = (
  title: string,
  aliases: ReadonlyArray<string>,
  body: string
): void => {
  const seen = new Set([normal(title)])
  for (const alias of aliases) {
    const key = normal(alias)
    if (key.length === 0) throw fail("aliases must contain nonempty strings")
    if (seen.has(key)) throw fail("title and aliases must not duplicate one another")
    seen.add(key)
  }
  let opening = -1
  let closing = -1
  let line = 0
  for (const value of body.split("\n")) {
    line += 1
    const isOpen = value === "<!-- generated -->"
    const isClose = value === "<!-- /generated -->"
    if (GENERATED_TOKEN.test(value) && !isOpen && !isClose)
      throw fail("generated boundaries must occupy their own canonical line")
    if (isOpen) {
      if (opening !== -1) throw fail("generated content must have one opening boundary")
      opening = line
    }
    if (isClose) {
      if (closing !== -1) throw fail("generated content must have one closing boundary")
      closing = line
    }
  }
  if ((opening === -1) !== (closing === -1) || (opening !== -1 && opening >= closing))
    throw fail("generated boundaries must contain one ordered opening and closing marker")
}

export const parseWikiPage = Effect.fn("WikiPage.parse")(function* (
  content: string,
  expectedPageId?: string,
  plainTitle?: string
): Effect.fn.Return<ParsedWikiPage, WikiPageFormatError> {
  const plain =
    expectedPageId !== undefined && plainTitle !== undefined && !content.startsWith("---\n")
  const [yaml, body] = plain
    ? ["", content]
    : yield* tryFormat(() => splitPage(content), "could not split Memory page")
  const raw = plain
    ? { page_id: expectedPageId, title: plainTitle, aliases: [], lifecycle: "active" }
    : yield* tryFormat(
        () => parseYamlDoc(yaml).toJS({ maxAliasCount: 0 }),
        "invalid YAML frontmatter"
      )
  const fm = yield* decodeFrontmatter(raw).pipe(
    Effect.mapError((cause) => fail("invalid Memory page frontmatter", cause))
  )
  if (fm.page_id.trim().length === 0) return yield* fail("page_id must be nonempty")
  if (fm.title.trim().length === 0) return yield* fail("title must be nonempty")
  if (expectedPageId !== undefined && fm.page_id !== expectedPageId)
    return yield* fail("page_id does not match the resource identity")
  const forbidden = REVISION_FIELDS.find((key) => Object.hasOwn(fm, key))
  if (forbidden !== undefined)
    return yield* fail(`page content identity belongs in revision history: ${forbidden}`)
  yield* tryFormat(() => validateBodyAndAliases(fm.title, fm.aliases, body), "invalid Memory page")
  const redirectTo = fm.redirect_to ?? null
  if (fm.lifecycle === WIKI_PAGE_LIFECYCLE.redirect && redirectTo === null)
    return yield* fail("redirect pages require redirect_to")
  if (fm.lifecycle === WIKI_PAGE_LIFECYCLE.active && redirectTo !== null)
    return yield* fail("active pages must not declare redirect_to")
  const page: WikiPageContent = {
    pageId: fm.page_id,
    title: fm.title,
    aliases: Object.freeze([...fm.aliases]),
    lifecycle: fm.lifecycle,
    redirectTo,
    metadata: Object.freeze(
      Object.fromEntries(Object.entries(fm).filter(([k]) => !RESERVED.has(k)))
    ),
    body
  }
  return Object.freeze({ ...page, content: plain ? formatWikiPage(page) : content })
})

export const formatWikiPage = (page: WikiPageContent): string => {
  const frontmatter = Object.fromEntries([
    ["page_id", page.pageId],
    ["title", page.title],
    ["aliases", [...pageAliases(page.title, page.aliases).names]],
    ["lifecycle", page.lifecycle],
    ...(page.redirectTo === null ? [] : [["redirect_to", page.redirectTo]]),
    ...Object.entries(page.metadata).filter(([k]) => !RESERVED.has(k))
  ])
  return `---\n${stringify(frontmatter, { lineWidth: 0 }).trimEnd()}\n---\n${page.body}`
}

export const formatActivePage = (input: {
  readonly pageId: string
  readonly title: string
  readonly body: string
  readonly aliases?: ReadonlyArray<string>
  readonly metadata?: WikiPage["metadata"]
}): string =>
  formatWikiPage({
    pageId: input.pageId,
    title: input.title,
    aliases: input.aliases ?? [],
    lifecycle: "active",
    redirectTo: null,
    metadata: input.metadata ?? {},
    body: input.body
  })

export const formatRedirectPage = (page: {
  readonly pageId: string
  readonly title: string
  readonly redirectTo: string
}): string =>
  formatWikiPage({ ...page, aliases: [], lifecycle: "redirect", metadata: {}, body: "" })

export const reviseWikiPage = Effect.fn("WikiPage.revise")(function* (
  page: ParsedWikiPage,
  changes: WikiPageChanges
): Effect.fn.Return<string, WikiPageFormatError> {
  const body = changes.body ?? page.body
  const aliases = pageAliases(changes.title ?? page.title, changes.aliases ?? page.aliases).names
  const aliasesChange = !sameNames(aliases, page.aliases)
  const existingSources = Array.isArray(page.metadata["source_refs"])
    ? page.metadata["source_refs"].filter((ref): ref is string => typeof ref === "string")
    : undefined
  const sourceRefsChange =
    changes.source_refs !== undefined &&
    (existingSources === undefined || !sameNames(changes.source_refs, existingSources))
  const nextSummary = changes.summary === undefined ? undefined : foldSpace(changes.summary)
  const existingSummary =
    typeof page.metadata["summary"] === "string" ? foldSpace(page.metadata["summary"]) : undefined
  const summaryChange = nextSummary !== undefined && nextSummary !== existingSummary
  if (
    changes.title === undefined &&
    !summaryChange &&
    !aliasesChange &&
    changes.observation_period === undefined &&
    !sourceRefsChange
  )
    return `${page.content.slice(0, page.content.length - page.body.length)}${body}`
  const doc = yield* tryFormat(
    () => parseYamlDoc(splitPage(page.content)[0]),
    "invalid YAML frontmatter"
  )
  if (changes.observation_period !== undefined)
    doc.set("observation_period", formatObservationPeriod(changes.observation_period))
  if (changes.title !== undefined) doc.set("title", changes.title)
  if (summaryChange && nextSummary !== undefined) {
    if (nextSummary === "") doc.delete("summary")
    else doc.set("summary", nextSummary)
  }
  if (aliasesChange) doc.set("aliases", [...aliases])
  if (sourceRefsChange && changes.source_refs !== undefined)
    doc.set("source_refs", [...changes.source_refs])
  return `---\n${doc.toString({ lineWidth: 0 }).trimEnd()}\n---\n${body}`
})

export const parseValidPage = (
  operation: WikiOperation,
  content: string,
  pageId: string,
  message?: string
): Effect.Effect<ParsedWikiPage, WikiError> =>
  parseWikiPage(content, pageId).pipe(
    Effect.mapError((cause) =>
      wikiError(operation, "invalid", message ?? cause.message, { pageId, cause })
    )
  )

export const replacementContent = Effect.fn("WikiPage.replacementContent")(function* (
  operation: WikiOperation,
  pageId: string,
  content: string,
  plainTitle?: string
): Effect.fn.Return<string, WikiError> {
  const invalid = (cause: WikiPageFormatError) =>
    wikiError(operation, "invalid", cause.message, { pageId, cause })
  const replacement = yield* parseWikiPage(content, pageId, plainTitle).pipe(
    Effect.mapError(invalid)
  )
  if (replacement.lifecycle !== WIKI_PAGE_LIFECYCLE.active)
    return yield* wikiError(operation, "invalid", "A page update cannot create a redirect", {
      pageId
    })
  return yield* reviseWikiPage(replacement, {}).pipe(Effect.mapError(invalid))
})

interface MarkdownNode {
  readonly type: string
  readonly value?: string | undefined
  readonly alt?: string | null | undefined
  readonly children?: ReadonlyArray<MarkdownNode> | undefined
  readonly position?:
    | {
        readonly start: { readonly offset?: number | undefined }
        readonly end: { readonly offset?: number | undefined }
      }
    | undefined
}

const visibleText = (node: MarkdownNode): string => {
  if (node.type === "text" || node.type === "inlineCode") return node.value ?? ""
  if (node.type === "image") return node.alt ?? ""
  return node.children?.map(visibleText).join("") ?? ""
}

const firstParagraph = (node: MarkdownNode): MarkdownNode | undefined => {
  if (node.type === "paragraph") return node
  for (const child of node.children ?? []) {
    const found = firstParagraph(child)
    if (found !== undefined) return found
  }
  return undefined
}

export const wikiPageExcerpt = (body: string, limit = 240): string | null => {
  const paragraph = firstParagraph(fromMarkdown(body))
  if (paragraph === undefined) return null
  const text = foldSpace(visibleText(paragraph))
  return text.length === 0 ? null : cutText(text, limit)
}

const summaries = new WeakMap<ParsedWikiPage, string | null>()

export const wikiPageSummary = (page: ParsedWikiPage, limit: number): string | null => {
  const field = page.metadata["summary"]
  if (typeof field === "string" && foldSpace(field) !== "") return cutText(foldSpace(field), limit)
  if (!summaries.has(page)) {
    const text = wikiPageExcerpt(page.body, Number.MAX_SAFE_INTEGER)
    summaries.set(page, text?.split(/(?<=[.!?])\s+/u).find((s) => s.length > 0) ?? null)
  }
  const sentence = summaries.get(page) ?? null
  return sentence === null ? null : cutText(sentence, limit, { atWord: true })
}

export interface WikiLinkToken {
  readonly source: string
  readonly start: number
  readonly end: number
  readonly pageStart: number | null
  readonly pageEnd: number | null
  readonly page: string | null
  readonly fragment: string | null
  readonly alias: string | null
  readonly embed: boolean
  readonly raw: string
}

const RESERVED_LINK_CHARS = new Set(["[", "]", "|", "#"])
const isEscaped = (source: string, index: number): boolean => {
  let slashes = 0
  for (let i = index - 1; i >= 0 && source[i] === "\\"; i -= 1) slashes += 1
  return slashes % 2 === 1
}
const firstUnescaped = (
  source: string,
  char: string,
  start: number,
  end: number
): number | null => {
  for (let i = start; i < end; i += 1) if (source[i] === char && !isEscaped(source, i)) return i
  return null
}
const closingBrackets = (source: string, start: number, end: number): number | null => {
  for (let i = start; i + 1 < end; i += 1) {
    const pair = source.slice(i, i + 2)
    if (pair === "[[" && !isEscaped(source, i)) return null
    if (pair === "]]" && !isEscaped(source, i)) return i
  }
  return null
}

const scanWikiLinks = (source: string, start: number, end: number, out: WikiLinkToken[]): void => {
  let cursor = start
  while (cursor + 1 < end) {
    if (source.slice(cursor, cursor + 2) !== "[[" || isEscaped(source, cursor)) {
      cursor += 1
      continue
    }
    const close = closingBrackets(source, cursor + 2, end)
    if (close === null) {
      cursor += 2
      continue
    }
    const cs = cursor + 2
    const aliasSep = firstUnescaped(source, "|", cs, close)
    const targetEnd = aliasSep ?? close
    const fragSep = firstUnescaped(source, "#", cs, targetEnd)
    let pageStart = cs
    let pageEnd = fragSep ?? targetEnd
    while (pageStart < pageEnd && source.charAt(pageStart).trim().length === 0) pageStart += 1
    while (pageEnd > pageStart && source.charAt(pageEnd - 1).trim().length === 0) pageEnd -= 1
    const hasPage = pageStart < pageEnd
    const embed = cursor > start && source[cursor - 1] === "!" && !isEscaped(source, cursor - 1)
    const tokenStart = embed ? cursor - 1 : cursor
    out.push(
      Object.freeze({
        source,
        start: tokenStart,
        end: close + 2,
        pageStart: hasPage ? pageStart : null,
        pageEnd: hasPage ? pageEnd : null,
        page: hasPage ? source.slice(pageStart, pageEnd) : null,
        fragment: fragSep === null ? null : source.slice(fragSep + 1, targetEnd),
        alias: aliasSep === null ? null : source.slice(aliasSep + 1, close),
        embed,
        raw: source.slice(tokenStart, close + 2)
      })
    )
    cursor = close + 2
  }
}

const collectTextRanges = (node: MarkdownNode, out: Array<readonly [number, number]>): void => {
  if (node.type === "text") {
    const s = node.position?.start.offset
    const e = node.position?.end.offset
    if (s !== undefined && e !== undefined) out.push([s, e])
    return
  }
  for (const child of node.children ?? []) collectTextRanges(child, out)
}

const parseWikiLinks = (source: string): ReadonlyArray<WikiLinkToken> => {
  const ranges: Array<readonly [number, number]> = []
  collectTextRanges(fromMarkdown(source), ranges)
  const links: WikiLinkToken[] = []
  for (const [s, e] of ranges) scanWikiLinks(source, s, e, links)
  links.sort((a, b) => a.start - b.start)
  return Object.freeze(links)
}

const scannedLinks = new WeakMap<ParsedWikiPage, ReadonlyArray<WikiLinkToken>>()

export const pageWikiLinks = (record: {
  readonly resource: { readonly path: string }
  readonly page: ParsedWikiPage
}): ReadonlyArray<WikiLinkToken> => {
  if (isCodeOwnedPage(record.resource.path)) return []
  let tokens = scannedLinks.get(record.page)
  if (tokens === undefined) {
    tokens = parseWikiLinks(record.page.body)
    scannedLinks.set(record.page, tokens)
  }
  return tokens
}

const tokenKey = (t: WikiLinkToken): string =>
  `${t.start}:${t.end}:${t.pageStart ?? ""}:${t.pageEnd ?? ""}:${t.raw}`

export const rewriteWikiLinkTargets = (
  source: string,
  replacements: ReadonlyMap<WikiLinkToken, string>
): string => {
  if (replacements.size === 0) return source
  const current = new Set(parseWikiLinks(source).map(tokenKey))
  const edits: Array<readonly [number, number, string]> = []
  for (const [token, replacement] of replacements) {
    if (
      token.source !== source ||
      token.pageStart === null ||
      token.pageEnd === null ||
      !current.has(tokenKey(token)) ||
      source.slice(token.start, token.end) !== token.raw ||
      source.slice(token.pageStart, token.pageEnd) !== token.page
    )
      throw fail("wikilink token is stale or not rewritable")
    if (replacement.length === 0 || replacement !== replacement.trim())
      throw fail("wikilink replacement must be nonempty and trimmed")
    for (const ch of replacement)
      if ((ch.codePointAt(0) ?? 0) < 32 || RESERVED_LINK_CHARS.has(ch))
        throw fail("wikilink replacement contains reserved syntax")
    edits.push([token.pageStart, token.pageEnd, replacement])
  }
  edits.sort((a, b) => b[0] - a[0])
  for (const [i, cur] of edits.entries()) {
    const prev = edits[i - 1]
    if (prev !== undefined && cur[1] > prev[0]) throw fail("wikilink rewrite spans overlap")
  }
  let result = source
  for (const [s, e, r] of edits) result = `${result.slice(0, s)}${r}${result.slice(e)}`
  return result
}
