import { activeRunPages, type PageRecord, type Snapshot } from "./snapshot.js"

const DEFAULT_SEARCH_LIMIT = 8
const MAX_REGEX_LENGTH = 256
const MAX_UNBOUNDED_QUANTIFIERS = 1
const MAX_VARIABLE_QUANTIFIERS = 2
const MAX_REPEAT_BOUND = 32
const MAX_SNIPPET_LINES = 3
const MAX_SNIPPET_CHARS = 360
const MAX_SINGLE_LINE_CHARS = 150
const MAX_TERM_OCCURRENCES = 16

const ENGLISH_STOPWORDS: ReadonlySet<string> = new Set([
  "a",
  "about",
  "also",
  "an",
  "and",
  "any",
  "anything",
  "are",
  "as",
  "at",
  "be",
  "been",
  "being",
  "but",
  "by",
  "can",
  "could",
  "did",
  "do",
  "does",
  "doing",
  "done",
  "else",
  "for",
  "from",
  "get",
  "got",
  "had",
  "has",
  "have",
  "having",
  "he",
  "her",
  "here",
  "him",
  "his",
  "how",
  "if",
  "in",
  "into",
  "is",
  "it",
  "its",
  "just",
  "let",
  "make",
  "me",
  "more",
  "most",
  "my",
  "no",
  "not",
  "now",
  "of",
  "ok",
  "okay",
  "on",
  "only",
  "or",
  "other",
  "our",
  "out",
  "please",
  "pls",
  "really",
  "should",
  "so",
  "some",
  "something",
  "still",
  "such",
  "tell",
  "than",
  "thank",
  "thanks",
  "that",
  "the",
  "their",
  "them",
  "then",
  "there",
  "these",
  "they",
  "think",
  "this",
  "those",
  "to",
  "too",
  "up",
  "us",
  "very",
  "want",
  "was",
  "we",
  "well",
  "were",
  "what",
  "when",
  "where",
  "which",
  "who",
  "why",
  "will",
  "with",
  "would",
  "yes",
  "you",
  "your"
])

const INTENTIONAL_REGEX =
  /(?:\||\\(?:[dwsbDWSB])|\.\*|\.\+|\[\^?[^\]]+\]|\{\d+(?:,\d*)?\}|^\^|\$$|\([^)]*\|[^)]*\))/u
const UNSAFE_REGEX_FEATURE = /\\[1-9]|\\k<|\(\?[=!<]/u
const QUOTED_PHRASE = /"([^"]+)"/gu
const OUTER_PUNCTUATION = /^[,;:!?()"'«»]+|[,;:!?()"'«»]+$/gu
const TRAILING_DOTS = /\.+$/u
const SHORT_ALNUM = /^[\p{L}\p{N}]{1,2}$/u
const HEADING_LINE = /^#{1,6}\s+/u
const ENGLISH_WORD = /^[a-z]{5,}$/u
const ENGLISH_SUFFIX = /(?:ations|ation|ings|ing|ied|ies|ment|ness|ity|ed|es|ly|s)$/u
const NON_ASCII = /[^\x00-\x7F]/u

export interface WikiSearchOptions {
  readonly limit?: number
  readonly directory?: string
  readonly excludedPageIds?: ReadonlySet<string>
}

export interface WikiSearchMatch {
  readonly record: PageRecord
  readonly score: number
  readonly snippet: string
}

interface TermMatcher {
  readonly text: string
  readonly phrase: boolean
  readonly boundary: RegExp | undefined
  readonly wordBoundary: RegExp | undefined
  readonly stem: string | undefined
  readonly stemBoundary: RegExp | undefined
}

interface PreparedPage {
  readonly record: PageRecord
  readonly pathRaw: string
  readonly titleRaw: string
  readonly summaryRaw: string
  readonly aliasesRaw: string
  readonly bodyRaw: string
  readonly path: string
  readonly base: string
  readonly title: string
  readonly summary: string
  readonly aliases: string
  readonly body: string
  readonly headings: string
}

const preparedSnapshots = new WeakMap<Snapshot, ReadonlyArray<PreparedPage>>()

type CompiledQuery =
  | { readonly kind: "empty" }
  | { readonly kind: "regex"; readonly regex: RegExp; readonly raw: string }
  | {
      readonly kind: "terms"
      readonly exactPhrase: string | undefined
      readonly terms: ReadonlyArray<TermMatcher>
    }

const escapeRegex = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")

const normalizeText = (value: string): string =>
  NON_ASCII.test(value) ? value.normalize("NFC") : value

const normalizeLower = (value: string): string => normalizeText(value).toLowerCase()

const englishStem = (token: string): string | undefined => {
  if (!ENGLISH_WORD.test(token)) return undefined
  const stripped = token.replace(ENGLISH_SUFFIX, "")
  return stripped.length >= 4 && stripped !== token ? stripped : undefined
}

const normalizeDirectory = (directory: string | undefined): string => {
  if (directory === undefined) return ""
  return normalizeLower(directory)
    .trim()
    .replace(/^\/+|\/+$/gu, "")
}

const isSafeRegexPattern = (pattern: string): boolean => {
  if (pattern.length === 0 || pattern.length > MAX_REGEX_LENGTH) return false
  if (UNSAFE_REGEX_FEATURE.test(pattern)) return false
  const stack: Array<{ hasQuantifierOrAlt: boolean }> = []
  let inClass = false
  let unboundedCount = 0
  let variableCount = 0
  let prevWasQuantifier = false
  let unboundedPending = false
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i]
    if (inClass) {
      if (ch === "\\") {
        i += 1
        continue
      }
      if (ch === "]") inClass = false
      continue
    }
    if (unboundedPending) {
      if (ch === "?" && prevWasQuantifier) {
        prevWasQuantifier = false
        continue
      }
      if (ch === ")") {
        const frame = stack.pop()
        if (frame === undefined) return false
        const next = pattern[i + 1]
        if (next === "*" || next === "+" || next === "?" || next === "{") return false
        const parent = stack.at(-1)
        if (parent !== undefined) parent.hasQuantifierOrAlt = true
        prevWasQuantifier = false
        continue
      }
      if (ch === "|" && stack.length === 0) {
        unboundedPending = false
        unboundedCount = 0
        prevWasQuantifier = false
        continue
      }
      return false
    }
    if (ch === "\\") {
      i += 1
      prevWasQuantifier = false
      continue
    }
    if (ch === "[") {
      inClass = true
      prevWasQuantifier = false
      continue
    }
    if (ch === "(") {
      stack.push({ hasQuantifierOrAlt: false })
      prevWasQuantifier = false
      continue
    }
    if (ch === ")") {
      const frame = stack.pop()
      if (frame === undefined) return false
      const next = pattern[i + 1]
      const quantifiedGroup = next === "*" || next === "+" || next === "?" || next === "{"
      if (quantifiedGroup && frame.hasQuantifierOrAlt) return false
      const parent = stack.at(-1)
      if (parent !== undefined && (frame.hasQuantifierOrAlt || quantifiedGroup))
        parent.hasQuantifierOrAlt = true
      prevWasQuantifier = false
      continue
    }
    if (ch === "|") {
      const top = stack.at(-1)
      if (top !== undefined) top.hasQuantifierOrAlt = true
      else unboundedCount = 0
      prevWasQuantifier = false
      continue
    }
    const isQuant = ch === "*" || ch === "+" || ch === "?" || ch === "{"
    if (isQuant) {
      if (prevWasQuantifier && ch !== "?") return false
      const isLazyModifier = prevWasQuantifier && ch === "?"
      if (ch === "*" || ch === "+") {
        unboundedCount += 1
        variableCount += 1
        unboundedPending = true
      } else if (ch === "?" && !isLazyModifier) {
        variableCount += 1
      } else if (ch === "{") {
        const close = pattern.indexOf("}", i + 1)
        if (close === -1) return false
        const body = pattern.slice(i + 1, close)
        if (body.includes(",")) {
          const [minRaw = "", maxRaw = ""] = body.split(",", 2)
          const min = Number.parseInt(minRaw, 10)
          const max = maxRaw === "" ? Number.POSITIVE_INFINITY : Number.parseInt(maxRaw, 10)
          if (Number.isNaN(min) || (maxRaw !== "" && Number.isNaN(max))) return false
          if (min > MAX_REPEAT_BOUND || (Number.isFinite(max) && max > MAX_REPEAT_BOUND))
            return false
          if (maxRaw === "") {
            unboundedCount += 1
            unboundedPending = true
          }
          if (max !== min) variableCount += 1
        } else {
          const exact = Number.parseInt(body, 10)
          if (Number.isNaN(exact) || exact > MAX_REPEAT_BOUND) return false
        }
        i = close
      }
      if (unboundedCount > MAX_UNBOUNDED_QUANTIFIERS || variableCount > MAX_VARIABLE_QUANTIFIERS)
        return false
      const top = stack.at(-1)
      if (top !== undefined) top.hasQuantifierOrAlt = true
      prevWasQuantifier = true
      continue
    }
    prevWasQuantifier = false
  }
  return stack.length === 0 && !inClass
}

const tryCompileRegex = (pattern: string): RegExp | undefined => {
  if (!INTENTIONAL_REGEX.test(pattern) || !isSafeRegexPattern(pattern)) return undefined
  try {
    const probe = new RegExp(pattern, "iu")
    if (probe.test("")) return undefined
    return new RegExp(pattern, "giu")
  } catch {
    return undefined
  }
}

const STEM_SUFFIX_GROUP =
  "(?:s|es|ed|ing|ings|er|ers|ion|ions|ation|ations|ment|ments|ness|ity|ities|ly|ies|ied|y)?"

const ALNUM_WORD = /^[\p{L}\p{N}]+$/u

const makeTermMatcher = (text: string, phrase: boolean): TermMatcher => {
  const stem = phrase ? undefined : englishStem(text)
  const wordRegex =
    !phrase && ALNUM_WORD.test(text)
      ? new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegex(text)}(?![\\p{L}\\p{N}])`, "iu")
      : undefined
  return {
    text,
    phrase,
    boundary: !phrase && SHORT_ALNUM.test(text) ? wordRegex : undefined,
    wordBoundary: wordRegex,
    stem,
    stemBoundary:
      stem === undefined
        ? undefined
        : new RegExp(
            `(?<![\\p{L}\\p{N}])${escapeRegex(stem)}${STEM_SUFFIX_GROUP}(?![\\p{L}\\p{N}])`,
            "iu"
          )
  }
}

const compileQuery = (rawQuery: string): CompiledQuery => {
  const trimmed = normalizeText(rawQuery).trim()
  if (trimmed.length === 0) return { kind: "empty" }
  const regex = trimmed.includes('"') ? undefined : tryCompileRegex(trimmed)
  if (regex !== undefined) return { kind: "regex", regex, raw: trimmed }

  const phrases: Array<string> = []
  const seen = new Set<string>()
  const remainder = trimmed.replace(QUOTED_PHRASE, (_whole, inside: string) => {
    const value = inside.trim().toLowerCase()
    if (value.length > 0 && !seen.has(value)) {
      seen.add(value)
      phrases.push(value)
    }
    return " "
  })

  const rawTokens: Array<string> = []
  for (const part of remainder.split(/\s+/u)) {
    const cleaned = part.replace(OUTER_PUNCTUATION, "").replace(TRAILING_DOTS, "").toLowerCase()
    const token = cleaned.length > 0 ? cleaned : part.trim().toLowerCase()
    if (token.length === 0 || seen.has(token)) continue
    seen.add(token)
    rawTokens.push(token)
  }

  const contentTokens = rawTokens.filter(
    (token) => !ENGLISH_STOPWORDS.has(token) && (token.length >= 2 || !SHORT_ALNUM.test(token))
  )
  const chosenTokens = phrases.length > 0 || contentTokens.length > 0 ? contentTokens : rawTokens
  const terms: Array<TermMatcher> = [
    ...phrases.map((phrase) => makeTermMatcher(phrase, true)),
    ...chosenTokens.map((token) => makeTermMatcher(token, false))
  ]
  if (terms.length === 0) return { kind: "empty" }

  const exactCandidate =
    phrases.length === 0 && rawTokens.length > 1 ? trimmed.toLowerCase() : undefined
  return { kind: "terms", exactPhrase: exactCandidate, terms }
}

const matchesTermExact = (haystack: string, term: TermMatcher): boolean =>
  term.boundary !== undefined ? term.boundary.test(haystack) : haystack.includes(term.text)

const matchesTermStem = (haystack: string, term: TermMatcher): boolean =>
  term.stemBoundary !== undefined && term.stemBoundary.test(haystack)

const matchesTerm = (haystack: string, term: TermMatcher): boolean =>
  matchesTermExact(haystack, term) || matchesTermStem(haystack, term)

const countRegexSource = (haystack: string, pattern: RegExp): number => {
  const global = new RegExp(pattern.source, "giu")
  let count = 0
  while (count < MAX_TERM_OCCURRENCES && global.exec(haystack) !== null) count += 1
  return count
}

const countSubstring = (haystack: string, needle: string): number => {
  let count = 0
  let offset = 0
  while (count < MAX_TERM_OCCURRENCES) {
    const at = haystack.indexOf(needle, offset)
    if (at < 0) break
    count += 1
    offset = at + needle.length
  }
  return count
}

const countTermOccurrences = (haystack: string, term: TermMatcher): number => {
  if (term.boundary !== undefined) return countRegexSource(haystack, term.boundary)
  const exact = countSubstring(haystack, term.text)
  if (exact > 0 || term.stemBoundary === undefined) return exact
  return countRegexSource(haystack, term.stemBoundary)
}

const countRegexMatches = (text: string, regex: RegExp): number => {
  regex.lastIndex = 0
  let count = 0
  while (count < MAX_TERM_OCCURRENCES) {
    const match = regex.exec(text)
    if (match === null) break
    count += 1
    if (match[0].length === 0) regex.lastIndex += 1
  }
  return count
}

const firstMatchIndex = (lowerLine: string, query: CompiledQuery): number => {
  if (query.kind === "regex") {
    query.regex.lastIndex = 0
    const match = query.regex.exec(lowerLine)
    return match === null ? -1 : match.index
  }
  if (query.kind !== "terms") return -1
  if (query.exactPhrase !== undefined) {
    const at = lowerLine.indexOf(query.exactPhrase)
    if (at >= 0) return at
  }
  let earliest = Number.POSITIVE_INFINITY
  for (const term of query.terms) {
    const exactAt =
      term.boundary !== undefined
        ? (term.boundary.exec(lowerLine)?.index ?? -1)
        : lowerLine.indexOf(term.text)
    let at = exactAt
    if (at < 0 && term.stemBoundary !== undefined) {
      at = term.stemBoundary.exec(lowerLine)?.index ?? -1
    }
    if (at >= 0 && at < earliest) earliest = at
  }
  return Number.isFinite(earliest) ? earliest : -1
}

const trimLineAround = (line: string, at: number, budget: number): string => {
  const collapsed = line.trim().replace(/\s+/gu, " ")
  if (collapsed.length <= budget) return collapsed
  const focus = at < 0 ? 0 : Math.min(at, collapsed.length)
  const start = Math.max(0, focus - Math.floor(budget / 3))
  const end = Math.min(collapsed.length, start + budget)
  return `${start === 0 ? "" : "…"}${collapsed.slice(start, end)}${end === collapsed.length ? "" : "…"}`
}

const buildLineSnippet = (body: string, query: CompiledQuery): string => {
  const lines = normalizeText(body).split(/\r?\n/u)
  const scored: Array<{
    readonly lineNo: number
    readonly raw: string
    readonly lower: string
    readonly rank: number
  }> = []
  let firstNonEmpty: { readonly lineNo: number; readonly raw: string } | undefined

  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i] ?? ""
    const trimmed = raw.trim()
    if (trimmed.length === 0) continue
    if (firstNonEmpty === undefined) firstNonEmpty = { lineNo: i + 1, raw: trimmed }
    const lower = trimmed.toLowerCase()
    if (query.kind === "regex") {
      const hits = countRegexMatches(trimmed, query.regex)
      if (hits > 0) scored.push({ lineNo: i + 1, raw: trimmed, lower, rank: hits })
    } else if (query.kind === "terms") {
      let matched = 0
      for (const term of query.terms) {
        if (matchesTerm(lower, term)) matched += 1
      }
      if (matched > 0) {
        const exactBonus =
          query.exactPhrase !== undefined && lower.includes(query.exactPhrase) ? 10 : 0
        scored.push({ lineNo: i + 1, raw: trimmed, lower, rank: matched + exactBonus })
      }
    }
  }

  if (scored.length === 0) {
    if (firstNonEmpty === undefined) return ""
    return `L${firstNonEmpty.lineNo}: ${trimLineAround(firstNonEmpty.raw, 0, MAX_SINGLE_LINE_CHARS)}`
  }

  const chosen = scored
    .sort((left, right) => right.rank - left.rank || left.lineNo - right.lineNo)
    .slice(0, MAX_SNIPPET_LINES)
    .sort((left, right) => left.lineNo - right.lineNo)

  const parts: Array<string> = []
  let used = 0
  for (const entry of chosen) {
    const remaining = MAX_SNIPPET_CHARS - used - (parts.length === 0 ? 0 : 3)
    if (remaining < 24) break
    const prefix = `L${entry.lineNo}: `
    const lineBudget = Math.min(MAX_SINGLE_LINE_CHARS, remaining - prefix.length)
    if (lineBudget < 12) break
    const collapsed = entry.raw.replace(/\s+/gu, " ")
    const at = firstMatchIndex(collapsed.toLowerCase(), query)
    const piece = `${prefix}${trimLineAround(collapsed, at, lineBudget)}`
    parts.push(piece)
    used += piece.length + (parts.length === 1 ? 0 : 3)
  }
  return parts.join(" | ")
}

const basenameOf = (normalizedPath: string): string => {
  const slash = normalizedPath.lastIndexOf("/")
  const name = slash < 0 ? normalizedPath : normalizedPath.slice(slash + 1)
  return name.endsWith(".md") ? name.slice(0, -3) : name
}

const headingTextOf = (normalizedBody: string): string =>
  normalizedBody
    .split(/\r?\n/u)
    .filter((line) => HEADING_LINE.test(line))
    .join("\n")

const preparedPagesOf = (snapshot: Snapshot): ReadonlyArray<PreparedPage> => {
  const cached = preparedSnapshots.get(snapshot)
  if (cached !== undefined) return cached
  const prepared = activeRunPages(snapshot.pages).map((record): PreparedPage => {
    const pathRaw = normalizeText(record.resource.path)
    const titleRaw = normalizeText(record.page.title)
    const rawSummary = record.page.metadata["summary"]
    const summaryRaw = typeof rawSummary === "string" ? normalizeText(rawSummary) : ""
    const aliasesRaw = record.page.aliases.map(normalizeText).join("\n")
    const bodyRaw = normalizeText(record.page.body)
    const path = pathRaw.toLowerCase()
    const body = bodyRaw.toLowerCase()
    return {
      record,
      pathRaw,
      titleRaw,
      summaryRaw,
      aliasesRaw,
      bodyRaw,
      path,
      base: basenameOf(path),
      title: titleRaw.toLowerCase(),
      summary: summaryRaw.toLowerCase(),
      aliases: aliasesRaw.toLowerCase(),
      body,
      headings: headingTextOf(body)
    }
  })
  preparedSnapshots.set(snapshot, prepared)
  return prepared
}

const scoreRegexPage = (page: PreparedPage, regex: RegExp): number => {
  const titleHits = countRegexMatches(page.titleRaw, regex)
  const pathHits = countRegexMatches(page.pathRaw, regex)
  const summaryHits = page.summaryRaw.length > 0 ? countRegexMatches(page.summaryRaw, regex) : 0
  const aliasHits = page.aliasesRaw.length > 0 ? countRegexMatches(page.aliasesRaw, regex) : 0
  const bodyHits = countRegexMatches(page.bodyRaw, regex)
  if (titleHits === 0 && pathHits === 0 && summaryHits === 0 && aliasHits === 0 && bodyHits === 0)
    return 0
  const headingHits =
    bodyHits > 0 && page.headings.length > 0 ? countRegexMatches(page.headings, regex) : 0
  return (
    titleHits * 25 +
    pathHits * 20 +
    aliasHits * 20 +
    summaryHits * 15 +
    headingHits * 12 +
    (bodyHits > 0 ? 4 + Math.min(6, Math.log2(1 + bodyHits) * 2) : 0)
  )
}

interface TermEvaluation {
  readonly record: PageRecord
  readonly matchedTerms: number
  readonly wordExactTerms: number
  readonly exactTerms: number
  readonly allPhrasesMatched: boolean
  readonly score: number
}

const matchesWordExact = (haystack: string, term: TermMatcher): boolean =>
  term.wordBoundary !== undefined
    ? term.wordBoundary.test(haystack)
    : matchesTermExact(haystack, term)

const evaluateTermsPage = (
  page: PreparedPage,
  query: Extract<CompiledQuery, { readonly kind: "terms" }>
): TermEvaluation | undefined => {
  const { path, base, title, summary, aliases, body, headings } = page

  let matchedTerms = 0
  let wordExactTerms = 0
  let exactTerms = 0
  let allPhrasesMatched = true
  let rawScore = 0

  for (const term of query.terms) {
    const exactTitle = matchesTermExact(title, term)
    const exactBase = matchesTermExact(base, term)
    const exactPath = exactBase || matchesTermExact(path, term)
    const exactSummary = summary.length > 0 && matchesTermExact(summary, term)
    const exactAliases = aliases.length > 0 && matchesTermExact(aliases, term)
    const exactBody =
      term.boundary !== undefined
        ? countTermOccurrences(body, term)
        : countSubstring(body, term.text)

    if (exactTitle || exactPath || exactSummary || exactAliases || exactBody > 0) {
      matchedTerms += 1
      exactTerms += 1
      if (
        (exactTitle && matchesWordExact(title, term)) ||
        (exactPath && matchesWordExact(path, term)) ||
        (exactSummary && matchesWordExact(summary, term)) ||
        (exactAliases && matchesWordExact(aliases, term)) ||
        (exactBody > 0 && matchesWordExact(body, term))
      ) {
        wordExactTerms += 1
      }
      if (exactTitle) rawScore += 25
      if (exactBase) rawScore += 22
      else if (exactPath) rawScore += 14
      if (exactAliases) rawScore += 20
      if (exactSummary) rawScore += 15
      if (exactBody > 0) {
        if (headings.length > 0 && matchesTermExact(headings, term)) rawScore += 12
        rawScore += 4 + Math.min(6, Math.log2(1 + exactBody) * 2)
      }
      continue
    }

    if (term.stemBoundary !== undefined) {
      const stemTitle = matchesTermStem(title, term)
      const stemBase = matchesTermStem(base, term)
      const stemPath = stemBase || matchesTermStem(path, term)
      const stemSummary = summary.length > 0 && matchesTermStem(summary, term)
      const stemAliases = aliases.length > 0 && matchesTermStem(aliases, term)
      const stemBody = countRegexSource(body, term.stemBoundary)
      if (stemTitle || stemPath || stemSummary || stemAliases || stemBody > 0) {
        matchedTerms += 1
        let stemScore = 0
        if (stemTitle) stemScore += 25
        if (stemBase) stemScore += 22
        else if (stemPath) stemScore += 14
        if (stemAliases) stemScore += 20
        if (stemSummary) stemScore += 15
        if (stemBody > 0) {
          if (headings.length > 0 && matchesTermStem(headings, term)) stemScore += 12
          stemScore += 4 + Math.min(6, Math.log2(1 + stemBody) * 2)
        }
        rawScore += stemScore * 0.45
        continue
      }
    }

    if (term.phrase) allPhrasesMatched = false
  }

  if (matchedTerms === 0) return undefined

  if (query.exactPhrase !== undefined) {
    if (
      title.includes(query.exactPhrase) ||
      path.includes(query.exactPhrase) ||
      summary.includes(query.exactPhrase) ||
      aliases.includes(query.exactPhrase)
    )
      rawScore += 100
    else if (body.includes(query.exactPhrase)) {
      rawScore += headings.includes(query.exactPhrase) ? 50 : 30
    }
  }

  if (query.terms.length >= 2 && matchedTerms >= 2) {
    for (let i = 0; i < query.terms.length - 1; i += 1) {
      const left = query.terms[i]
      const right = query.terms[i + 1]
      if (left === undefined || right === undefined) continue
      const bigram = `${left.text} ${right.text}`
      if (title.includes(bigram) || body.includes(bigram)) rawScore += 15
    }
  }

  const coverage = matchedTerms / query.terms.length
  const titleFocus =
    title.length > 0 && matchedTerms === query.terms.length ? Math.min(8, 80 / title.length) : 0
  return {
    record: page.record,
    matchedTerms,
    wordExactTerms,
    exactTerms,
    allPhrasesMatched,
    score: rawScore * coverage * coverage + titleFocus
  }
}

export const searchWikiPages = (
  snapshot: Snapshot,
  rawQuery: string,
  options: WikiSearchOptions = {}
): ReadonlyArray<WikiSearchMatch> => {
  const query = compileQuery(rawQuery)
  if (query.kind === "empty") return []
  const limit = options.limit ?? DEFAULT_SEARCH_LIMIT
  if (limit <= 0) return []
  const directory = normalizeDirectory(options.directory)
  const excluded = options.excludedPageIds
  const pages = preparedPagesOf(snapshot).filter(
    (page) =>
      !(excluded?.has(page.record.page.pageId) ?? false) &&
      (directory === "" || page.path === directory || page.path.startsWith(`${directory}/`))
  )
  if (pages.length === 0) return []

  if (query.kind === "regex") {
    return pages
      .flatMap((page) => {
        const score = scoreRegexPage(page, query.regex)
        return score > 0 ? [{ record: page.record, score }] : []
      })
      .sort(
        (left, right) =>
          right.score - left.score ||
          left.record.resource.path.localeCompare(right.record.resource.path)
      )
      .slice(0, limit)
      .map(({ record, score }) => ({
        record,
        score,
        snippet: buildLineSnippet(record.page.body, query)
      }))
  }

  const evaluated = pages.flatMap((page) => {
    const result = evaluateTermsPage(page, query)
    return result === undefined ? [] : [result]
  })
  if (evaluated.length === 0) return []

  const exactMatches = evaluated.filter((entry) => entry.matchedTerms === query.terms.length)
  const minPartial =
    query.terms.length >= 4 ? Math.max(3, Math.ceil(query.terms.length * 0.6)) : query.terms.length
  const pool =
    exactMatches.length > 0
      ? exactMatches
      : evaluated.filter((entry) => entry.allPhrasesMatched && entry.matchedTerms >= minPartial)

  return pool
    .sort(
      (left, right) =>
        right.matchedTerms - left.matchedTerms ||
        right.wordExactTerms - left.wordExactTerms ||
        right.exactTerms - left.exactTerms ||
        right.score - left.score ||
        left.record.resource.path.localeCompare(right.record.resource.path)
    )
    .slice(0, limit)
    .map(({ record, score }) => ({
      record,
      score,
      snippet: buildLineSnippet(record.page.body, query)
    }))
}
