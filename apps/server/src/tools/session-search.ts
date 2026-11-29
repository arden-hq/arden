import { countOf } from "@arden-hq/std/count"
import { DateTime, Effect, Schema, SchemaTransformation } from "effect"
import { CHAT_BROWSE_SCOPE } from "../execution/decide.js"
import { STORE_REASON } from "../persistence/errors.js"
import { SessionQueries } from "../persistence/sessions/queries.js"
import { SummaryStore, type ChatSummary } from "../persistence/summaries/store.js"
import {
  TranscriptDataCorruptionError,
  TranscriptQueries,
  type TranscriptSearchFailure
} from "../persistence/transcript/queries.js"
import { chatSummaryText } from "./chat-summary.js"
import { defineServerTool, type ServerTool } from "./define.js"
import {
  BrowseScopeSchema,
  permittedBrowseScope,
  seesEveryChat,
  spaceLabel
} from "./session-browse-scope.js"
import { toolFailure } from "./tool-failure.js"
import { defaultInt, opt, readToolMeta, runEffect, runTool } from "./tool-kit.js"

const ParametersSchema = Schema.Struct({
  query: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(500))
    .annotate({
      description: "FTS5 query. Bare words are AND-ed; quote exact phrases. Maximum 500 characters."
    })
    .pipe(
      Schema.decodeTo(
        Schema.Trimmed.check(Schema.isMinLength(1), Schema.isMaxLength(500)),
        SchemaTransformation.trim()
      )
    ),
  limit: defaultInt(
    "Maximum results (chats; messages with session_ref) to return, from 1 to 100. Defaults to 20.",
    20,
    { min: 1, max: 100 }
  ),
  offset: defaultInt("Number of ranked results to skip. Defaults to 0.", 0, { min: 0 }),
  session_ref: opt(
    Schema.NonEmptyString.annotate({
      description: "Search only this exact session_ref, on any Space, archived or not."
    })
  ),
  within_days: opt(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 3_650 })).annotate({
      description: "Only search messages from the last N days. Omit for all time."
    })
  ),
  scope: opt(BrowseScopeSchema)
})

const FAILURE_PREVIEW: Record<
  Exclude<TranscriptSearchFailure, TranscriptDataCorruptionError>["reason"],
  string
> = {
  [STORE_REASON.not_found]: "Session not found",
  [STORE_REASON.invalid]: "Invalid search query",
  [STORE_REASON.storage]: "Search unavailable"
}

const searchFailure = (error: TranscriptSearchFailure) =>
  error instanceof TranscriptDataCorruptionError
    ? toolFailure(
        { reason: error.reason, message: "Transcript search data is corrupt" },
        "Search unavailable"
      )
    : toolFailure(error, FAILURE_PREVIEW[error.reason])

const nextSearchCall = (input: typeof ParametersSchema.Type, offset: number): string =>
  `session_search_transcripts(${[
    `query=${JSON.stringify(input.query)}`,
    ...(input.session_ref === undefined
      ? []
      : [`session_ref=${JSON.stringify(input.session_ref)}`]),
    ...(input.within_days === undefined ? [] : [`within_days=${input.within_days}`]),
    ...(input.scope === undefined ? [] : [`scope=${JSON.stringify(input.scope)}`]),
    `limit=${input.limit}`,
    `offset=${offset}`
  ].join(", ")})`

const makeSessionSearchTool = ({
  transcript,
  summaries,
  queries
}: {
  readonly transcript: TranscriptQueries["Service"]
  readonly summaries: SummaryStore["Service"]
  readonly queries: SessionQueries["Service"]
}): ServerTool =>
  defineServerTool({
    name: "session_search_transcripts",
    summary: "Searches your past chats.",
    discovery: { group: "sessions" },
    description:
      "Full-text search across unarchived chat transcripts, one result per chat: its best-matching message and how many of its messages match, chats ranked by relevance. With session_ref it lists that chat's matching messages instead, archived or not. Old and manually created chats are included. Transcript hits are dated historical evidence, not current mutable state. Inside a Space, hits stay within that Space unless scope is all_spaces, which only the user's own chat and a Space review may use; each hit then names its Space. Optionally restrict by session_ref or recent days. Each hit includes session_ref and sequence. Use session_read with around_seq=<sequence> to inspect a hit. Read-only.",
    parameters: Schema.toStandardSchemaV1(ParametersSchema),
    metadata: readToolMeta({
      display_name: "Search Transcripts",
      approval_preview: "Search chat transcript text.",
      source: "_sessions",
      scopes: ["memory_capture"],
      background: true
    }),
    execute: async (input, ctx) => {
      const allSpaces = permittedBrowseScope(input.scope, ctx.run) === CHAT_BROWSE_SCOPE.allSpaces
      const spansSpaces =
        allSpaces ||
        (input.session_ref === undefined &&
          (await runEffect(
            queries.loadHistoryHeader(ctx.run.sessionId).pipe(
              Effect.map((header) => header !== null && seesEveryChat(header, ctx.run)),
              Effect.orElseSucceed(() => false)
            ),
            ctx.signal
          )))
      const since =
        input.within_days === undefined
          ? undefined
          : DateTime.formatIso(DateTime.subtract(DateTime.nowUnsafe(), { days: input.within_days }))
      const page = await runTool(
        transcript.search({
          requestingSessionId: ctx.run.sessionId,
          ...(spansSpaces ? { allSpaces: true } : {}),
          query: input.query,
          limit: input.limit,
          offset: input.offset,
          ...(input.session_ref === undefined ? {} : { sessionRef: input.session_ref }),
          ...(since === undefined ? {} : { since })
        }),
        ctx.signal,
        searchFailure
      )
      const hits = page.hits.map((hit) => ({
        session_ref: hit.sessionRef,
        session_name: hit.sessionName,
        space: spansSpaces ? spaceLabel(hit.spaceName) : undefined,
        message_id: hit.messageId,
        sequence: hit.sequence,
        role: hit.role,
        created_at: hit.createdAt,
        snippet: hit.snippet,
        match_count: hit.matchCount
      }))
      const found = await runEffect(
        summaries
          .chats([...new Set(page.hits.map((hit) => hit.sessionId))])
          .pipe(Effect.orElseSucceed((): ReadonlyMap<string, ChatSummary> => new Map())),
        ctx.signal
      )
      const scoped = input.session_ref !== undefined
      const summaryLines = [...found.values()].map(
        (s) => `- ${s.publicRef} · ${chatSummaryText(s)}`
      )
      const chats =
        summaryLines.length === 0 ? "" : `\n\nWhat these chats covered:\n${summaryLines.join("\n")}`
      const listing =
        hits
          .map(
            (hit) =>
              `- ${hit.session_ref} #${hit.sequence} · ${hit.session_name ?? "(untitled)"}${hit.space === undefined ? "" : ` · ${hit.space}`}${scoped ? "" : ` · ${hit.match_count} matching`} · ${hit.created_at} · [${hit.role}] ${hit.snippet}`
          )
          .join("\n") + chats
      const base =
        hits.length === 0
          ? `No readable matches for ${JSON.stringify(input.query)}.`
          : `Historical transcript evidence — verify mutable current state in its owning record.\n${listing}${page.hasMore ? `\n\nMore results: ${nextSearchCall(input, input.offset + input.limit)}` : ""}`
      const source_refs = hits.slice(0, 50).map((hit) => ({
        provider: "arden" as const,
        kind: "message" as const,
        ref: `${hit.session_ref}:${hit.message_id}`,
        title: `${hit.session_ref} message ${hit.sequence}`,
        within: hit.session_ref,
        use: "found" as const
      }))
      return {
        result: page.indexing
          ? `${base}\n\nThe search index is still being built: older messages may be missing.`
          : base,
        preview: `${countOf(hits.length, "hit")}`,
        data: { source_refs },
        host: { source_refs }
      }
    }
  })

export const sessionSearchTools = Effect.gen(function* () {
  return [
    makeSessionSearchTool({
      transcript: yield* TranscriptQueries,
      summaries: yield* SummaryStore,
      queries: yield* SessionQueries
    })
  ]
})
