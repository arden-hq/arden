const INDEX_WORD = /[\p{L}\p{N}]+/gu
const SAFE_FTS_WORD = /^[\p{L}\p{N}_]+$/u
const SYMBOL_IDENTITY = /[+#$@%&]/u
const SYMBOL_WRAP_PUNCT = /^[([{'"«]+|[,.;:!?)\]}'"»]+$/gu
const ASCII_LETTERS = /^[a-z]+$/u
const QUERY_STOPWORDS = new Set([
  "about",
  "after",
  "again",
  "been",
  "before",
  "being",
  "between",
  "could",
  "does",
  "from",
  "have",
  "into",
  "more",
  "most",
  "over",
  "same",
  "should",
  "some",
  "such",
  "than",
  "that",
  "their",
  "them",
  "then",
  "there",
  "these",
  "they",
  "this",
  "those",
  "through",
  "under",
  "very",
  "what",
  "when",
  "where",
  "which",
  "while",
  "with",
  "would",
  "your"
])

export const escapeFtsPhrase = (value: string): string => `"${value.replaceAll('"', '""')}"`

const foldAccents = (text: string): string =>
  text
    .split("")
    .map((unit) => {
      const base = unit.normalize("NFD").replace(/\p{M}/gu, "")
      return base.length === 1 ? base : unit
    })
    .join("")

const stripDoubledConsonant = (stem: string): string => {
  if (stem.length < 4) return stem
  const last = stem.charAt(stem.length - 1)
  const prev = stem.charAt(stem.length - 2)
  if (last === prev && !"aeioulsz".includes(last)) return stem.slice(0, -1)
  return stem
}

const stemEnglishToken = (raw: string): string => {
  const word = raw.toLowerCase()
  if (word.length < 4 || !ASCII_LETTERS.test(word)) return word
  if (word.endsWith("ies") && word.length >= 6) return word.slice(0, -3)
  if (word.endsWith("ation") && word.length >= 9) return word.slice(0, -5)
  if (word.endsWith("ment") && word.length >= 8) return word.slice(0, -4)
  if (word.endsWith("ness") && word.length >= 8) return word.slice(0, -4)
  if (word.endsWith("able") && word.length >= 8) return word.slice(0, -4)
  if (word.endsWith("ible") && word.length >= 8) return word.slice(0, -4)
  if (word.endsWith("ing") && word.length >= 6) return stripDoubledConsonant(word.slice(0, -3))
  if (word.endsWith("ed") && word.length >= 5) return stripDoubledConsonant(word.slice(0, -2))
  if (
    (word.endsWith("ches") ||
      word.endsWith("shes") ||
      word.endsWith("xes") ||
      word.endsWith("zes") ||
      word.endsWith("ses") ||
      word.endsWith("oes")) &&
    word.length >= 5
  )
    return word.slice(0, -2)
  if (
    word.endsWith("s") &&
    !word.endsWith("ss") &&
    !word.endsWith("us") &&
    !word.endsWith("is") &&
    word.length >= 4
  )
    return word.slice(0, -1)
  return word
}

export interface CompiledTranscriptQuery {
  readonly fts: string | undefined
  readonly stemmedFts: string | undefined
  readonly relaxedFts: string | undefined
  readonly coverageTerms: ReadonlyArray<string>
  readonly symbolTokens: ReadonlyArray<string>
  readonly hasBooleanOp: boolean
}

type QueryPiece =
  | { readonly kind: "op"; readonly value: "AND" | "OR" | "NOT" }
  | {
      readonly kind: "term"
      readonly fts: string
      readonly words: ReadonlyArray<string>
      readonly prefix: boolean
      readonly quoted: boolean
    }

const tokenizeTranscriptQuery = (
  raw: string
): { readonly pieces: ReadonlyArray<QueryPiece>; readonly symbolTokens: ReadonlyArray<string> } => {
  const pieces: Array<QueryPiece> = []
  const symbols = new Set<string>()
  const matcher = /"((?:[^"]|"")*)"(\*?)|(\S+)/gu
  for (const match of raw.matchAll(matcher)) {
    const [, quoted, quotedStar, bare] = match
    if (quoted !== undefined) {
      const inner = quoted.replaceAll('""', '"').trim()
      const words = [...inner.matchAll(INDEX_WORD)].map(([w]) => w)
      if (words.length === 0) continue
      const symbolCandidate = inner.replace(SYMBOL_WRAP_PUNCT, "")
      if (symbolCandidate.length > 0 && SYMBOL_IDENTITY.test(symbolCandidate))
        symbols.add(symbolCandidate.toLowerCase())
      const prefix = quotedStar === "*"
      const escaped = escapeFtsPhrase(inner)
      pieces.push({
        kind: "term",
        fts: prefix ? `${escaped}*` : escaped,
        words,
        prefix,
        quoted: true
      })
      continue
    }
    if (bare === undefined) continue
    const cleaned = bare.replaceAll('"', "")
    if (cleaned.length === 0) continue
    if (cleaned === "AND" || cleaned === "OR" || cleaned === "NOT") {
      pieces.push({ kind: "op", value: cleaned })
      continue
    }
    if (cleaned === "NEAR") {
      pieces.push({
        kind: "term",
        fts: escapeFtsPhrase(cleaned),
        words: [cleaned],
        prefix: false,
        quoted: true
      })
      continue
    }
    const prefix = cleaned.endsWith("*") && cleaned.length > 1
    const core = prefix ? cleaned.slice(0, -1) : cleaned
    const words = [...core.matchAll(INDEX_WORD)].map(([w]) => w)
    if (words.length === 0) continue
    const symbolCandidate = core.replace(SYMBOL_WRAP_PUNCT, "")
    if (symbolCandidate.length > 0 && SYMBOL_IDENTITY.test(symbolCandidate))
      symbols.add(symbolCandidate.toLowerCase())
    const expr = SAFE_FTS_WORD.test(core) ? core : escapeFtsPhrase(core)
    pieces.push({
      kind: "term",
      fts: prefix ? `${expr}*` : expr,
      words,
      prefix,
      quoted: false
    })
  }
  return { pieces, symbolTokens: [...symbols] }
}

export const compileTranscriptFtsQuery = (raw: string): CompiledTranscriptQuery => {
  const { pieces, symbolTokens } = tokenizeTranscriptQuery(raw.trim())
  const normalized: Array<QueryPiece> = []
  for (const piece of pieces) {
    if (piece.kind === "op") {
      const prev = normalized.at(-1)
      if (prev === undefined || prev.kind === "op") continue
      normalized.push(piece)
      continue
    }
    normalized.push(piece)
  }
  while (normalized.at(-1)?.kind === "op") normalized.pop()

  const fts =
    normalized.length === 0
      ? undefined
      : normalized.map((piece) => (piece.kind === "op" ? piece.value : piece.fts)).join(" ")
  const hasBooleanOp = normalized.some(
    (piece) => piece.kind === "op" && (piece.value === "OR" || piece.value === "NOT")
  )
  const termWords: Array<string> = []
  const stemmedParts: Array<string> = []
  let hasStemChange = false
  for (const piece of normalized) {
    if (piece.kind !== "term") continue
    if (piece.quoted) {
      for (const word of piece.words) termWords.push(word.toLowerCase())
      stemmedParts.push(piece.fts)
      continue
    }
    for (const word of piece.words) {
      const lower = word.toLowerCase()
      termWords.push(lower)
      const stem = stemEnglishToken(lower)
      if (stem !== lower && stem.length >= 3) {
        hasStemChange = true
        stemmedParts.push(`${stem}*`)
      } else {
        const expr = SAFE_FTS_WORD.test(word) ? word : escapeFtsPhrase(word)
        stemmedParts.push(piece.prefix ? `${expr}*` : expr)
      }
    }
  }
  const uniqueContentTerms = [
    ...new Set(termWords.filter((word) => word.length >= 3 && !QUERY_STOPWORDS.has(word)))
  ]
  const hasQuotedPhrase = normalized.some((piece) => piece.kind === "term" && piece.quoted)
  const stemmedFts =
    !hasBooleanOp && hasStemChange && stemmedParts.length > 0 ? stemmedParts.join(" ") : undefined
  const relaxedFts =
    !hasBooleanOp && !hasQuotedPhrase && termWords.length >= 4 && uniqueContentTerms.length >= 3
      ? uniqueContentTerms
          .map((word) => {
            const stem = stemEnglishToken(word)
            return stem.length >= 3 ? `${stem}*` : word
          })
          .join(" OR ")
      : undefined

  return {
    fts,
    stemmedFts,
    relaxedFts,
    coverageTerms: uniqueContentTerms.map((word) => {
      const stem = stemEnglishToken(word)
      return stem.length >= 3 ? stem : word
    }),
    symbolTokens: hasBooleanOp ? [] : symbolTokens,
    hasBooleanOp
  }
}

export const matchesSymbolTokens = (
  text: string | null,
  symbolTokens: ReadonlyArray<string>
): boolean => {
  if (symbolTokens.length === 0) return true
  const lower = (text ?? "").toLowerCase()
  return symbolTokens.every((token) => lower.includes(token))
}

export const coverageScore = (text: string | null, stems: ReadonlyArray<string>): number => {
  if (text === null || stems.length === 0) return 0
  const words = [...foldAccents(text).toLowerCase().matchAll(INDEX_WORD)].map(([w]) => w)
  let matched = 0
  for (const stem of stems) {
    if (words.some((word) => word.startsWith(stem))) matched += 1
  }
  return matched
}
