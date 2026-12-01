const FENCE_RE = /^\s{0,3}(?:`{3,}|~{3,})/
const PROTECTED_SEGMENT_RE = /`+[^`\n]*`+|\[(?:\\.|[^\]\\\n])*\]\([^)\n]+\)/gu
const BARE_ARDEN_REF_RE =
  /(?<![A-Za-z0-9_/:.-])arden:(session|task|space|automation|memory)\/([^\s<>)\]]+)/gu
const TRAILING_PUNCTUATION_RE = /[.,;:!?]+$/u

const ARRIVAL_ID_RE = /\barrival:[0-9a-f]{16,}\b/iu
const MESSAGE_UUID_RE =
  /\bmessages?\s+[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/iu
const ITEM_UUID_RE = /\bitem\s+[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/iu
const REF_MESSAGE_SUFFIX_RE =
  /\barden:(?:session|task|space|automation|memory)\/[^\s)\],;]+\s*\(\s*messages?\s+[^)]+\)/iu

const DAILY_CHAT_WITH_MESSAGES_RE =
  /(?:\bChat:\s*)?arden:session\/([a-z0-9][a-z0-9-]*~[a-z0-9]{5,12})(?:\s*,\s*messages?\s+(?:(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|arrival:[0-9a-f]{16,})(?:(?:\s*,\s*(?:and\s+)?|\s+and\s+)(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|arrival:[0-9a-f]{16,}))*)|\s*\(\s*messages?\s+(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|arrival:[0-9a-f]{16,})\s*\))/giu

const SOURCE_MESSAGE_SUFFIX_RE = /\(\s*messages?\s+[^)]+\)/iu

type ArdenRefKind = "session" | "task" | "space" | "automation" | "memory"

export interface BareArdenRef {
  readonly kind: ArdenRefKind
  readonly target: string
  readonly href: string
}

const DEFAULT_LABELS: Readonly<Record<ArdenRefKind, string>> = {
  session: "Chat",
  task: "Task",
  space: "Space",
  automation: "Automation",
  memory: "Memory"
}

const escapeMarkdownLabel = (label: string): string =>
  label.replace(/\s+/gu, " ").trim().replace(/\[/gu, "(").replace(/\]/gu, ")")

const memoryStem = (target: string): string => {
  const leaf = decodeURIComponent(target).split("/").at(-1) ?? target
  const stem = leaf.replace(/\.md$/iu, "").replace(/[-_]+/gu, " ").trim()
  return stem.length > 0 ? stem : DEFAULT_LABELS.memory
}

const fallbackLabel = (kind: ArdenRefKind, target: string): string =>
  kind === "memory" ? memoryStem(target) : DEFAULT_LABELS[kind]

const transformLineProse = (line: string, transform: (prose: string) => string): string => {
  let out = ""
  let cursor = 0
  PROTECTED_SEGMENT_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = PROTECTED_SEGMENT_RE.exec(line)) !== null) {
    if (match.index > cursor) out += transform(line.slice(cursor, match.index))
    out += match[0]
    cursor = match.index + match[0].length
  }
  return out + transform(line.slice(cursor))
}

const transformMarkdownProse = (markdown: string, transform: (prose: string) => string): string => {
  let fenced = false
  return markdown
    .split("\n")
    .map((line) => {
      if (FENCE_RE.test(line)) {
        fenced = !fenced
        return line
      }
      return fenced ? line : transformLineProse(line, transform)
    })
    .join("\n")
}

export const collectBareArdenRefs = (markdown: string): ReadonlyArray<BareArdenRef> => {
  const found = new Map<string, BareArdenRef>()
  transformMarkdownProse(markdown, (prose) => {
    BARE_ARDEN_REF_RE.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = BARE_ARDEN_REF_RE.exec(prose)) !== null) {
      const kind = match[1] as ArdenRefKind | undefined
      const rawTarget = match[2]
      if (kind === undefined || rawTarget === undefined) continue
      const target = rawTarget.replace(TRAILING_PUNCTUATION_RE, "")
      if (target.length === 0) continue
      const href = `arden:${kind}/${target}`
      if (!found.has(href)) found.set(href, { kind, target, href })
    }
    return prose
  })
  return [...found.values()]
}

export const linkBareArdenRefs = (
  markdown: string,
  resolveTitle: (ref: BareArdenRef) => string | undefined
): string =>
  transformMarkdownProse(markdown, (prose) =>
    prose.replace(BARE_ARDEN_REF_RE, (whole: string, rawKind: string, rawTarget: string) => {
      const kind = rawKind as ArdenRefKind
      const trailing = TRAILING_PUNCTUATION_RE.exec(rawTarget)?.[0] ?? ""
      const target = trailing.length > 0 ? rawTarget.slice(0, -trailing.length) : rawTarget
      if (target.length === 0) return whole
      const href = `arden:${kind}/${target}`
      const resolved = resolveTitle({ kind, target, href })?.trim()
      const label = escapeMarkdownLabel(
        resolved !== undefined && resolved.length > 0 ? resolved : fallbackLabel(kind, target)
      )
      return `[${label}](${href})${trailing}`
    })
  )

export const findLeakedArdenIds = (markdown: string): ReadonlyArray<string> => {
  const issues = new Set<string>()
  transformMarkdownProse(markdown, (prose) => {
    if (ARRIVAL_ID_RE.test(prose)) issues.add("internal delivery id")
    if (MESSAGE_UUID_RE.test(prose)) issues.add("raw message UUID")
    if (ITEM_UUID_RE.test(prose)) issues.add("raw item UUID")
    if (REF_MESSAGE_SUFFIX_RE.test(prose)) issues.add("message suffix on arden link")
    return prose
  })
  return [...issues]
}

export const findLeakedSourceRefs = (sources: ReadonlyArray<string>): ReadonlyArray<string> => {
  const issues = new Set<string>()
  for (const source of sources) {
    if (ARRIVAL_ID_RE.test(source)) issues.add("internal delivery id")
    if (MESSAGE_UUID_RE.test(source) || SOURCE_MESSAGE_SUFFIX_RE.test(source))
      issues.add("raw message id")
    if (ITEM_UUID_RE.test(source)) issues.add("raw item UUID")
  }
  return [...issues]
}

export const proseLinkViolationMessage = (issues: ReadonlyArray<string>): string =>
  `Prose must not contain ${issues.join(", ")}. Cite chats, Tasks, and reports using clickable Markdown links ([Title](arden:...)) and omit internal IDs.`

export const sourceRefViolationMessage = (issues: ReadonlyArray<string>): string =>
  `Source references must not contain ${issues.join(", ")}. Pass clean arden: links, URLs, or friendly item refs from the supplied Source refs list.`

export const collectDailySessionRefs = (markdown: string): ReadonlySet<string> => {
  const refs = new Set<string>()
  transformMarkdownProse(markdown, (prose) => {
    DAILY_CHAT_WITH_MESSAGES_RE.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = DAILY_CHAT_WITH_MESSAGES_RE.exec(prose)) !== null) {
      if (match[1] !== undefined) refs.add(match[1])
    }
    return prose
  })
  for (const ref of collectBareArdenRefs(markdown)) {
    if (ref.kind === "session") refs.add(decodeURIComponent(ref.target))
  }
  return refs
}

export const rewriteDailyCitations = (
  markdown: string,
  titleForSession: (publicRef: string) => string | undefined
): string => {
  const linkSession = (publicRef: string): string => {
    const title = titleForSession(publicRef)?.trim()
    const label = escapeMarkdownLabel(
      title !== undefined && title.length > 0 ? title : DEFAULT_LABELS.session
    )
    return `[${label}](arden:session/${encodeURIComponent(publicRef)})`
  }
  const withoutMessageLists = transformMarkdownProse(markdown, (prose) =>
    prose
      .replace(DAILY_CHAT_WITH_MESSAGES_RE, (_whole: string, publicRef: string) =>
        linkSession(publicRef)
      )
      .replace(/\(\s*(\[[^\]]+\]\(arden:[^)]+\))\.\s*\)/gu, "($1)")
      .replace(/;\s*(\[[^\]]+\]\(arden:[^)]+\))\.\s*\)/gu, "; $1)")
  )
  return linkBareArdenRefs(withoutMessageLists, (ref) =>
    ref.kind === "session" ? titleForSession(decodeURIComponent(ref.target)) : undefined
  )
}
