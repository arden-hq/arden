import { fromMarkdown } from "mdast-util-from-markdown"
import {
  APP_DESTINATION_REF_KIND,
  appDestinationHref,
  defaultDestinationLabel,
  formatMarkdownLink,
  formatMemoryWikilink,
  parseAppDestinationHref,
  safeEncodeURIComponent,
  type AppDestinationRef
} from "./href.js"

type Root = ReturnType<typeof fromMarkdown>
type Nodes = Root | Root["children"][number]

interface TextSpan {
  readonly start: number
  readonly end: number
  readonly afterArdenLink: boolean
}

export interface BareArdenMatch {
  readonly start: number
  readonly end: number
  readonly href: string
  readonly destination: AppDestinationRef
}

const BARE_ARDEN_CANDIDATE_RE =
  /(?<![A-Za-z0-9_/:.-])arden:(?:(?:session|task|space|automation|memory|settings|work)\/[^\s<>[\],;]+|(?:home|work|memory|automation|settings)(?![A-Za-z0-9_/-]))/gu
const TRAILING_PUNCT_RE = /[.,;:!?]+$/u

const UUID_BODY = String.raw`[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}`
const MESSAGE_ID_BODY = String.raw`${UUID_BODY}(?:-turn-\d+(?:-item-\d+)?)?`
const DELIVERY_ID_BODY = String.raw`(?:arrival|post):[0-9a-f]{16,}`
const INTERNAL_ID_ITEM = String.raw`(?:${MESSAGE_ID_BODY}|${DELIVERY_ID_BODY})`
const INTERNAL_ID_LIST = String.raw`${INTERNAL_ID_ITEM}(?:(?:\s*,\s*(?:and\s+)?|\s+and\s+|\s*&\s*)${INTERNAL_ID_ITEM})*`

const EXTERNAL_URL_RE = /\b(?:https?|mailto):[^\s<>)\]]+/giu
const ARRIVAL_ID_RE = /\barrival:[0-9a-f]{16,}\b/giu
const POST_ID_RE = /\bpost:[0-9a-f]{16,}\b/giu
const WORK_ID_RE = /\bwork:[0-9a-f-]{8,}\b/giu
const MESSAGE_UUID_RE = new RegExp(String.raw`\bmessages?\s+${MESSAGE_ID_BODY}\b`, "giu")
const ITEM_UUID_RE = new RegExp(String.raw`\bitem\s+${UUID_BODY}\b`, "giu")
const STANDALONE_UUID_RE = new RegExp(String.raw`\b${MESSAGE_ID_BODY}\b`, "giu")
const MESSAGE_SUFFIX_RE = new RegExp(
  String.raw`\(\s*messages?\s+(?:[^)]*(?:${UUID_BODY}|${DELIVERY_ID_BODY})[^)]*)\)`,
  "giu"
)
const SOURCE_MESSAGE_SUFFIX_RE = /\(\s*messages?\s+[^)]+\)/iu

const LEGACY_CHAT_WITH_MESSAGES_RE = new RegExp(
  String.raw`(?:\bChat:\s*)?arden:session\/([^\s,);<>[\]]+)(?:(?:\s*,\s*|\s+)messages?\s+${INTERNAL_ID_LIST}|\s*\(\s*messages?\s+${INTERNAL_ID_LIST}\s*\))`,
  "giu"
)
const LEADING_MESSAGE_SUFFIX_RE = new RegExp(
  String.raw`^(?:(?:\s*,\s*|\s+)messages?\s+${INTERNAL_ID_LIST}|\s*\(\s*messages?\s+${INTERNAL_ID_LIST}\s*\))`,
  "iu"
)
const LONE_DELIVERY_ID_RE = /(?:[;,]\s*)?\b(?:arrival|post):[0-9a-f]{16,}\b/giu
const STANDALONE_ITEM_UUID_RE = new RegExp(
  String.raw`(?:(?:\bItem:\s*)|\bitem\s+)(${UUID_BODY})\b`,
  "giu"
)
const SOURCE_SESSION_WITH_SUFFIX_RE =
  /^(arden:session\/[^\s(]+?)(?:\s*\(\s*messages?\s+[^)]+\))?$/iu
const SOURCE_ARDEN_WITH_SUFFIX_RE =
  /^(arden:(?:task|work|space|automation|memory)\/[^\s(]+?)(?:\s*\([^)]*\))?$/iu
const SOURCE_ITEM_UUID_RE = new RegExp(String.raw`^item\s+(${UUID_BODY})$`, "iu")

const SKIP_ALWAYS: ReadonlySet<string> = new Set([
  "code",
  "inlineCode",
  "html",
  "definition",
  "image",
  "imageReference"
])
const LINK_NODES: ReadonlySet<string> = new Set(["link", "linkReference"])

const isArdenLinkNode = (node: Nodes): boolean =>
  node.type === "link" &&
  "url" in node &&
  typeof node.url === "string" &&
  node.url.startsWith("arden:")

const collectTextSpans = (
  markdown: string,
  options: { readonly includeLinkLabels: boolean }
): ReadonlyArray<TextSpan> => {
  const spans: Array<TextSpan> = []
  const visit = (node: Nodes, insideLink: boolean): void => {
    if (SKIP_ALWAYS.has(node.type)) return
    if (LINK_NODES.has(node.type) && !options.includeLinkLabels) return
    if (node.type === "text") {
      const start = node.position?.start.offset
      const end = node.position?.end.offset
      if (start !== undefined && end !== undefined && end > start)
        spans.push({ start, end, afterArdenLink: false })
      return
    }
    if (!("children" in node)) return
    const nextInsideLink = insideLink || LINK_NODES.has(node.type)
    let prevWasArdenLink = false
    for (const child of node.children) {
      if (child.type === "text" && !nextInsideLink && prevWasArdenLink) {
        const start = child.position?.start.offset
        const end = child.position?.end.offset
        if (start !== undefined && end !== undefined && end > start)
          spans.push({ start, end, afterArdenLink: true })
        prevWasArdenLink = false
        continue
      }
      visit(child, nextInsideLink)
      prevWasArdenLink = !nextInsideLink && isArdenLinkNode(child)
    }
  }
  visit(fromMarkdown(markdown), false)
  return spans
}

const trimCandidateEnd = (raw: string): string => {
  let candidate = raw
  while (candidate.length > 0) {
    const trimmedPunct = candidate.replace(TRAILING_PUNCT_RE, "")
    if (trimmedPunct !== candidate) {
      candidate = trimmedPunct
      continue
    }
    if (candidate.endsWith(")")) {
      let opens = 0
      let closes = 0
      for (const ch of candidate) {
        if (ch === "(") opens += 1
        else if (ch === ")") closes += 1
      }
      if (closes > opens) {
        candidate = candidate.slice(0, -1)
        continue
      }
    }
    break
  }
  return candidate
}

export const scanBareArdenRefs = (text: string): ReadonlyArray<BareArdenMatch> => {
  if (!text.includes("arden:")) return []
  const matches: Array<BareArdenMatch> = []
  BARE_ARDEN_CANDIDATE_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = BARE_ARDEN_CANDIDATE_RE.exec(text)) !== null) {
    const candidate = trimCandidateEnd(match[0])
    if (candidate.length === 0) continue
    const destination = parseAppDestinationHref(candidate)
    if (destination === null) continue
    matches.push({
      start: match.index,
      end: match.index + candidate.length,
      href: candidate,
      destination
    })
  }
  return matches
}

export const collectBareArdenRefs = (markdown: string): ReadonlyArray<BareArdenMatch> => {
  if (!markdown.includes("arden:")) return []
  const seen = new Map<string, BareArdenMatch>()
  for (const span of collectTextSpans(markdown, { includeLinkLabels: false })) {
    for (const found of scanBareArdenRefs(markdown.slice(span.start, span.end))) {
      if (!seen.has(found.href)) {
        seen.set(found.href, {
          ...found,
          start: span.start + found.start,
          end: span.start + found.end
        })
      }
    }
  }
  return [...seen.values()]
}

const applyEdits = (
  source: string,
  edits: ReadonlyArray<{ readonly start: number; readonly end: number; readonly text: string }>
): string => {
  if (edits.length === 0) return source
  const sorted = [...edits].sort((a, b) => b.start - a.start)
  let out = source
  for (const edit of sorted) out = `${out.slice(0, edit.start)}${edit.text}${out.slice(edit.end)}`
  return out
}

const formatDestinationLink = (
  destination: AppDestinationRef,
  href: string,
  resolvedTitle: string | undefined,
  preferMemoryWikilinks: boolean
): string => {
  const title = resolvedTitle?.trim()
  if (
    preferMemoryWikilinks &&
    destination.kind === APP_DESTINATION_REF_KIND.memory &&
    destination.path !== null &&
    destination.path !== undefined
  ) {
    return formatMemoryWikilink(destination.path, title)
  }
  const label =
    title !== undefined && title.length > 0 ? title : defaultDestinationLabel(destination)
  return formatMarkdownLink(label, href)
}

export const linkBareArdenRefs = (
  markdown: string,
  resolveTitle: (destination: AppDestinationRef, href: string) => string | undefined,
  options: { readonly preferMemoryWikilinks: boolean } = { preferMemoryWikilinks: false }
): string => {
  if (!markdown.includes("arden:")) return markdown
  const preferMemoryWikilinks = options.preferMemoryWikilinks
  const edits: Array<{ readonly start: number; readonly end: number; readonly text: string }> = []
  for (const span of collectTextSpans(markdown, { includeLinkLabels: false })) {
    const slice = markdown.slice(span.start, span.end)
    for (const found of scanBareArdenRefs(slice)) {
      edits.push({
        start: span.start + found.start,
        end: span.start + found.end,
        text: formatDestinationLink(
          found.destination,
          found.href,
          resolveTitle(found.destination, found.href),
          preferMemoryWikilinks
        )
      })
    }
  }
  return applyEdits(markdown, edits)
}

interface LeakedToken {
  readonly kind: string
  readonly token: string
}

const maskExternalUrls = (text: string): string =>
  text.replace(EXTERNAL_URL_RE, (whole) => " ".repeat(whole.length))

const collectLeakedTokensInSpan = (text: string, out: Array<LeakedToken>): void => {
  const masked = maskExternalUrls(text)
  const covered: Array<readonly [number, number]> = []
  const isCovered = (start: number, end: number): boolean =>
    covered.some(([s, e]) => start >= s && end <= e)
  const record = (pattern: RegExp, kind: string, checkOverlap = false): void => {
    pattern.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = pattern.exec(masked)) !== null) {
      const start = match.index
      const end = start + match[0].length
      if (checkOverlap && isCovered(start, end)) continue
      covered.push([start, end])
      out.push({ kind, token: match[0].toLowerCase() })
    }
  }
  record(ARRIVAL_ID_RE, "internal delivery id")
  record(POST_ID_RE, "internal post id")
  record(WORK_ID_RE, "legacy internal task id")
  record(MESSAGE_SUFFIX_RE, "message suffix on arden link")
  record(MESSAGE_UUID_RE, "raw message UUID", true)
  record(ITEM_UUID_RE, "raw item UUID", true)
  record(STANDALONE_UUID_RE, "raw UUID", true)
}

const collectLeakedInternalIdTokens = (markdown: string): ReadonlyArray<LeakedToken> => {
  const found: Array<LeakedToken> = []
  for (const span of collectTextSpans(markdown, { includeLinkLabels: true })) {
    collectLeakedTokensInSpan(markdown.slice(span.start, span.end), found)
  }
  return found
}

export const findLeakedArdenIds = (markdown: string): ReadonlyArray<string> => [
  ...new Set(collectLeakedInternalIdTokens(markdown).map((entry) => entry.kind))
]

export const findNewLeakedArdenIds = (
  previous: string | undefined,
  next: string
): ReadonlyArray<string> => {
  if (previous === undefined) return findLeakedArdenIds(next)
  const beforeCounts = new Map<string, number>()
  for (const entry of collectLeakedInternalIdTokens(previous)) {
    beforeCounts.set(entry.token, (beforeCounts.get(entry.token) ?? 0) + 1)
  }
  const afterCounts = new Map<string, { count: number; kind: string }>()
  for (const entry of collectLeakedInternalIdTokens(next)) {
    const existing = afterCounts.get(entry.token)
    if (existing === undefined) afterCounts.set(entry.token, { count: 1, kind: entry.kind })
    else existing.count += 1
  }
  const issues = new Set<string>()
  for (const [token, info] of afterCounts) {
    if (info.count > (beforeCounts.get(token) ?? 0)) issues.add(info.kind)
  }
  return [...issues]
}

export const findLeakedSourceRefs = (sources: ReadonlyArray<string>): ReadonlyArray<string> => {
  const issues = new Set<string>()
  for (const source of sources) {
    const masked = maskExternalUrls(source)
    if (ARRIVAL_ID_RE.test(masked)) issues.add("internal delivery id")
    ARRIVAL_ID_RE.lastIndex = 0
    if (POST_ID_RE.test(masked)) issues.add("internal post id")
    POST_ID_RE.lastIndex = 0
    if (WORK_ID_RE.test(masked)) issues.add("legacy internal task id")
    WORK_ID_RE.lastIndex = 0
    if (MESSAGE_UUID_RE.test(masked) || SOURCE_MESSAGE_SUFFIX_RE.test(masked))
      issues.add("raw message id")
    MESSAGE_UUID_RE.lastIndex = 0
    if (ITEM_UUID_RE.test(masked)) issues.add("raw item UUID")
    ITEM_UUID_RE.lastIndex = 0
    if (STANDALONE_UUID_RE.test(masked)) issues.add("raw UUID")
    STANDALONE_UUID_RE.lastIndex = 0
  }
  return [...issues]
}

export const proseLinkViolationMessage = (issues: ReadonlyArray<string>): string =>
  `Prose must not contain ${issues.join(", ")}. Cite chats, Tasks, and reports using clickable Markdown links ([Title](arden:...)) and omit internal IDs.`

export const sourceRefViolationMessage = (issues: ReadonlyArray<string>): string =>
  `Source references must not contain ${issues.join(", ")}. Pass clean arden: links, URLs, or friendly item refs from the supplied Source refs list.`

export interface LegacyTargets {
  readonly sessionRefs: ReadonlySet<string>
  readonly taskRefs: ReadonlySet<string>
  readonly spaceRefs: ReadonlySet<string>
  readonly automationRefs: ReadonlySet<string>
  readonly itemIds: ReadonlySet<string>
}

export const collectLegacyTargets = (
  markdown: string,
  sources: ReadonlyArray<string> = []
): LegacyTargets => {
  const sessionRefs = new Set<string>()
  const taskRefs = new Set<string>()
  const spaceRefs = new Set<string>()
  const automationRefs = new Set<string>()
  const itemIds = new Set<string>()

  const addDestination = (destination: AppDestinationRef | null): void => {
    if (destination === null) return
    switch (destination.kind) {
      case APP_DESTINATION_REF_KIND.session:
        sessionRefs.add(destination.session_ref)
        break
      case APP_DESTINATION_REF_KIND.task:
      case APP_DESTINATION_REF_KIND.taskFile:
        if ("task_ref" in destination) taskRefs.add(destination.task_ref)
        break
      case APP_DESTINATION_REF_KIND.space:
        if ("space_ref" in destination) spaceRefs.add(destination.space_ref)
        break
      case APP_DESTINATION_REF_KIND.automation:
        if (destination.automation_ref) automationRefs.add(destination.automation_ref)
        break
      case APP_DESTINATION_REF_KIND.home:
      case APP_DESTINATION_REF_KIND.memory:
      case APP_DESTINATION_REF_KIND.settings:
        break
    }
  }

  for (const span of collectTextSpans(markdown, { includeLinkLabels: false })) {
    const slice = markdown.slice(span.start, span.end)
    LEGACY_CHAT_WITH_MESSAGES_RE.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = LEGACY_CHAT_WITH_MESSAGES_RE.exec(slice)) !== null) {
      const rawRef = match[1]
      if (rawRef !== undefined) addDestination(parseAppDestinationHref(`arden:session/${rawRef}`))
    }
    STANDALONE_ITEM_UUID_RE.lastIndex = 0
    while ((match = STANDALONE_ITEM_UUID_RE.exec(slice)) !== null) {
      if (match[1] !== undefined) itemIds.add(match[1])
    }
    for (const bare of scanBareArdenRefs(slice)) addDestination(bare.destination)
  }

  for (const source of sources) {
    const sessionMatch = SOURCE_SESSION_WITH_SUFFIX_RE.exec(source.trim())
    if (sessionMatch?.[1] !== undefined) addDestination(parseAppDestinationHref(sessionMatch[1]))
    const ardenMatch = SOURCE_ARDEN_WITH_SUFFIX_RE.exec(source.trim())
    if (ardenMatch?.[1] !== undefined) addDestination(parseAppDestinationHref(ardenMatch[1]))
    const itemMatch = SOURCE_ITEM_UUID_RE.exec(source.trim())
    if (itemMatch?.[1] !== undefined) itemIds.add(itemMatch[1])
  }

  return { sessionRefs, taskRefs, spaceRefs, automationRefs, itemIds }
}

const stripTrailingLinkPeriod = (text: string): string =>
  text
    .replace(/\(\s*(\[[^\]]+\]\(arden:[^)]+\))\.\s*\)/gu, "($1)")
    .replace(/;\s*(\[[^\]]+\]\(arden:[^)]+\))\.\s*\)/gu, "; $1)")
    .replace(/\(\s*;\s*/gu, "(")
    .replace(/;\s*\)/gu, ")")
    .replace(/\(\s*\)/gu, "")

export const rewriteLegacyArdenProse = (
  markdown: string,
  resolveTitle: (destination: AppDestinationRef, href: string) => string | undefined,
  options: {
    readonly preferMemoryWikilinks: boolean
    readonly resolveItemLabel: ((itemId: string) => string | undefined) | null
    readonly stripUnresolvedItemIds: boolean
    readonly unwrapInlineCodeRefs: boolean
  } = {
    preferMemoryWikilinks: false,
    resolveItemLabel: null,
    stripUnresolvedItemIds: false,
    unwrapInlineCodeRefs: false
  }
): string => {
  const preferMemoryWikilinks = options.preferMemoryWikilinks
  const edits: Array<{ readonly start: number; readonly end: number; readonly text: string }> = []
  if (options.unwrapInlineCodeRefs) {
    const visitCode = (node: Nodes, insideLink: boolean): void => {
      if (node.type === "code" || node.type === "html" || node.type === "definition") return
      if (LINK_NODES.has(node.type)) return
      if (node.type === "inlineCode" && !insideLink) {
        const start = node.position?.start.offset
        const end = node.position?.end.offset
        if (start === undefined || end === undefined) return
        const value = node.value.trim()
        const dest = parseAppDestinationHref(value)
        if (
          dest !== null &&
          (dest.kind === APP_DESTINATION_REF_KIND.session ||
            dest.kind === APP_DESTINATION_REF_KIND.task ||
            dest.kind === APP_DESTINATION_REF_KIND.space)
        ) {
          const href = appDestinationHref(dest)
          edits.push({
            start,
            end,
            text: formatDestinationLink(dest, href, resolveTitle(dest, href), preferMemoryWikilinks)
          })
        }
        return
      }
      if ("children" in node) {
        for (const child of node.children) visitCode(child, insideLink)
      }
    }
    visitCode(fromMarkdown(markdown), false)
  }
  for (const span of collectTextSpans(markdown, { includeLinkLabels: false })) {
    const original = markdown.slice(span.start, span.end)
    let next = original
    if (span.afterArdenLink) {
      const stripped = next.replace(LEADING_MESSAGE_SUFFIX_RE, "")
      if (stripped !== next) next = stripped.replace(/^\.\s*\)/u, ")")
    }
    next = next.replace(LEGACY_CHAT_WITH_MESSAGES_RE, (whole, rawRef: string) => {
      const dest = parseAppDestinationHref(`arden:session/${rawRef}`)
      if (dest === null || dest.kind !== APP_DESTINATION_REF_KIND.session) return whole
      const href = appDestinationHref({ kind: "session", session_ref: dest.session_ref })
      return formatDestinationLink(dest, href, resolveTitle(dest, href), false)
    })
    if (options.resolveItemLabel !== null || options.stripUnresolvedItemIds) {
      next = next.replace(STANDALONE_ITEM_UUID_RE, (whole, uuid: string) => {
        const replacement = options.resolveItemLabel?.(uuid)?.trim()
        if (replacement !== undefined && replacement.length > 0) return replacement
        return options.stripUnresolvedItemIds ? "external item" : whole
      })
    }
    if (options.stripUnresolvedItemIds) {
      next = next.replace(LONE_DELIVERY_ID_RE, "")
    }
    if (next !== original) {
      edits.push({ start: span.start, end: span.end, text: stripTrailingLinkPeriod(next) })
    }
  }
  const afterLegacy = applyEdits(markdown, edits)
  return linkBareArdenRefs(afterLegacy, resolveTitle, { preferMemoryWikilinks })
}

export const normalizeLegacySourceRef = (
  raw: string,
  resolveItem?: (itemId: string) => string | undefined
): string | null => {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return null
  const sessionMatch = SOURCE_SESSION_WITH_SUFFIX_RE.exec(trimmed)
  if (sessionMatch?.[1] !== undefined) {
    const dest = parseAppDestinationHref(sessionMatch[1])
    if (dest !== null && dest.kind === APP_DESTINATION_REF_KIND.session) {
      return appDestinationHref({ kind: "session", session_ref: dest.session_ref })
    }
  }
  const ardenMatch = SOURCE_ARDEN_WITH_SUFFIX_RE.exec(trimmed)
  if (ardenMatch?.[1] !== undefined) {
    const dest = parseAppDestinationHref(ardenMatch[1])
    if (dest !== null) {
      if (dest.kind === APP_DESTINATION_REF_KIND.memory && dest.path) {
        return `arden:memory/${dest.path.split("/").map(safeEncodeURIComponent).join("/")}`
      }
      return appDestinationHref(dest)
    }
  }
  const itemMatch = SOURCE_ITEM_UUID_RE.exec(trimmed)
  if (itemMatch?.[1] !== undefined) {
    const resolved = resolveItem?.(itemMatch[1])?.trim()
    return resolved !== undefined && resolved.length > 0 ? resolved : null
  }
  if (findLeakedSourceRefs([trimmed]).length > 0) return null
  return trimmed
}

export const normalizeLegacySourceRefs = (
  sources: ReadonlyArray<string>,
  resolveItem?: (itemId: string) => string | undefined
): ReadonlyArray<string> => {
  const seen = new Set<string>()
  const out: Array<string> = []
  for (const raw of sources) {
    const clean = normalizeLegacySourceRef(raw, resolveItem)
    if (clean === null || seen.has(clean)) continue
    seen.add(clean)
    out.push(clean)
  }
  return out
}
