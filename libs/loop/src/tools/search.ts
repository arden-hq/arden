import type { ToolDeclaration } from "../contracts/index.js"

export interface ToolSearchCatalogEntry {
  readonly name: string
  readonly description: string
  readonly parameters: ToolDeclaration["parameters"]
  readonly group?: string
}

const DEFAULT_LIMIT = 8
const MAX_LIMIT = 20

const clampLimit = (limit: number | undefined): number =>
  limit === undefined || Number.isNaN(limit)
    ? DEFAULT_LIMIT
    : Math.min(Math.max(1, Math.trunc(limit)), MAX_LIMIT)

const parseSelectNames = (trimmed: string): ReadonlyArray<string> => [
  ...new Set(
    trimmed
      .slice(7)
      .split(",")
      .map((n) => n.trim())
      .filter(Boolean)
  )
]

const stem = (word: string): string => {
  if (word.length > 4 && word.endsWith("ies")) return `${word.slice(0, -3)}y`
  if (word.length > 4 && word.endsWith("ing")) return word.slice(0, -3)
  if (word.length > 3 && word.endsWith("s") && !word.endsWith("ss")) return word.slice(0, -1)
  return word
}

const splitIdentifiers = (text: string): string =>
  text.replace(/([a-z0-9])([A-Z])/gu, "$1 $2").replace(/([A-Z]+)([A-Z][a-z])/gu, "$1 $2")

const tokenize = (text: string): ReadonlyArray<string> =>
  (
    splitIdentifiers(text)
      .toLowerCase()
      .match(/[a-z0-9]+/gu) ?? []
  )
    .filter((w) => w.length > 1)
    .map(stem)

const schemaText = (schema: unknown): string => {
  if (typeof schema !== "object" || schema === null) return ""
  if (Array.isArray(schema)) return schema.map(schemaText).join(" ")
  return Object.entries(schema)
    .map(([key, value]) => {
      if (key === "description" && typeof value === "string") return value
      if (key === "properties" && typeof value === "object" && value !== null) {
        return Object.entries(value)
          .map(([prop, nested]) => `${prop} ${schemaText(nested)}`)
          .join(" ")
      }
      return typeof value === "object" ? schemaText(value) : ""
    })
    .join(" ")
}

const rankBm25 = (
  words: ReadonlyArray<string>,
  catalog: ReadonlyArray<ToolSearchCatalogEntry>
): ReadonlyArray<string> => {
  const docs = catalog.map((doc) => {
    const named = tokenize(`${doc.name} ${doc.group ?? ""}`)
    return {
      name: doc.name,
      terms: [
        ...named,
        ...named,
        ...named,
        ...tokenize(doc.description),
        ...tokenize(schemaText(doc.parameters))
      ]
    }
  })
  const freq = new Map<string, number>()
  for (const doc of docs) {
    for (const term of new Set(doc.terms)) freq.set(term, (freq.get(term) ?? 0) + 1)
  }
  const qTerms = [...new Set(words.flatMap(tokenize))].filter((t) => freq.has(t))
  if (qTerms.length === 0) return []
  const avgLen = docs.reduce((sum, d) => sum + d.terms.length, 0) / Math.max(1, docs.length)
  return docs
    .flatMap((doc) => {
      const counts = new Map<string, number>()
      for (const term of doc.terms) counts.set(term, (counts.get(term) ?? 0) + 1)
      const present = qTerms.filter((t) => counts.has(t))
      if (present.length === 0) return []
      const score = present.reduce((sum, t) => {
        const c = counts.get(t) ?? 0
        const df = freq.get(t) ?? 0
        const idf = Math.log(1 + (docs.length - df + 0.5) / (df + 0.5))
        return sum + (idf * c * 2.2) / (c + 1.2 * (0.25 + (0.75 * doc.terms.length) / avgLen))
      }, 0)
      return [{ name: doc.name, score }]
    })
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
    .map((d) => d.name)
}

const rankTools = (
  query: string,
  catalog: ReadonlyArray<ToolSearchCatalogEntry>
): ReadonlyArray<string> => {
  const trimmed = query.trim()
  const exact: string[] = []
  const group: string[] = []
  const rest: string[] = []
  for (const word of trimmed.split(/[\s,;]+/u).filter(Boolean)) {
    const lower = word.toLowerCase()
    const match = catalog.find((d) => d.name.toLowerCase() === lower)
    if (match !== undefined) {
      exact.push(match.name)
      continue
    }
    const inGroup = catalog
      .filter((d) => d.group?.toLowerCase() === lower)
      .map((d) => d.name)
      .sort()
    if (inGroup.length > 0) group.push(...inGroup)
    else rest.push(word)
  }
  const groupSet = new Set(group)
  const ranked = rest.length === 0 ? [] : rankBm25(rest, catalog)
  return [
    ...exact,
    ...ranked.filter((n) => groupSet.has(n)),
    ...ranked.filter((n) => !groupSet.has(n)),
    ...group
  ]
}

export const searchToolCatalog = (
  catalog: ReadonlyArray<ToolSearchCatalogEntry>,
  query: string,
  limit?: number
): ReadonlyArray<string> => {
  const bounded = clampLimit(limit)
  const trimmed = query.trim()
  if (trimmed === "") return []
  const names = new Set(catalog.map((entry) => entry.name))
  if (trimmed.toLowerCase().startsWith("select:")) {
    return parseSelectNames(trimmed)
      .filter((name) => names.has(name))
      .slice(0, bounded)
  }
  return [...new Set(rankTools(trimmed, catalog))]
    .filter((name) => names.has(name))
    .slice(0, bounded)
}
