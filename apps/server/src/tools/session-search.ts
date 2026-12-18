import { countOf } from "@arden-hq/std/count"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { Effect, Schema, SchemaTransformation } from "effect"
import { CHAT_BROWSE_SCOPE } from "../execution/decide.js"
import { STORE_REASON } from "../persistence/errors.js"
import { SessionQueries } from "../persistence/sessions/queries.js"
import { SummaryStore, type ChatSummary } from "../persistence/summaries/store.js"
import {
  TranscriptDataCorruptionError,
  TranscriptQueries,
  type TranscriptSearchFailure
} from "../persistence/transcript/queries.js"
import { chatRefOf } from "../sessions/chat-href.js"
import { chatSummaryText } from "./chat-summary.js"
import { defineServerTool, type ServerTool } from "./define.js"
import {
  BrowseScopeSchema,
  permittedBrowseScope,
  resolveDateRange,
  seesEveryChat,
  spaceLabel
} from "./session-browse-scope.js"
import { toolFailure } from "./tool-failure.js"
import { defaultInt, opt, optDesc, readToolMeta, runEffect, runTool } from "./tool-kit.js"

const DEFAULT_SEARCH_ROLES = [ROLE.user, ROLE.assistant, ROLE.interaction] as const
const SearchRoleSchema = Schema.Literals(["user", "assistant", "interaction", "tool"] as const)

const ParametersSchema = Schema.Struct({
  query: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(500))
    .annotate({
      description:
        "Search query over past chat transcripts and titles. Bare words are AND-ed; quote exact phrases; supports OR and trailing * prefix. Maximum 500 characters."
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
      description:
        "Search only this exact session_ref (or arden:session/<ref> citation), on any Space, archived or not."
    })
  ),
  within_days: opt(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 3_650 })).annotate({
      description: "Only search messages from the last N days. Omit for all time."
    })
  ),
  after: optDesc(
    Schema.NonEmptyString,
    "Only search messages on or after this ISO date or timestamp (e.g. 2026-11-01 or 2026-11-01T00:00:00Z)."
  ),
  before: optDesc(
    Schema.NonEmptyString,
    "Only search messages on or before this ISO date or timestamp (e.g. 2026-11-30 or 2026-11-30T23:59:59Z)."
  ),
  roles: optDesc(
    Schema.Array(SearchRoleSchema).check(Schema.isMinLength(1), Schema.isUnique()),
    "Restrict to these message roles. Defaults to user, assistant, and interaction (excluding verbose tool dumps unless tool is requested)."
  ),
  include_archived: optDesc(
    Schema.Boolean,
    "Include archived chats when searching across chats. Defaults to false."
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
    ...(input.after === undefined ? [] : [`after=${JSON.stringify(input.after)}`]),
    ...(input.before === undefined ? [] : [`before=${JSON.stringify(input.before)}`]),
    ...(input.roles === undefined ? [] : [`roles=${JSON.stringify(input.roles)}`]),
    ...(input.include_archived === true ? ["include_archived=true"] : []),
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
      "Full-text search across past chat transcripts and chat titles, one result per chat: its best-matching message and how many of its messages match, chats ranked by relevance. With session_ref (or arden:session/<ref>) it lists that chat's matching messages instead, archived or not. Old and manually created chats are included; pass include_archived=true to include archived chats across chats. Transcript hits are dated historical evidence, not current mutable state. Inside a Space, hits stay within that Space unless scope is all_spaces, which only the user's own chats and their Automations may use; each hit then names its Space. Optionally restrict by session_ref, within_days, after/before ISO dates, or roles (defaults to user, assistant, and interaction). Each hit includes session_ref and sequence. Use session_read with around_seq=<sequence> to inspect a hit. Read-only.",
    parameters: Schema.toStandardSchemaV1(ParametersSchema),
    metadata: readToolMeta({
      display_name: "Search Transcripts",
      approval_preview: "Search chat transcript text.",
      source: "_sessions",
      scopes: ["memory_capture"],
      background: true
    }),
    execute: async (input, ctx) => {
      const normalizedRef =
        input.session_ref === undefined ? undefined : chatRefOf(input.session_ref)
      const range = resolveDateRange({
        after: input.after,
        before: input.before,
        withinDays: input.within_days
      })
      const allSpaces = permittedBrowseScope(input.scope, ctx.run) === CHAT_BROWSE_SCOPE.allSpaces
      const spansSpaces =
        allSpaces ||
        (normalizedRef === undefined &&
          (await runEffect(
            queries.loadHistoryHeader(ctx.run.sessionId).pipe(
              Effect.map((header) => header !== null && seesEveryChat(header, ctx.run)),
              Effect.orElseSucceed(() => false)
            ),
            ctx.signal
          )))
      const page = await runTool(
        transcript.search({
          requestingSessionId: ctx.run.sessionId,
          ...(spansSpaces ? { allSpaces: true } : {}),
          query: input.query,
          limit: input.limit,
          offset: input.offset,
          ...(normalizedRef === undefined ? {} : { sessionRef: normalizedRef }),
          ...(range.after === undefined ? {} : { since: range.after }),
          ...(range.before === undefined ? {} : { before: range.before }),
          roles: input.roles ?? [...DEFAULT_SEARCH_ROLES],
          ...(input.include_archived === true ? { includeArchived: true } : {}),
          includeTitles: true
        }),
        ctx.signal,
        searchFailure
      )
      const hits = page.hits.map((hit) => ({
        session_ref: hit.sessionRef,
        session_name: hit.sessionName,
        space: spansSpaces ? spaceLabel(hit.spaceName) : undefined,
        sequence: hit.sequence,
        role: hit.author ?? hit.role,
        created_at: hit.createdAt,
        snippet: hit.snippet,
        match_count: hit.matchCount
      }))
      const titleMatches = (page.titleMatches ?? []).map((entry) => ({
        session_id: entry.sessionId,
        session_ref: entry.sessionRef,
        session_name: entry.sessionName,
        space: spansSpaces ? spaceLabel(entry.spaceName) : undefined,
        last_activity: entry.lastActivity
      }))
      const found = await runEffect(
        summaries
          .chats([
            ...new Set([
              ...page.hits.map((hit) => hit.sessionId),
              ...titleMatches.map((entry) => entry.session_id)
            ])
          ])
          .pipe(Effect.orElseSucceed((): ReadonlyMap<string, ChatSummary> => new Map())),
        ctx.signal
      )
      const scoped = input.session_ref !== undefined
      const summaryLines = [...found.values()].map(
        (s) => `- ${s.publicRef} · ${chatSummaryText(s)}`
      )
      const chats =
        summaryLines.length === 0 ? "" : `\n\nWhat these chats covered:\n${summaryLines.join("\n")}`
      const hitBlock = hits
        .map(
          (hit) =>
            `- ${hit.session_ref} #${hit.sequence} · ${hit.session_name ?? "(untitled)"}${hit.space === undefined ? "" : ` · ${hit.space}`}${scoped ? "" : ` · ${hit.match_count} matching`} · ${hit.created_at} · [${hit.role}] ${hit.snippet}`
        )
        .join("\n")
      const titleBlock =
        titleMatches.length === 0
          ? ""
          : `${hitBlock.length > 0 ? "\n\n" : ""}Matching chat titles (open with session_read):\n${titleMatches
              .map(
                (entry) =>
                  `- ${entry.session_ref} · ${entry.session_name}${entry.space === undefined ? "" : ` · ${entry.space}`} · last active ${entry.last_activity}`
              )
              .join("\n")}`
      const listing = hitBlock + titleBlock + chats
      const totalMatches = hits.length + titleMatches.length
      const base =
        totalMatches === 0
          ? `No readable matches for ${JSON.stringify(input.query)}.`
          : `Historical transcript evidence — verify mutable current state in its owning record.\n${listing}${page.hasMore ? `\n\nMore results: ${nextSearchCall(input, input.offset + input.limit)}` : ""}`
      const source_refs = [
        ...hits.slice(0, 50).map((hit) => ({
          provider: "arden" as const,
          kind: "message" as const,
          ref: `${hit.session_ref}:${hit.sequence}`,
          title: `${hit.session_ref} message ${hit.sequence}`,
          within: hit.session_ref,
          use: "found" as const
        })),
        ...titleMatches.map((entry) => ({
          provider: "arden" as const,
          kind: "session" as const,
          ref: entry.session_ref,
          title: entry.session_name,
          use: "found" as const
        }))
      ]
      return {
        result: page.indexing
          ? `${base}\n\nThe search index is still being built: older messages may be missing.`
          : base,
        preview: `${countOf(totalMatches, "hit")}`,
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
