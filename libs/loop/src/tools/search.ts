import type { ToolDeclaration, ToolMeta, ToolSearch } from "../contracts/index.js"

export interface ToolSearchCatalogEntry {
  readonly name: string
  readonly description: string
  readonly parameters: ToolDeclaration["parameters"]
  readonly group?: string
}

interface ToolSearchDocument {
  readonly declaration: ToolDeclaration
  readonly meta: ToolMeta
}

const DEFAULT_LIMIT = 8
const MAX_LIMIT = 20
const STOP_WORDS = new Set(["a", "an", "and", "for", "of", "or", "the", "to", "tool", "tools"])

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

const toCatalogEntry = (doc: ToolSearchDocument): ToolSearchCatalogEntry => ({
  name: doc.declaration.name,
  description: doc.declaration.description,
  parameters: doc.declaration.parameters,
  ...(doc.meta.group === undefined && doc.declaration.group === undefined
    ? {}
    : { group: doc.meta.group ?? doc.declaration.group })
})

const STATIC_SEARCH_DESCRIPTION = [
  "Load deferred tools before you call them. Loaded tools stay available for the rest of this conversation.",
  "Search with capability keywords, +keyword to require a term, a group name to browse, group plus capability to prefer matching tools in that group, or `select:name1,name2` for exact names in order.",
  "The primary-match limit applies to every search (default 8, maximum 20); batch larger exact selections. Required input tools may load in addition.",
  "Search whenever the request needs a capability from the deferred tool catalog; do not ask whether to load it.",
  "Tools already in your tool list are callable directly; never search for them."
].join("\n")

const SEARCH_PARAMETERS = {
  type: "object",
  properties: {
    query: {
      type: "string",
      description:
        "Capability keywords, +keyword to require a term, a group name to browse, group plus capability to target it, or `select:name1,name2` for exact names in order. All obey the primary-match limit."
    },
    limit: {
      type: "integer",
      minimum: 1,
      maximum: MAX_LIMIT,
      description: `Maximum primary matches (default ${DEFAULT_LIMIT}, max ${MAX_LIMIT}); required input tools may load in addition.`
    }
  },
  required: ["query"],
  additionalProperties: false
} as const

const withInputHints = (doc: ToolSearchDocument): ToolDeclaration => {
  const sources = doc.meta.input_sources ?? []
  if (sources.length === 0) return doc.declaration
  const lines = sources.map((s) => `- ${s.input}: from ${s.tools.join(" or ")}.`).join("\n")
  return {
    ...doc.declaration,
    description: `${doc.declaration.description}\n\nWhere required inputs come from:\n${lines}`
  }
}

const CATALOG_LISTING_MAX_CHARS = 6_000

export const formatDeferredCatalog = (
  tools: ReadonlyArray<Pick<ToolDeclaration, "name" | "group">>
): string => {
  const groups = new Map<string, string[]>()
  for (const tool of tools) {
    const group = tool.group ?? "other"
    const names = groups.get(group) ?? []
    names.push(tool.name)
    groups.set(group, names)
  }
  const rows = [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([group, names]) => ({
      group,
      expanded: `- ${group}: ${[...names].sort().join(", ")}`,
      compact: `- ${group}: ${names.length} tools`
    }))
  const totalWith = (collapsed: ReadonlySet<string>): number =>
    rows.reduce((sum, row, index) => {
      const line = collapsed.has(row.group) ? row.compact : row.expanded
      return sum + line.length + (index > 0 ? 1 : 0)
    }, 0)
  const collapsed = new Set<string>()
  if (totalWith(collapsed) > CATALOG_LISTING_MAX_CHARS) {
    const bySavings = [...rows]
      .map((row) => ({ ...row, savings: row.expanded.length - row.compact.length }))
      .sort((a, b) => b.savings - a.savings || a.group.localeCompare(b.group))
    for (const row of bySavings) {
      if (totalWith(collapsed) <= CATALOG_LISTING_MAX_CHARS || row.savings <= 0) break
      collapsed.add(row.group)
    }
  }
  return rows.map((row) => (collapsed.has(row.group) ? row.compact : row.expanded)).join("\n")
}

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
    .filter((w) => w.length > 1 && !STOP_WORDS.has(w))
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
  mandatory: ReadonlyArray<string>,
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
  const mandatoryTerms = [...new Set(mandatory.flatMap(tokenize))]
  if (mandatoryTerms.some((term) => !freq.has(term))) return []
  const qTerms = [...new Set([...mandatoryTerms, ...words.flatMap(tokenize)])].filter((t) =>
    freq.has(t)
  )
  if (qTerms.length === 0) return []
  const avgLen = docs.reduce((sum, d) => sum + d.terms.length, 0) / Math.max(1, docs.length)
  return docs
    .flatMap((doc) => {
      const counts = new Map<string, number>()
      for (const term of doc.terms) counts.set(term, (counts.get(term) ?? 0) + 1)
      if (mandatoryTerms.some((term) => !counts.has(term))) return []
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
  const mandatory: string[] = []
  const rest: string[] = []
  for (const word of trimmed.split(/[\s,;]+/u).filter(Boolean)) {
    if (word.startsWith("+") && word.length > 1) {
      mandatory.push(word.slice(1))
      continue
    }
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
  const ranked =
    rest.length === 0 && mandatory.length === 0 ? [] : rankBm25(rest, mandatory, catalog)
  if (mandatory.length > 0) {
    const allowed = new Set(ranked)
    return [
      ...exact.filter((n) => allowed.has(n)),
      ...ranked.filter((n) => groupSet.has(n)),
      ...ranked.filter((n) => !groupSet.has(n))
    ]
  }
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

export const makeToolSearch = (options: {
  readonly catalog: ReadonlyArray<ToolSearchDocument>
  readonly loaded: ReadonlySet<string>
  readonly visibleNames?: ReadonlySet<string>
}): ToolSearch => {
  const byName = new Map(options.catalog.map((d) => [d.declaration.name, d]))
  const entries = options.catalog.map(toCatalogEntry)
  const lookup = (names: ReadonlyArray<string>): ReadonlyArray<ToolDeclaration> =>
    names.flatMap((name) => {
      const doc = byName.get(name)
      return doc === undefined ? [] : [withInputHints(doc)]
    })
  const companionsFor = (matched: ReadonlyArray<string>): ReadonlyArray<string> => [
    ...new Set(
      matched
        .flatMap((name) => byName.get(name)?.meta.input_sources ?? [])
        .flatMap((s) => s.tools)
        .filter((name) => byName.has(name) && !matched.includes(name) && !options.loaded.has(name))
    )
  ]
  const listing = formatDeferredCatalog(entries)
  return {
    description: STATIC_SEARCH_DESCRIPTION,
    catalogListing: listing,
    parameters: SEARCH_PARAMETERS,
    lookup,
    search: ({ query, limit, includeLoaded }) => {
      const trimmed = query.trim()
      if (trimmed.toLowerCase().startsWith("select:")) {
        const bounded = clampLimit(limit)
        const requested = parseSelectNames(trimmed)
        const alreadyLoaded = requested.filter((name) => {
          if (options.visibleNames?.has(name) === true) return true
          return includeLoaded !== true && options.loaded.has(name)
        })
        const alreadySet = new Set(alreadyLoaded)
        const matched = requested
          .filter((name) => byName.has(name) && !alreadySet.has(name))
          .slice(0, bounded)
        return {
          matched,
          tools: lookup([...matched, ...companionsFor(matched)]),
          alreadyLoaded
        }
      }
      const matched = searchToolCatalog(entries, trimmed, limit)
      return {
        matched,
        tools: lookup([...matched, ...companionsFor(matched)]),
        alreadyLoaded: []
      }
    }
  }
}
