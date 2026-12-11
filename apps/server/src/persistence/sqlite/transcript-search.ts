import type { SqlClient, Statement } from "effect/unstable/sql"
import type { SqlError } from "effect/unstable/sql/SqlError"
import {
  ChatForwardedSourceSchema,
  ChatHandoffSourceSchema,
  ChatUpdateSchema,
  CommunicationEnvelopeSchema
} from "@arden-hq/protocol/effect/chat"
import { Effect, Option, Predicate, Schema } from "effect"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { findTextRanges, isAgentInstruction, isInternalWorkMessage } from "@arden-hq/protocol/views"
import {
  splitAttachedFiles,
  stripBubbleBreaks,
  stripCitationMarkers
} from "@arden-hq/protocol/chat"

import { STORE_REASON } from "../errors.js"
import { StoredAgentResultSchema, wireSenderOf } from "../transcript/interaction.js"
import {
  MESSAGE_AUTHOR,
  StoredMessageEnvelopeSchema,
  type TranscriptSearchInput,
  TranscriptSearchInputSchema,
  TranscriptSearchPageSchema,
  messageAuthor
} from "../transcript/model.js"
import {
  type CompiledTranscriptQuery,
  compileTranscriptFtsQuery,
  coverageScore,
  escapeFtsPhrase,
  matchesSymbolTokens
} from "../transcript/search-query.js"
import { agentResultPresentation } from "./agent-result-presentation.js"
import { decodeJson } from "./json.js"
import {
  type ChatSearchChat,
  type ConversationFindHit,
  TranscriptDataCorruptionError,
  type TranscriptQueries,
  TranscriptQueryError,
  TranscriptSearchError
} from "../transcript/queries.js"

const SNIPPET_OPEN = "\u0002"
const SNIPPET_CLOSE = "\u0003"
const LEAD_CHARS = 24
const MAX_CHARS = 160
const TRANSCRIPT_SNIPPET_CHARS = 300
const MAX_BRACKETED_SNIPPET_CHARS = 780
const PREFIX_PAGINATION_LIMIT = 450
const MARKS = new RegExp(`[${SNIPPET_OPEN}${SNIPPET_CLOSE}]`, "gu")
const CODE = /(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`)/u
const MARKDOWN_IMAGE = /!\[[^\]\n]*\]\((?:[^()\s]|\([^()\s]*\))*(?:\s+"[^"\n]*")?\)/gu
const MARKDOWN_LINK = /\[([^\]\n]*)\]\((?:[^()\s]|\([^()\s]*\))*(?:\s+"[^"\n]*")?\)/gu
const WORD_CHAR = /[\p{L}\p{N}]/u
const WORD_REST = /[\p{L}\p{N}]*/uy
const FTS_OPERATORS = new Set(["AND", "OR", "NOT", "NEAR"])
const FTS_TOKEN = /,\s*\d+|"((?:[^"]|"")*)"(\*?)|([\p{L}\p{N}_]+)(\*?)(:?)/gu
const INDEX_WORD = /[\p{L}\p{N}]+/gu

interface FindSnippet {
  readonly text: string
  readonly ranges: ReadonlyArray<readonly [start: number, end: number]>
}

const findSnippet = (marked: string, maxChars = MAX_CHARS): FindSnippet => {
  const flat = marked
    .replace(/```[\w-]*/gu, " ")
    .replace(/\s+/gu, " ")
    .trim()
  let text = ""
  const ranges: Array<readonly [number, number]> = []
  let open: number | undefined
  for (const char of flat) {
    if (char === SNIPPET_OPEN) open = text.length
    else if (char === SNIPPET_CLOSE) {
      if (open !== undefined && text.length > open) ranges.push([open, text.length])
      open = undefined
    } else text += char
  }
  const first = ranges[0]?.[0] ?? 0
  let start = 0
  if (first > LEAD_CHARS) {
    const space = text.indexOf(" ", first - LEAD_CHARS)
    start = space >= 0 && space < first ? space + 1 : first - LEAD_CHARS
  }
  const end = Math.min(text.length, start + maxChars)
  const body = text.slice(start, end).trimEnd()
  const lead = start > 0 ? "…" : ""
  const tail = end < text.length ? "…" : ""
  const shift = lead.length - start
  const maxRangeEnd = lead.length + body.length
  return {
    text: `${lead}${body}${tail}`,
    ranges: ranges.flatMap(([from, to]) => {
      if (from < start || from >= end) return []
      const shiftedStart = from + shift
      const shiftedEnd = Math.min(to + shift, maxRangeEnd)
      return shiftedEnd > shiftedStart ? [[shiftedStart, shiftedEnd] as const] : []
    })
  }
}

const snippetWithFileNames = (marked: string, searchText: string): string => {
  const { files } = splitAttachedFiles(searchText)
  if (files.length === 0) return marked
  const lines = files.map((file) => `Attached: ${file.path}${file.directory ? "/" : ""}`)
  const nameOf = (line: string) => {
    const plain = line.replace(MARKS, "").replace(/^…/u, "").replace(/…$/u, "")
    if (!plain.includes("/") || !lines.some((full) => full.includes(plain))) return undefined
    const body = line.replace(/\/(?=[\u0002\u0003]*…?$)/u, "")
    return body.slice(body.lastIndexOf("/") + 1)
  }
  let out = ""
  let afterName = false
  marked.split("\n").forEach((line, index) => {
    const name = nameOf(line)
    if (index > 0) out += name !== undefined && afterName ? ", " : "\n"
    out += name ?? line
    afterName = name !== undefined
  })
  return out
}

export const visibleText = (text: string): string =>
  text
    .split(CODE)
    .map((part, index) =>
      index % 2 === 1 ? part : part.replace(MARKDOWN_IMAGE, "").replace(MARKDOWN_LINK, "$1")
    )
    .join("")

const foldAccents = (text: string): string =>
  text
    .split("")
    .map((unit) => {
      const base = unit.normalize("NFD").replace(/\p{M}/gu, "")
      return base.length === 1 ? base : unit
    })
    .join("")

const indexedWordRanges = (
  folded: string,
  { word, prefix }: { readonly word: string; readonly prefix: boolean }
) =>
  findTextRanges(folded, word).filter(
    ([start, end]) =>
      !WORD_CHAR.test(folded.charAt(start - 1)) && (prefix || !WORD_CHAR.test(folded.charAt(end)))
  )

const wordStartRanges = (text: string, query: string) => {
  const folded = foldAccents(text)
  const words = foldAccents(query)
    .split(/\s+/u)
    .filter((w) => w.length > 0)
  const perWord = words.map((word, index) =>
    indexedWordRanges(folded, { word, prefix: index === words.length - 1 })
  )
  if (perWord.length === 0 || perWord.some((r) => r.length === 0)) return undefined
  return perWord.flat().toSorted((a, b) => a[0] - b[0] || b[1] - a[1])
}

const markRanges = (
  text: string,
  ranges: ReadonlyArray<readonly [start: number, end: number]>
): string => {
  let out = ""
  let at = 0
  for (const [start, end] of ranges) {
    if (start < at) continue
    out += `${text.slice(at, start)}${SNIPPET_OPEN}${text.slice(start, end)}${SNIPPET_CLOSE}`
    at = end
  }
  return out + text.slice(at)
}

const markFtsQueryWords = (text: string, query: string): string => {
  const folded = foldAccents(text)
  const terms = [...foldAccents(query).matchAll(FTS_TOKEN)].flatMap(
    ([, phrase, phraseStar, bare, bareStar, column]) => {
      if (bare !== undefined && (column === ":" || FTS_OPERATORS.has(bare))) return []
      const words = [...(phrase?.replaceAll('""', '"') ?? bare ?? "").matchAll(INDEX_WORD)].map(
        ([w]) => w
      )
      const star = (phrase === undefined ? bareStar : phraseStar) === "*"
      return words.map((word, index) => ({ word, prefix: star && index === words.length - 1 }))
    }
  )
  const ranges = terms.flatMap((term) =>
    indexedWordRanges(folded, term).map(([start, end]) => {
      WORD_REST.lastIndex = end
      WORD_REST.exec(folded)
      return [start, WORD_REST.lastIndex] as const
    })
  )
  return markRanges(
    text,
    ranges.toSorted((a, b) => a[0] - b[0] || b[1] - a[1])
  )
}

const bracketed = ({ text, ranges }: FindSnippet): string => {
  let out = ""
  let at = 0
  for (const [start, end] of ranges) {
    out += `${text.slice(at, start)}[${text.slice(start, end)}]`
    at = end
  }
  const full = out + text.slice(at)
  return full.length <= MAX_BRACKETED_SNIPPET_CHARS
    ? full
    : `${full.slice(0, MAX_BRACKETED_SNIPPET_CHARS - 1).trimEnd()}…`
}

const markTranscriptSnippet = (
  text: string,
  match: string,
  symbolTokens: ReadonlyArray<string>
): string => {
  if (symbolTokens.length === 0) return markFtsQueryWords(text, match)
  const lower = text.toLowerCase()
  const ranges: Array<readonly [number, number]> = []
  for (const token of symbolTokens) {
    let at = 0
    while (at < lower.length) {
      const idx = lower.indexOf(token, at)
      if (idx < 0) break
      ranges.push([idx, idx + token.length])
      at = idx + token.length
    }
  }
  if (ranges.length === 0) return markFtsQueryWords(text, match)
  return markRanges(
    text,
    ranges.toSorted((a, b) => a[0] - b[0] || b[1] - a[1])
  )
}

const ftsQueryForWords = (text: string, prefixLast = false) => {
  const words = text.split(/\s+/u).filter((w) => w.length > 0)
  if (words.length === 0) return undefined
  return words
    .map((word, index) => {
      const quoted = escapeFtsPhrase(word)
      return prefixLast && index === words.length - 1 ? `${quoted}*` : quoted
    })
    .join(" ")
}

const isInternalSearchMessage = Effect.fn("SqliteTranscriptQueries.isInternalSearchMessage")(
  function* (
    sql: SqlClient.SqlClient,
    row: {
      readonly session_id: string
      readonly message_id: string
      readonly message_json: string
      readonly parent_session_ref?: string | null
    }
  ) {
    const envelope = yield* decodeJson(StoredMessageEnvelopeSchema, row.message_json)
    if (envelope.role !== ROLE.interaction) return false
    const sender = wireSenderOf(envelope)
    const fromChat = Option.getOrUndefined(
      Schema.decodeUnknownOption(ChatHandoffSourceSchema)(envelope.from_chat)
    )
    const forwarded = Option.isSome(
      Schema.decodeUnknownOption(ChatForwardedSourceSchema)(envelope.forwarded_from)
    )
    const instructionSource = isAgentInstruction(sender, row.parent_session_ref ?? undefined)
      ? (row.parent_session_ref ?? undefined)
      : undefined
    const sourceSessionRef = fromChat?.session_ref ?? instructionSource
    const carriesWork =
      Option.isSome(
        Schema.decodeUnknownOption(CommunicationEnvelopeSchema)(envelope.communication)
      ) ||
      Option.isSome(Schema.decodeUnknownOption(ChatUpdateSchema)(envelope.update)) ||
      Option.isSome(Schema.decodeUnknownOption(StoredAgentResultSchema)(envelope.agent_result))
    if (
      isInternalWorkMessage({
        role: envelope.role,
        forwarded,
        carriesWork,
        sender:
          sender === undefined
            ? { kind: "unattributed" }
            : {
                kind: "attributed",
                sender,
                origin:
                  sourceSessionRef === undefined
                    ? { kind: "direct" }
                    : { kind: "from_chat", sessionRef: sourceSessionRef }
              }
      })
    )
      return true
    return isInternalWorkMessage({
      role: envelope.role,
      forwarded: false,
      carriesWork:
        (yield* agentResultPresentation(sql, row.session_id, row.message_id)) !== undefined,
      sender: { kind: "unattributed" }
    })
  },
  (effect, _sql, row) =>
    effect.pipe(
      Effect.mapError(
        (cause) =>
          new TranscriptDataCorruptionError({
            sessionId: row.session_id,
            message: "Could not classify a search result",
            cause
          })
      )
    )
)

interface SearchRow {
  readonly session_id: string
  readonly public_ref: string
  readonly session_name: string | null
  readonly space_name: string | null
  readonly message_id: string
  readonly seq: number
  readonly role: string
  readonly created_at: string
  readonly search_text: string | null
  readonly message_json: string
  readonly parent_session_ref: string | null
  readonly match_count: number
}

const searchError = (
  reason: "invalid" | "not_found" | "storage",
  message: string,
  cause?: unknown
) => new TranscriptSearchError({ reason, message, ...(cause === undefined ? {} : { cause }) })

const isMalformedFtsQuery = (error: SqlError): boolean => {
  const cause = error.reason.cause
  if (!Predicate.hasProperty(cause, "message") || !Predicate.isString(cause.message)) return false
  const message = cause.message.toLowerCase()
  return (
    message.startsWith("fts5: syntax error") ||
    message.startsWith("no such column:") ||
    message.startsWith("unknown special query:") ||
    message === "unterminated string"
  )
}

const mapFtsError = (cause: SqlError) =>
  isMalformedFtsQuery(cause)
    ? searchError("invalid", "Invalid FTS5 transcript query", cause)
    : searchError("storage", "Could not search transcripts", cause)

const rankedRows = (
  searchSql: SqlClient.SqlClient,
  {
    grouped,
    clauses,
    limit,
    offset
  }: {
    readonly grouped: boolean
    readonly clauses: ReadonlyArray<Statement.Fragment>
    readonly limit: number
    readonly offset: number
  }
) =>
  searchSql<SearchRow>`
    WITH matched AS (
      SELECT m.message_rowid AS rid, m.session_id, session_messages_fts.rank AS score, m.created_at
      FROM session_messages_fts
      JOIN session_messages AS m ON m.message_rowid = session_messages_fts.rowid
      JOIN sessions AS s ON s.session_id = m.session_id
      WHERE ${searchSql.and(clauses)}
    ),
    ordered AS (
      SELECT rid, session_id, score, created_at,
             COUNT(*) OVER (PARTITION BY session_id) AS match_count,
             ROW_NUMBER() OVER (
               PARTITION BY session_id ORDER BY score ASC, julianday(created_at) DESC, rid DESC
             ) AS position
      FROM matched
    ),
    page AS (
      SELECT rid, session_id, match_count,
             ${grouped ? searchSql`score * (1 + ln(match_count))` : searchSql`score`} AS weight,
             created_at
      FROM ordered
      WHERE ${grouped ? searchSql`position = 1` : searchSql`1`}
      ORDER BY weight ASC, julianday(created_at) DESC, rid DESC
      LIMIT ${limit + 1} OFFSET ${offset}
    )
    SELECT s.session_id, s.public_ref, s.name AS session_name,
           (SELECT name FROM spaces WHERE space_id = s.space_id) AS space_name,
           m.message_id, m.seq, m.role, m.created_at, m.search_text, m.message_json,
           (SELECT public_ref FROM sessions WHERE session_id = s.parent_session_id) AS parent_session_ref,
           page.match_count
    FROM page
    JOIN session_messages AS m ON m.message_rowid = page.rid
    JOIN sessions AS s ON s.session_id = m.session_id
    ORDER BY page.weight ASC, julianday(page.created_at) DESC, page.rid DESC`.pipe(
    Effect.mapError(mapFtsError)
  )

const titleMatchesQuery = (
  title: string,
  rawQuery: string,
  compiled: CompiledTranscriptQuery
): boolean => {
  if (wordStartRanges(title, rawQuery) !== undefined) return true
  if (compiled.symbolTokens.length > 0 && !matchesSymbolTokens(title, compiled.symbolTokens))
    return false
  if (compiled.coverageTerms.length === 0) return false
  return coverageScore(title, compiled.coverageTerms) === compiled.coverageTerms.length
}

interface ClassifiedSearchRow extends SearchRow {
  readonly author?: string
}

const filterSearchRows = Effect.fn("SqliteTranscriptQueries.filterSearchRows")(function* (
  searchSql: SqlClient.SqlClient,
  rows: ReadonlyArray<SearchRow>,
  options: { readonly allowAgentAsUser: boolean }
) {
  const kept: Array<ClassifiedSearchRow> = []
  for (const row of rows) {
    if (row.role === ROLE.interaction) {
      if (yield* isInternalSearchMessage(searchSql, row)) continue
      kept.push(row)
      continue
    }
    if (row.role === ROLE.user) {
      const envelope = yield* decodeJson(StoredMessageEnvelopeSchema, row.message_json).pipe(
        Effect.mapError(
          (cause) =>
            new TranscriptDataCorruptionError({
              sessionId: row.session_id,
              message: "Could not classify a search result",
              cause
            })
        )
      )
      const author = messageAuthor(envelope)
      if (author === MESSAGE_AUTHOR.agent) {
        if (!options.allowAgentAsUser) continue
        kept.push({ ...row, author: "agent-message" })
        continue
      }
      if (author === MESSAGE_AUTHOR.copy) {
        kept.push({ ...row, author: "forked-user" })
        continue
      }
    }
    kept.push(row)
  }
  return kept
})

const searchIn = Effect.fn("SqliteTranscriptQueries.search")(
  function* (searchSql: SqlClient.SqlClient, input: TranscriptSearchInput) {
    const query = yield* Schema.decodeUnknownEffect(TranscriptSearchInputSchema)(input).pipe(
      Effect.mapError((cause) => searchError("invalid", "Invalid transcript search query", cause))
    )
    const [scope] = yield* searchSql<{ readonly space_id: string | null }>`
      SELECT space_id FROM sessions WHERE session_id = ${query.requestingSessionId} LIMIT 1`
    if (scope === undefined)
      return yield* searchError("not_found", "Requesting session was not found")

    let targetSessionId: string | undefined
    if (query.sessionRef !== undefined) {
      const [target] = yield* searchSql<{ readonly session_id: string }>`
        SELECT session_id FROM sessions WHERE public_ref = ${query.sessionRef} LIMIT 1`
      targetSessionId = target?.session_id
      if (targetSessionId === undefined)
        return yield* searchError("not_found", "Transcript search target was not found")
    }

    const sessionClauses: Array<Statement.Fragment> = []
    if (targetSessionId !== undefined)
      sessionClauses.push(searchSql`s.session_id = ${targetSessionId}`)
    else {
      if (query.includeArchived !== true) sessionClauses.push(searchSql`s.archived_at IS NULL`)
      if (scope.space_id !== null && query.allSpaces !== true)
        sessionClauses.push(searchSql`s.space_id = ${scope.space_id}`)
      sessionClauses.push(searchSql`NOT (s.session_type = 'chat' AND s.parent_session_id IS NOT NULL
        AND json_type(s.metadata, '$.fork_origin') IS NOT NULL)`)
    }

    const messageClauses: Array<Statement.Fragment> = []
    if (query.since !== undefined)
      messageClauses.push(searchSql`julianday(m.created_at) >= julianday(${query.since})`)
    if (query.before !== undefined)
      messageClauses.push(searchSql`julianday(m.created_at) <= julianday(${query.before})`)
    if (query.roles !== undefined && query.roles.length > 0)
      messageClauses.push(searchSql`m.role IN ${searchSql.in(query.roles)}`)

    const compiled = compileTranscriptFtsQuery(query.query)
    if (compiled.fts === undefined) return { hits: [], hasMore: false, indexing: false }

    const symbolClauses = compiled.symbolTokens.map(
      (token) => searchSql`instr(lower(COALESCE(m.search_text, '')), ${token}) > 0`
    )
    const allowAgentAsUser = query.roles === undefined || query.roles.includes(ROLE.interaction)
    const visibilityClauses: Array<Statement.Fragment> = [
      searchSql`NOT (m.role = ${ROLE.interaction}
        AND json_extract(m.message_json, '$.forwarded_from') IS NULL
        AND (json_extract(m.message_json, '$.communication') IS NOT NULL
          OR json_extract(m.message_json, '$.update') IS NOT NULL
          OR json_extract(m.message_json, '$.agent_result') IS NOT NULL))`
    ]
    if (!allowAgentAsUser) {
      visibilityClauses.push(
        searchSql`NOT (m.role = ${ROLE.user} AND json_extract(m.message_json, '$.sent_from') IS NOT NULL)`
      )
    }
    const clauses = [...sessionClauses, ...messageClauses, ...visibilityClauses, ...symbolClauses]

    const runQuery = (match: string, limit: number, offset: number) =>
      rankedRows(searchSql, {
        grouped: targetSessionId === undefined,
        clauses: [searchSql`session_messages_fts MATCH ${match}`, ...clauses],
        limit,
        offset
      }).pipe(
        Effect.catchIf(
          (error) => error.reason === STORE_REASON.invalid,
          () => {
            const fallback = ftsQueryForWords(query.query)
            return fallback === undefined
              ? Effect.succeed<ReadonlyArray<SearchRow>>([])
              : rankedRows(searchSql, {
                  grouped: targetSessionId === undefined,
                  clauses: [searchSql`session_messages_fts MATCH ${fallback}`, ...clauses],
                  limit,
                  offset
                })
          }
        )
      )

    const paginateInMemory = query.offset + query.limit <= PREFIX_PAGINATION_LIMIT
    const fetchLimit = paginateInMemory
      ? Math.min(Math.max((query.offset + query.limit) * 2 + 20, 60), 500)
      : query.limit + 10
    const fetchOffset = paginateInMemory ? 0 : query.offset

    let usedMatch = compiled.fts
    const rawPrimary = yield* runQuery(compiled.fts, fetchLimit, fetchOffset)
    let filtered = yield* filterSearchRows(searchSql, rawPrimary, { allowAgentAsUser })

    const canFallback = paginateInMemory || query.offset === 0
    if (canFallback && filtered.length === 0 && compiled.stemmedFts !== undefined) {
      usedMatch = compiled.stemmedFts
      const rawStemmed = yield* runQuery(compiled.stemmedFts, fetchLimit, 0)
      filtered = yield* filterSearchRows(searchSql, rawStemmed, { allowAgentAsUser })
    }

    let slicedRows: ReadonlyArray<ClassifiedSearchRow>
    if (canFallback && filtered.length === 0 && compiled.relaxedFts !== undefined) {
      usedMatch = compiled.relaxedFts
      const relaxedLimit = Math.min(Math.max((query.offset + query.limit) * 4, 120), 500)
      const rawRelaxed = yield* runQuery(compiled.relaxedFts, relaxedLimit, 0)
      const keptRelaxed = yield* filterSearchRows(searchSql, rawRelaxed, { allowAgentAsUser })
      const minMatches = Math.ceil(compiled.coverageTerms.length * 0.6)
      const scored = keptRelaxed
        .map((row, index) => ({
          row,
          index,
          matched: coverageScore(row.search_text, compiled.coverageTerms)
        }))
        .filter((entry) => entry.matched >= minMatches)
        .toSorted((a, b) => b.matched - a.matched || a.index - b.index)
        .map((entry) => entry.row)
      slicedRows = scored.slice(query.offset, query.offset + query.limit + 1)
    } else if (paginateInMemory) {
      slicedRows = filtered.slice(query.offset, query.offset + query.limit + 1)
    } else {
      slicedRows = filtered.slice(0, query.limit + 1)
    }

    const pageHits = slicedRows.slice(0, query.limit)
    const hasMore = slicedRows.length > query.limit

    let titleMatches:
      | ReadonlyArray<{
          readonly sessionId: string
          readonly sessionRef: string
          readonly sessionName: string
          readonly spaceName?: string
          readonly lastActivity: string
        }>
      | undefined
    if (
      query.includeTitles === true &&
      targetSessionId === undefined &&
      query.offset === 0 &&
      !compiled.hasBooleanOp
    ) {
      const seenSessions = new Set(pageHits.map((row) => row.session_id))
      const titleClauses: Array<Statement.Fragment> = [
        ...sessionClauses,
        searchSql`s.name IS NOT NULL`
      ]
      if (messageClauses.length > 0) {
        titleClauses.push(
          searchSql`EXISTS (SELECT 1 FROM session_messages AS m WHERE m.session_id = s.session_id AND ${searchSql.and(messageClauses)})`
        )
      }
      const namedSessions = yield* searchSql<{
        readonly session_id: string
        readonly public_ref: string
        readonly name: string
        readonly space_name: string | null
        readonly last_activity: string
      }>`SELECT s.session_id, s.public_ref, s.name,
            (SELECT name FROM spaces WHERE space_id = s.space_id) AS space_name,
            s.last_activity
         FROM sessions AS s
         WHERE ${searchSql.and(titleClauses)}
         ORDER BY julianday(s.last_activity) DESC, s.session_id DESC
         LIMIT 500`.pipe(
        Effect.mapError((cause) => searchError("storage", "Could not search chat titles", cause))
      )
      const matched = namedSessions
        .filter(
          (row) =>
            !seenSessions.has(row.session_id) && titleMatchesQuery(row.name, query.query, compiled)
        )
        .slice(0, 5)
        .map((row) => ({
          sessionId: row.session_id,
          sessionRef: row.public_ref,
          sessionName: row.name,
          ...(row.space_name === null ? {} : { spaceName: row.space_name }),
          lastActivity: row.last_activity
        }))
      if (matched.length > 0) titleMatches = matched
    }

    return yield* Schema.decodeUnknownEffect(TranscriptSearchPageSchema)({
      hits: pageHits.map((row) => ({
        sessionId: row.session_id,
        sessionRef: row.public_ref,
        sessionName: row.session_name,
        ...(row.space_name === null ? {} : { spaceName: row.space_name }),
        messageId: row.message_id,
        sequence: row.seq,
        role: row.role,
        ...(row.author === undefined ? {} : { author: row.author }),
        createdAt: row.created_at,
        snippet: bracketed(
          findSnippet(
            markTranscriptSnippet(
              stripBubbleBreaks(stripCitationMarkers(row.search_text ?? "")),
              usedMatch,
              compiled.symbolTokens
            ),
            TRANSCRIPT_SNIPPET_CHARS
          )
        ),
        matchCount: row.match_count
      })),
      ...(titleMatches === undefined ? {} : { titleMatches }),
      hasMore,
      indexing: false
    }).pipe(
      Effect.mapError(
        (cause) =>
          new TranscriptDataCorruptionError({
            sessionId: query.requestingSessionId,
            message: "Transcript search result is corrupt",
            cause
          })
      )
    )
  },
  Effect.mapError((cause) =>
    cause instanceof TranscriptSearchError || cause instanceof TranscriptDataCorruptionError
      ? cause
      : searchError("storage", "Could not search transcripts", cause)
  )
)

interface ChatSearchRow {
  readonly message_rowid: number
  readonly session_id: string
  readonly session_name: string | null
  readonly last_activity: string
  readonly message_id: string
  readonly created_at: string
  readonly search_text: string | null
  readonly message_json: string
}

interface NamedChatRow {
  readonly session_id: string
  readonly name: string
  readonly last_activity: string
}

const CHAT_SEARCH_MIN_CHARS = 2
const CHAT_SEARCH_NAME_MATCHES_FIRST = 5
const CHAT_SEARCH_MATCHES_PER_QUERY = 100

const ownerChatSql = (
  searchSql: SqlClient.SqlClient,
  alias: string,
  scope: "active" | "archived" = "active"
) => searchSql`
  ${scope === "archived" ? searchSql`${searchSql(alias)}.archived_at IS NOT NULL` : searchSql`${searchSql(alias)}.archived_at IS NULL`}
  AND ${searchSql(alias)}.session_type = 'chat'
  AND ${searchSql(alias)}.parent_session_id IS NULL AND ${searchSql(alias)}.parent_message_id IS NULL`

export const ownerNamedChats = (
  searchSql: SqlClient.SqlClient,
  scope: "active" | "archived" = "active"
): Statement.Statement<NamedChatRow> =>
  scope === "archived"
    ? searchSql<NamedChatRow>`
        SELECT s.session_id, s.name, s.last_activity
        FROM sessions AS s
        WHERE ${ownerChatSql(searchSql, "s", "archived")} AND s.name IS NOT NULL
        ORDER BY s.archived_at DESC, s.session_id DESC`
    : searchSql<NamedChatRow>`
        SELECT s.session_id, s.name, s.last_activity
        FROM sessions AS s INDEXED BY idx_sessions_owner_chats
        WHERE ${ownerChatSql(searchSql, "s", "active")} AND s.name IS NOT NULL
        ORDER BY s.last_activity DESC, s.session_id DESC`

const searchChatsIn = Effect.fn("SqliteTranscriptQueries.searchChats")(function* (
  searchSql: SqlClient.SqlClient,
  conversation: Statement.Fragment,
  input: {
    readonly query: string
    readonly limit: number
    readonly scope?: "active" | "archived" | undefined
  }
) {
  const scope = input.scope ?? "active"
  const ownerChat = (alias: string) => ownerChatSql(searchSql, alias, scope)
  const match =
    input.query.trim().length < CHAT_SEARCH_MIN_CHARS
      ? undefined
      : ftsQueryForWords(input.query, true)
  if (match === undefined) return { chats: [], hasMore: false }
  const namedRows = yield* ownerNamedChats(searchSql, scope).pipe(
    Effect.mapError((cause) => searchError("storage", "Could not search chat names", cause))
  )
  const namedAll = namedRows.flatMap((row) => {
    const ranges = wordStartRanges(row.name, input.query)
    return ranges === undefined ? [] : [{ row, ranges }]
  })
  const named = namedAll.slice(0, CHAT_SEARCH_NAME_MATCHES_FIRST)
  const newest = new Map<string, ChatSearchRow & { readonly marked: string }>()
  const namedIds = new Set(named.map(({ row }) => row.session_id))
  const messageChats = () => [...newest.keys()].filter((id) => !namedIds.has(id)).length
  let beforeRowId: number | undefined
  while (messageChats() <= input.limit) {
    const cursor =
      beforeRowId === undefined
        ? searchSql``
        : searchSql`AND session_messages_fts.rowid < ${beforeRowId}`
    const seen = [...newest.keys()]
    const unseen =
      seen.length === 0 ? searchSql`` : searchSql`AND m.session_id NOT IN ${searchSql.in(seen)}`
    const batch = yield* searchSql<ChatSearchRow>`
      SELECT m.message_rowid, s.session_id, s.name AS session_name, s.last_activity,
             m.message_id, m.created_at, m.search_text, m.message_json
      FROM session_messages_fts
      JOIN session_messages AS m ON m.message_rowid = session_messages_fts.rowid
      JOIN sessions AS s ON s.session_id = m.session_id
      WHERE session_messages_fts MATCH ${match}
        AND +session_messages_fts.rowid IN (
          SELECT owned.message_rowid FROM sessions AS chat
          JOIN session_messages AS owned ON owned.session_id = chat.session_id
          WHERE ${ownerChat("chat")}
        )
        AND ${ownerChat("s")} AND ${conversation} ${unseen} ${cursor}
      ORDER BY session_messages_fts.rowid DESC LIMIT ${CHAT_SEARCH_MATCHES_PER_QUERY}`.pipe(
      Effect.mapError(mapFtsError)
    )
    for (const row of batch) {
      if (newest.has(row.session_id)) continue
      const visible = visibleText(stripBubbleBreaks(stripCitationMarkers(row.search_text ?? "")))
      const ranges = wordStartRanges(visible, input.query)
      if (ranges === undefined) continue
      if (yield* isInternalSearchMessage(searchSql, row)) continue
      newest.set(row.session_id, { ...row, marked: markRanges(visible, ranges) })
      if (messageChats() > input.limit) break
    }
    if (batch.length < CHAT_SEARCH_MATCHES_PER_QUERY) break
    beforeRowId = batch.at(-1)?.message_rowid
  }
  const previews = new Map<string, ChatSearchRow>()
  for (const { row: chat } of named) {
    if (newest.has(chat.session_id)) continue
    const recent = yield* searchSql<ChatSearchRow>`
      SELECT m.message_rowid, s.session_id, s.name AS session_name, s.last_activity,
             m.message_id, m.created_at, m.search_text, m.message_json
      FROM session_messages AS m JOIN sessions AS s ON s.session_id = m.session_id
      WHERE m.session_id = ${chat.session_id} AND m.search_text IS NOT NULL AND ${conversation}
      ORDER BY m.seq DESC LIMIT 5`.pipe(
      Effect.mapError((cause) =>
        searchError("storage", "Could not read a chat's newest message", cause)
      )
    )
    for (const row of recent) {
      if (yield* isInternalSearchMessage(searchSql, row)) continue
      previews.set(row.session_id, row)
      break
    }
  }
  const lineOf = (row: ChatSearchRow, marked: string) => {
    const line = findSnippet(snippetWithFileNames(marked, row.search_text ?? ""))
    return {
      messageId: row.message_id,
      createdAt: row.created_at,
      snippet: line.text,
      ranges: line.ranges
    }
  }
  const entry = (
    chat: {
      readonly sessionId: string
      readonly sessionName: string | null
      readonly lastActivity: string
    },
    nameRanges: ReadonlyArray<readonly [number, number]>
  ): ChatSearchChat => {
    const hit = newest.get(chat.sessionId)
    if (hit !== undefined)
      return { ...chat, nameRanges, match: "message", hit: lineOf(hit, hit.marked) }
    const preview = previews.get(chat.sessionId)
    return {
      ...chat,
      nameRanges,
      match: "name",
      preview:
        preview === undefined
          ? undefined
          : lineOf(
              preview,
              visibleText(stripBubbleBreaks(stripCitationMarkers(preview.search_text ?? "")))
            )
    }
  }
  const byMessage = [...newest.values()].filter((r) => !namedIds.has(r.session_id))
  return {
    chats: [
      ...named.map(({ row, ranges }) =>
        entry(
          { sessionId: row.session_id, sessionName: row.name, lastActivity: row.last_activity },
          ranges
        )
      ),
      ...byMessage.slice(0, input.limit).map((row) =>
        entry(
          {
            sessionId: row.session_id,
            sessionName: row.session_name,
            lastActivity: row.last_activity
          },
          []
        )
      )
    ],
    hasMore: byMessage.length > input.limit || named.length < namedAll.length
  }
})

const FIND_MAX_ROWS = 5_000
const FIND_MAX_HITS = 1_000
const ASCII_ONLY = /^[\x20-\x7e]*$/u

const makeConversationFind = (sql: SqlClient.SqlClient, conversation: Statement.Fragment) =>
  Effect.fn("SqliteTranscriptQueries.findInConversation")(function* (
    sessionId: string,
    query: string
  ) {
    const needle = query.trim()
    if (needle.length === 0) return { hits: [], truncated: false }
    const narrow = ASCII_ONLY.test(needle)
      ? sql`instr(lower(m.search_text), ${needle.toLowerCase()}) > 0 AND`
      : sql``
    const rows = yield* sql<{
      readonly session_id: string
      readonly message_id: string
      readonly message_json: string | null
      readonly parent_session_ref: string | null
      readonly seq: number
      readonly search_text: string | null
    }>`SELECT m.session_id, m.message_id, m.seq,
        (SELECT public_ref FROM sessions WHERE session_id = (
          SELECT parent_session_id FROM sessions WHERE session_id = ${sessionId}
        )) AS parent_session_ref,
        CASE WHEN ${narrow} (${conversation}) THEN m.message_json END AS message_json,
        CASE WHEN ${narrow} (${conversation}) THEN m.search_text END AS search_text
      FROM session_messages AS m
      WHERE m.message_rowid IN (
        SELECT message_rowid FROM session_messages
        WHERE session_id = ${sessionId} AND search_text IS NOT NULL
        ORDER BY seq DESC LIMIT ${FIND_MAX_ROWS + 1}
      ) ORDER BY m.seq DESC`.pipe(
      Effect.mapError(
        (cause) =>
          new TranscriptQueryError({
            operation: "page",
            sessionId,
            message: "Could not find in the conversation",
            cause
          })
      )
    )
    const hits: ConversationFindHit[] = []
    for (const row of rows.slice(0, FIND_MAX_ROWS)) {
      if (row.search_text === null || row.message_json === null) continue
      const count = findTextRanges(visibleText(row.search_text), needle).length
      if (count === 0) continue
      if (yield* isInternalSearchMessage(sql, { ...row, message_json: row.message_json })) continue
      if (hits.length === FIND_MAX_HITS) return { hits: hits.reverse(), truncated: true }
      hits.push({ messageId: row.message_id, sequence: row.seq, count })
    }
    return { hits: hits.reverse(), truncated: rows.length > FIND_MAX_ROWS }
  })

export const makeTranscriptSearches = (
  reader: SqlClient.SqlClient,
  _writer: SqlClient.SqlClient,
  conversation: (sql: SqlClient.SqlClient) => Statement.Fragment
): Pick<TranscriptQueries["Service"], "search" | "findInConversation" | "searchChats"> => ({
  search: (input) => searchIn(reader, input),
  findInConversation: makeConversationFind(reader, conversation(reader)),
  searchChats: (input) => searchChatsIn(reader, conversation(reader), input)
})
