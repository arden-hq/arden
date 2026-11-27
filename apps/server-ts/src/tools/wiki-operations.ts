import type { ToolContext, ToolResultOutput } from "@arden-hq/loop"
import { IsoDateTimeStringSchema } from "@arden-hq/protocol/effect/common"
import {
  WIKI_LINK_ANCHOR,
  WIKI_LINK_LABEL,
  WIKI_LINK_STATUS,
  WIKI_PAGE_LIFECYCLE,
  type WikiLink
} from "@arden-hq/protocol/wiki"
import { countOf } from "@arden-hq/std/count"
import { Effect, Schema } from "effect"

import { WikiEmbeddingIndex, type SemanticMemoryMatch } from "../embedding/wiki-index.js"
import { readChangeCall } from "../lib/memory-link.js"
import { STANDING_LIMIT_NOTE } from "../memory/core-memory.js"
import { searchTerms } from "../memory/lexical-score.js"
import { rankMemoryPages } from "../memory/retrieval.js"
import { RunQueries } from "../persistence/runs/queries.js"
import { SessionQueries } from "../persistence/sessions/queries.js"
import { WIKI_LINE_ORIGIN } from "../wiki/change.js"
import { wikiOriginChat, wikiOriginSource } from "../wiki/origin.js"
import { loadPageAges } from "../wiki/page-age.js"
import { formatWikiPage } from "../wiki/page.js"
import { Wiki } from "../wiki/service.js"
import {
  activeRunPages,
  pageLifecycle,
  type PageRecord,
  type RunPage,
  type Snapshot
} from "../wiki/snapshot.js"
import { boundedDiff } from "./bounded-diff.js"
import { chatLinkOf } from "./call-receipt.js"
import { defineServerTool, type ServerTool } from "./define.js"
import type { ServerRunContext } from "./run-context.js"
import { toolRefusal } from "./tool-failure.js"
import {
  approvalCard,
  defaultInt,
  enc,
  optTrim,
  params,
  runEffect,
  runTool,
  strField,
  trimField
} from "./tool-kit.js"
import {
  ActiveWikiPathSchema,
  MAX_WIKI_CONTENT_CHARS,
  MergedWikiPathSchema,
  WIKI_PAGE_BUDGET_CHARS,
  changePage,
  changePages,
  keptPage,
  loadSnapshot,
  pageNotFound,
  readablePage,
  requirePage,
  runWiki,
  wikiReadMeta,
  wikiWriteMeta
} from "./wiki-access.js"
import { ChangeTimeSchema, changeFailure } from "./wiki-change.js"
import { writeIdentity } from "./wiki-identity.js"
import {
  MAX_PAGE_SOURCES,
  directoryReceipt,
  pageData,
  pageSource,
  requireObserved,
  writtenPageData
} from "./wiki-records.js"

const MAX_SNIPPET_CHARS = 280

const snippetWindow = (text: string, at: number): string => {
  if (text.length <= MAX_SNIPPET_CHARS) return text
  const start = Math.max(0, at < 0 ? 0 : at - Math.floor(MAX_SNIPPET_CHARS / 3))
  const end = Math.min(text.length, start + MAX_SNIPPET_CHARS)
  return `${start === 0 ? "" : "…"}${text.slice(start, end)}${end === text.length ? "" : "…"}`
}

const searchSnippet = (body: string, query: string, terms: ReadonlySet<string>): string => {
  const collapsed = body.trim().split(/\s+/).join(" ")
  const text = collapsed.toLowerCase()
  const phraseAt = text.indexOf(query)
  if (phraseAt >= 0) return snippetWindow(collapsed, phraseAt)
  const wordAt = [...terms]
    .map((term) => text.indexOf(term))
    .filter((at) => at >= 0)
    .reduce((first, at) => Math.min(first, at), Number.POSITIVE_INFINITY)
  return snippetWindow(collapsed, Number.isFinite(wordAt) ? wordAt : 0)
}

const phraseTier = (record: RunPage, query: string): number | undefined => {
  const fields = [
    record.resource.path.toLowerCase(),
    record.page.title.toLowerCase(),
    ...record.page.aliases.map((alias) => alias.toLowerCase())
  ]
  if (fields.includes(query)) return 0
  if (fields.some((field) => field.includes(query))) return 1
  return record.page.body.toLowerCase().includes(query) ? 2 : undefined
}

export const searchPages = (
  pages: ReadonlyArray<RunPage>,
  text: string,
  limit: number,
  semanticMatches: ReadonlyArray<SemanticMemoryMatch> = []
): ReadonlyArray<{ readonly record: RunPage; readonly snippet: string }> => {
  const query = text.toLowerCase().trim()
  const terms = searchTerms(query)
  const phraseMatches = pages
    .flatMap((record) => {
      const tier = phraseTier(record, query)
      return tier === undefined ? [] : [{ record, tier }]
    })
    .sort((a, b) => a.tier - b.tier || a.record.resource.path.localeCompare(b.record.resource.path))
    .map(({ record }) => record.page.pageId)
  return rankMemoryPages({ pages, queryTerms: terms, semanticMatches, phraseMatches })
    .slice(0, limit)
    .map(({ record, excerpt }) => ({
      record,
      snippet:
        excerpt === undefined
          ? searchSnippet(record.page.body, query, terms)
          : snippetWindow(excerpt.trim().split(/\s+/).join(" "), 0)
    }))
}

const patchedBody = (
  record: PageRecord,
  input: { readonly old_text: string; readonly new_text: string }
): string => {
  const occurrences = record.page.body.split(input.old_text).length - 1
  if (occurrences !== 1)
    throw toolRefusal(
      occurrences === 0
        ? "old_text was not found in the current Memory page body."
        : `old_text matches ${occurrences} places in the current Memory page body.`,
      "Patch not applied"
    )
  const body = record.page.body.replace(input.old_text, () => input.new_text)
  if (body.trim().length === 0)
    throw toolRefusal(
      "A Memory page must retain content. Archive it to remove the page.",
      "Patch not applied"
    )
  return body
}

const directoryOutcome = (
  directory: string,
  pagePath: string,
  changed: boolean,
  adopted: boolean
) => {
  if (!changed)
    return {
      result: `Wiki directory ${directory}/ already has the requested contract.`,
      preview: "Wiki directory unchanged"
    }
  if (adopted)
    return {
      result: `Opened ${directory}.md as ${pagePath} with the same page identity and history.`,
      preview: "Wiki directory opened"
    }
  return {
    result: `Created Wiki directory ${directory}/ with contract ${pagePath}.`,
    preview: "Wiki directory created"
  }
}

const linkData = (link: WikiLink, paths: ReadonlyMap<string, string>) => {
  const targetPageId = link.status === WIKI_LINK_STATUS.resolved ? link.targetPageId : null
  return {
    source_page_id: link.sourcePageId,
    source_path: paths.get(link.sourcePageId) ?? null,
    target: link.target,
    alias: link.label.kind === WIKI_LINK_LABEL.alias ? link.label.alias : null,
    heading: link.anchor.kind === WIKI_LINK_ANCHOR.heading ? link.anchor.heading : null,
    status: link.status,
    target_page_id: targetPageId,
    target_path: targetPageId === null ? null : (paths.get(targetPageId) ?? null)
  }
}

const pageStoredAt = (snapshot: Snapshot, path: string): PageRecord | null =>
  snapshot.pages.find((record) => record.resource.path === path) ?? readablePage(snapshot, path)

const diffCard = (
  preview: string,
  title: string,
  approve_label: string,
  path: string,
  before: string,
  after: string
) =>
  approvalCard({
    preview,
    title,
    subject: path,
    approve_label,
    reject_label: "Refuse",
    diff: before === after ? undefined : boundedDiff(path, before, after)
  })

const withHostReceipt = <T extends Record<string, unknown>>(
  output: T,
  receipt: Readonly<Record<string, unknown>> | undefined
): T & { readonly host?: Readonly<Record<string, unknown>> } =>
  receipt === undefined ? output : { ...output, host: receipt }

const restoreReason = (path: string, savedAt: string): string =>
  `restore wiki page ${path} to its version saved ${savedAt}`

const restoreSource = async (
  wiki: Wiki["Service"],
  record: PageRecord,
  at: string,
  ctx: ToolContext<ServerRunContext>
) => ({
  expectedVersion:
    record.page.lifecycle === WIKI_PAGE_LIFECYCLE.redirect
      ? record.resource.versionId
      : requireObserved(ctx.run, record),
  version: await runWiki(
    wiki.changeAt({ path: record.resource.path, pageId: record.page.pageId, at }),
    ctx.signal,
    (error) => changeFailure(error, record.resource.path)
  )
})

type Sessions = Pick<SessionQueries["Service"], "loadHistoryHeader">

const lineOriginOutput = async (
  { wiki, sessions }: { readonly wiki: Wiki["Service"]; readonly sessions: Sessions },
  record: PageRecord,
  line: string,
  signal: AbortSignal
): Promise<ToolResultOutput> => {
  const origin = await runWiki(wiki.lineOrigin(record.page.pageId, line), signal)
  const source_refs = [pageSource(record, "read")]
  switch (origin.kind) {
    case WIKI_LINE_ORIGIN.absent:
      throw toolRefusal(
        `That text is not on ${record.resource.path} now. Read the page and copy part of one line.`,
        "Line not found"
      )
    case WIKI_LINE_ORIGIN.ambiguous:
      throw toolRefusal(
        `That text is on ${origin.lines} lines of ${record.resource.path}. Give more of the one line you mean.`,
        "Line not unique"
      )
    case WIKI_LINE_ORIGIN.older:
      return {
        result: `That line has been on ${record.resource.path} since before its newest ${origin.searched} saved changes, which is as far back as a line is traced. Its origin was not searched further.`,
        preview: "Line older than the search",
        host: { source_refs },
        data: {
          source_refs,
          path: record.resource.path,
          searched_changes: origin.searched,
          found: false
        }
      }
    case WIKI_LINE_ORIGIN.added: {
      const sessionId = wikiOriginChat(origin.origin)
      const link =
        sessionId === undefined ? undefined : await chatLinkOf(sessions, sessionId, signal)
      let phrase = ""
      if (sessionId !== undefined)
        phrase = link === undefined ? " in a chat that no longer exists" : ` in ${link}`
      const source = wikiOriginSource(origin.origin)
      return {
        result: `"${origin.line}" on ${record.resource.path} was added ${origin.timestamp} by ${origin.actor} (${source})${phrase}. Change: ${origin.reason}`,
        preview: "Line origin found",
        host: { source_refs },
        data: {
          source_refs,
          path: record.resource.path,
          line: origin.line,
          added_at: origin.timestamp,
          actor: origin.actor,
          source,
          reason: origin.reason,
          chat: link ?? null
        }
      }
    }
  }
}

const makeWikiOperationTools = ({
  wiki,
  runs,
  embeddings,
  sessions
}: {
  readonly wiki: Wiki["Service"]
  readonly runs: Pick<RunQueries["Service"], "get" | "cause">
  readonly embeddings: Pick<WikiEmbeddingIndex["Service"], "search">
  readonly sessions: Sessions
}): ReadonlyArray<ServerTool> => [
  defineServerTool({
    name: "wiki_search",
    summary: "Searches memory.",
    discovery: "always_loaded",
    description:
      "Search Memory pages. Write what you are looking for in a few words; pages are found by their words and by their meaning, best match first, and the query does not have to appear as an exact phrase. Each result says how long ago the page last changed. Read a result before changing it.",
    parameters: params({
      query: trimField(
        "What to look for: a few words, a name, a path, or an exact phrase.",
        1,
        512
      ),
      limit: defaultInt("Maximum matches to return, from 1 to 20. Defaults to 8.", 8, {
        min: 1,
        max: 20
      })
    }),
    metadata: wikiReadMeta("Search Wiki", "Search Memory pages."),
    execute: async (input, ctx) => {
      const snapshot = await loadSnapshot(wiki, ctx.signal)
      const semantic = await runTool(
        embeddings.search(snapshot, input.query).pipe(Effect.catchCause(() => Effect.succeed([]))),
        ctx.signal,
        "Search failed"
      )
      const matches = searchPages(
        activeRunPages(snapshot.pages),
        input.query,
        input.limit,
        semantic
      )
      const ages = await runEffect(loadPageAges(wiki, snapshot.head), ctx.signal)
      const changed = (record: PageRecord): string => {
        const ago = ages.ago(record.page.pageId)
        return ago === undefined ? "" : ` (changed ${ago})`
      }
      const source_refs = matches
        .slice(0, MAX_PAGE_SOURCES)
        .map(({ record }) => pageSource(record, "found"))
      const entries = matches.map(({ record, snippet: excerpt }) => ({
        ...pageData(record),
        page_id: record.page.pageId,
        version: record.resource.versionId,
        snippet: excerpt
      }))
      return {
        result:
          matches.length === 0
            ? "No matching Wiki pages."
            : `Wiki search results\n${matches
                .map(
                  ({ record, snippet: excerpt }) =>
                    `- ${record.resource.path} — ${record.page.title}${changed(record)}${excerpt === "" ? "" : ` — ${excerpt}`}`
                )
                .join("\n")}`,
        preview: `${countOf(matches.length, "Wiki match")}`,
        host: { source_refs },
        data: { source_refs, query: input.query, entries }
      }
    }
  }),

  defineServerTool({
    name: "wiki_list_changes",
    summary: "Looks at recent changes to memory.",
    discovery: { group: "wiki_upkeep" },
    description:
      "List bounded newest-first Memory changes since an inclusive timestamp, with each one's time, changed paths and provenance. Open one with wiki_read_change, a changed page and that time.",
    parameters: params({
      since: enc(Schema.String, "Inclusive ISO-8601 timestamp with an explicit zone.").pipe(
        Schema.decodeTo(IsoDateTimeStringSchema)
      ),
      offset: defaultInt("Zero-based commit offset. Defaults to 0.", 0, { min: 0, max: 10_000 }),
      limit: defaultInt("Maximum commits to return, from 1 to 200. Defaults to 100.", 100, {
        min: 1,
        max: 200
      })
    }),
    metadata: wikiReadMeta("List Wiki Changes", "List recent Memory changes."),
    execute: async (input, ctx) => {
      const page = await runWiki(wiki.listChanges(input), ctx.signal)
      const entries = page.entries.map((entry) => ({
        timestamp: entry.timestamp,
        actor: entry.actor,
        origin: entry.origin,
        reason: entry.reason,
        changes: entry.changes.map((change) => ({
          action: change.action,
          path: change.path,
          before_path: change.beforePath,
          after_path: change.afterPath
        }))
      }))
      const nextOffset = input.offset + entries.length
      const [newest] = entries
      const [changed] = newest?.changes ?? []
      const opened =
        newest === undefined || changed === undefined
          ? undefined
          : readChangeCall(changed.path, newest.timestamp)
      return {
        result:
          entries.length === 0
            ? "No Wiki changes in this time window."
            : `Wiki changes\n${entries
                .map(
                  (entry) =>
                    `- ${entry.timestamp} — ${entry.changes.map((change) => change.path).join(", ")} — ${entry.reason}`
                )
                .join(
                  "\n"
                )}${page.hasMore ? `\nMore changes exist; retry with offset=${nextOffset}.` : ""}${opened === undefined ? "" : `\nOpen a change's diff with a page it changed and its time, as in ${opened}.`}`,
        preview: `${countOf(entries.length, "Wiki change")}${page.hasMore ? " (capped)" : ""}`,
        data: {
          since: input.since,
          offset: input.offset,
          entries,
          has_more: page.hasMore,
          next_offset: page.hasMore ? nextOffset : null
        }
      }
    }
  }),

  defineServerTool({
    name: "wiki_page_history",
    summary: "Looks at a memory page’s past versions.",
    discovery: { group: "wiki_upkeep" },
    description:
      "List newest-first saved changes of one Wiki page by exact path, including a page that was merged into another. Pass a listed time as `at` to wiki_read_change to see that change, or to wiki_restore_page to bring that version back.",
    parameters: params({
      path: MergedWikiPathSchema,
      limit: defaultInt(
        "Maximum newest-first revisions to return, from 1 to 100. Defaults to 20.",
        20,
        { min: 1, max: 100 }
      ),
      line: optTrim(
        "Text from one line of the page. Instead of the list, returns the change that added that line: who wrote it, when, and in which chat.",
        1,
        4_096
      )
    }),
    metadata: wikiReadMeta("Wiki Page History", "Read one Memory page's history."),
    execute: async (input, ctx) => {
      const snapshot = await loadSnapshot(wiki, ctx.signal)
      const record = requirePage(snapshot, input.path, pageStoredAt)
      if (input.line !== undefined)
        return lineOriginOutput({ wiki, sessions }, record, input.line, ctx.signal)
      const history = await runWiki(
        wiki.history(record.page.pageId, { limit: input.limit }),
        ctx.signal
      )
      const entries = history.commits.flatMap((commit) => {
        const change = commit.changes.find(
          (candidate) => candidate.after.resourceId === record.page.pageId
        )
        return change === undefined
          ? []
          : [
              {
                timestamp: commit.timestamp,
                actor: commit.actor,
                origin: commit.origin,
                reason: commit.reason,
                action: change.action,
                path: change.after.path,
                restorable: commit.restorable.includes("after")
              }
            ]
      })
      ctx.run.observations.observeIfUnseen(record.page.pageId, record.resource.versionId)
      const source_refs = [pageSource(record, "read")]
      return {
        result:
          entries.length === 0
            ? `No revisions found for ${input.path}.`
            : `Wiki history for ${input.path}\n${entries
                .map(
                  (entry) =>
                    `- ${entry.timestamp} — ${entry.action} — ${entry.reason}${entry.restorable ? "" : " (not restorable)"}`
                )
                .join("\n")}`,
        preview: `${countOf(entries.length, "Wiki revision")}`,
        host: { source_refs },
        data: { source_refs, path: record.resource.path, entries }
      }
    }
  }),

  defineServerTool({
    name: "wiki_restore_page",
    summary: "Brings back an earlier version of a memory page.",
    discovery: { group: "wiki_admin" },
    description:
      "Restore one Wiki page to how it was at a time wiki_page_history lists, while preserving its current path. Read the page or list its history first. A page that was merged into another comes back as its own page; give its old path. Asks by default.",
    parameters: params({
      path: MergedWikiPathSchema,
      at: ChangeTimeSchema.annotate({
        description:
          "Time of the version to bring back, as wiki_page_history lists it. The page returns to how it was at that time."
      })
    }),
    metadata: wikiWriteMeta({
      display_name: "Restore Wiki Page",
      approval_preview: "Restore one Memory page to an earlier version.",
      default_approval: "ask",
      destructive: true
    }),
    approvalPrompt: async (input, ctx) => {
      const snapshot = await loadSnapshot(wiki, ctx.signal)
      const record = requirePage(snapshot, input.path, pageStoredAt)
      if (snapshot.head === null) throw pageNotFound(snapshot, input.path)
      const { expectedVersion, version } = await restoreSource(wiki, record, input.at, ctx)
      if (expectedVersion !== record.resource.versionId)
        throw toolRefusal(
          `${record.resource.path} changed after this run read it. Read it again, then retry.`,
          "Page changed"
        )
      const identity = await writeIdentity(runs, { ...ctx.run, signal: ctx.signal })
      const content = await runWiki(
        wiki.contentToRestore({
          pageId: record.page.pageId,
          version: { commitId: version.commitId, side: "after" },
          head: snapshot.head,
          authority: identity.authority,
          commit: {
            actor: identity.actor,
            origin: identity.origin,
            reason: restoreReason(record.resource.path, version.timestamp)
          }
        }),
        ctx.signal
      )
      return diffCard(
        `Restore ${record.resource.path}`,
        "Bring back this version of the Memory page?",
        "Restore",
        record.resource.path,
        record.page.content,
        content
      )
    },
    execute: async (input, ctx, effects) => {
      const {
        page: restored,
        changed,
        receipt
      } = await changePage({ wiki, runs }, ctx, effects, {
        input,
        path: input.path,
        find: pageStoredAt,
        save: async ({ head, record, writer, run }) => {
          const { expectedVersion, version } = await restoreSource(wiki, record, input.at, ctx)
          const page = await run(
            wiki.restore({
              pageId: record.page.pageId,
              version: { commitId: version.commitId, side: "after" },
              expectedVersion,
              expectedHead: head,
              ...writer(restoreReason(record.resource.path, version.timestamp))
            })
          )
          return { page: { ...page, savedAt: version.timestamp }, before: expectedVersion }
        }
      })
      return withHostReceipt(
        {
          result: changed
            ? `Restored ${restored.path} to its version saved ${restored.savedAt}.`
            : `${restored.path} already matches its version saved ${restored.savedAt}.`,
          preview: changed ? "Wiki page restored" : "Wiki page unchanged",
          data: { page: writtenPageData(restored), restored_from: restored.savedAt, changed }
        },
        receipt
      )
    }
  }),

  defineServerTool({
    name: "wiki_links",
    summary: "Lists one memory page's links and backlinks.",
    discovery: { group: "wiki_upkeep" },
    description:
      "List one Wiki page's outgoing links, with each target's path or unresolved status, and the pages that link to it. A merged path reads the page that replaced it.",
    parameters: params({
      path: MergedWikiPathSchema,
      limit: defaultInt(
        "Maximum links to return in each list (outgoing and backlinks), from 1 to 500. Defaults to 100.",
        100,
        { min: 1, max: 500 }
      )
    }),
    metadata: wikiReadMeta("Wiki Links", "Read links for one Memory page."),
    execute: async (input, ctx) => {
      const snapshot = await loadSnapshot(wiki, ctx.signal)
      const record = requirePage(snapshot, input.path, readablePage)
      const report = await runWiki(wiki.links(record.page.pageId), ctx.signal)
      const paths = new Map(
        snapshot.pages.map((page) => [page.page.pageId, page.resource.path] as const)
      )
      const outgoing = report.outgoing.slice(0, input.limit).map((link) => linkData(link, paths))
      const backlinks = report.backlinks.slice(0, input.limit).map((link) => linkData(link, paths))
      return {
        result: [
          `Wiki links for ${record.resource.path}`,
          `Outgoing (${outgoing.length} of ${report.outgoing.length}):`,
          ...outgoing.map(
            (link) =>
              `- ${link.target_path ?? link.target}${link.heading === null ? "" : `#${link.heading}`}${link.status === WIKI_LINK_STATUS.unresolved ? " (unresolved)" : ""}`
          ),
          `Backlinks (${backlinks.length} of ${report.backlinks.length}):`,
          ...backlinks.map((link) => `- ${link.source_path ?? link.source_page_id}`)
        ].join("\n"),
        preview: `${outgoing.length} outgoing, ${countOf(backlinks.length, "backlink")}`,
        data: {
          page: pageData(record),
          outgoing,
          backlinks,
          outgoing_total: report.outgoing.length,
          backlinks_total: report.backlinks.length,
          links_truncated:
            outgoing.length < report.outgoing.length || backlinks.length < report.backlinks.length
        }
      }
    }
  }),

  defineServerTool({
    name: "wiki_create_directory",
    summary: "Adds a folder to memory.",
    discovery: { group: "wiki_admin" },
    description:
      "Create one managed Wiki directory with a complete README contract. " +
      "The parent must already exist for nested paths. If <path>.md owns the name and is safe to move, " +
      "it becomes <path>/README.md with the same page identity and history. " +
      "Repeating the same contract changes nothing. Asks by default, except in Memory runs.",
    parameters: params({
      path: strField(
        "Relative POSIX directory path without a trailing slash, such as 'people' or 'projects/research'.",
        1,
        4_096
      ),
      body: strField(
        "Complete Markdown contract containing exact ## Purpose, ## Producers, ## Consumers, ## Boundaries, and ## Retention headings with nonempty sections. Add ## Records to describe filenames, dates/timezone, source pointers and lookup conventions.",
        1,
        MAX_WIKI_CONTENT_CHARS
      )
    }),
    metadata: wikiWriteMeta({
      display_name: "Create Wiki Directory",
      approval_preview: "Create a Memory folder.",
      default_approval: "ask",
      scopes: ["memory_capture"],
      unattended_scope: "memory_capture",
      destructive: false
    }),
    execute: async (input, ctx, effects) => {
      const identity = await writeIdentity(runs, { ...ctx.run, signal: ctx.signal })
      const created = await runWiki(
        wiki.createDirectory({
          path: input.path,
          body: input.body,
          authority: identity.authority,
          commit: {
            actor: identity.actor,
            origin: identity.origin,
            reason: `create Wiki directory ${input.path}`
          }
        }),
        ctx.signal
      )
      if (created.changed) effects.applied()
      else effects.unchanged()
      ctx.run.observations.observe(created.page.pageId, created.page.version)
      return {
        ...directoryOutcome(input.path, created.page.path, created.changed, created.adopted),
        data: {
          directory: input.path,
          page: writtenPageData(created.page),
          changed: created.changed,
          adopted: created.adopted
        },
        ...(created.changed ? { host: directoryReceipt(ctx, created.page) } : {})
      }
    }
  }),

  defineServerTool({
    name: "wiki_patch_page",
    summary: "Changes part of a memory page.",
    discovery: { group: "wiki_upkeep" },
    description:
      "Replace one exact text block in an active Wiki page body. The old text must match exactly once; no prior read is needed. " +
      `Aim for ${WIKI_PAGE_BUDGET_CHARS} characters. Condense repetition before splitting; ` +
      "create another page only for a distinct subject or useful reading scope, with a contextual link. " +
      `${STANDING_LIMIT_NOTE} Asks by default, except in Memory runs.`,
    parameters: params({
      path: ActiveWikiPathSchema,
      old_text: strField(
        "Exact current body text to replace. It must occur exactly once.",
        1,
        MAX_WIKI_CONTENT_CHARS
      ),
      new_text: strField(
        "Literal replacement text. Empty removes the matched text.",
        0,
        MAX_WIKI_CONTENT_CHARS
      )
    }),
    metadata: wikiWriteMeta({
      display: [{ fact: "card", value: "page_patch" }],
      display_name: "Patch Wiki Page",
      approval_preview: "Edit part of a Memory page.",
      default_approval: "ask",
      scopes: ["memory_capture"],
      unattended_scope: "memory_capture",
      destructive: true
    }),
    approvalPrompt: async (input, ctx) => {
      const snapshot = await loadSnapshot(wiki, ctx.signal)
      const record = requirePage(snapshot, input.path)
      const body = patchedBody(record, input)
      return diffCard(
        `Update ${record.resource.path}`,
        "Update this Memory page?",
        "Keep",
        record.resource.path,
        record.page.body,
        body
      )
    },
    execute: async (input, ctx, effects) => {
      const { record, page, changed, receipt } = await changePage({ wiki, runs }, ctx, effects, {
        input,
        path: input.path,
        save: async ({ head, record, writer, run }) => {
          const body = patchedBody(record, input)
          if (body === record.page.body) return keptPage(record)
          const [updated] = await run(
            wiki.update({
              edits: [
                {
                  pageId: record.page.pageId,
                  content: formatWikiPage({ ...record.page, body }),
                  expectedVersion: record.resource.versionId
                }
              ],
              expectedHead: head,
              ...writer(`patch wiki page ${record.resource.path}`)
            })
          )
          return { page: updated, before: record.resource.versionId }
        }
      })
      return changed
        ? withHostReceipt(
            {
              result: `Patched ${page.path}.`,
              preview: "Wiki page patched",
              data: { page: writtenPageData(page), changed: true }
            },
            receipt
          )
        : {
            result: `${record.resource.path} already has the requested body.`,
            preview: "Wiki page unchanged",
            data: { page: pageData(record), changed: false }
          }
    }
  }),

  defineServerTool({
    name: "wiki_archive_page",
    summary: "Archives a memory page.",
    discovery: { group: "wiki_admin" },
    description:
      "Recoverably archive one active Wiki page that no other page replaces. Read it first; revision history is retained. When another page now holds its content, use wiki_merge_page instead, so links keep working. Asks by default.",
    parameters: params({ path: ActiveWikiPathSchema }),
    metadata: wikiWriteMeta({
      display_name: "Archive Wiki Page",
      approval_preview: "Archive one Memory page.",
      default_approval: "ask",
      destructive: false
    }),
    execute: async (input, ctx, effects) => {
      const { page: archived, receipt } = await changePage({ wiki, runs }, ctx, effects, {
        input,
        path: input.path,
        save: async ({ head, record, writer, run }) => {
          const expectedVersion = requireObserved(ctx.run, record)
          const archived = await run(
            wiki.archive({
              pageId: record.page.pageId,
              expectedVersion,
              expectedHead: head,
              ...writer(`archive wiki page ${record.resource.path}`)
            })
          )
          return { page: { ...archived, title: record.page.title }, before: expectedVersion }
        }
      })
      return withHostReceipt(
        {
          result: `Archived ${archived.path}.`,
          preview: "Wiki page archived",
          data: { page: archived, changed: true }
        },
        receipt
      )
    }
  }),

  defineServerTool({
    name: "wiki_merge_page",
    summary: "Merges a memory page into another.",
    discovery: { group: "wiki_admin" },
    description:
      "Retire one active Wiki page whose content another page now holds. Read both pages first and move anything unique into the other page before merging. The retired path redirects to the other page, so links keep working, and wiki_restore_page can bring the page back. Asks by default, except in Memory runs.",
    parameters: params({
      path: ActiveWikiPathSchema.annotate({
        description: "Exact path of the page to retire. Its content must already be in `into`."
      }),
      into: ActiveWikiPathSchema.annotate({
        description:
          "Exact path of the active page that now holds the content. The retired path redirects there, so links to it keep working."
      })
    }),
    metadata: wikiWriteMeta({
      display_name: "Merge Wiki Page",
      approval_preview: "Merge one Memory page into another.",
      default_approval: "ask",
      scopes: ["memory_capture"],
      unattended_scope: "memory_capture",
      destructive: false
    }),
    execute: async (input, ctx, effects) => {
      const {
        records: [record, target],
        receipt
      } = await changePages({ wiki, runs }, ctx, effects, {
        input,
        paths: [input.path, input.into],
        save: async ({ head, records: [record, target], writer, run }) => {
          const expectedVersion = requireObserved(ctx.run, record)
          requireObserved(ctx.run, target)
          await run(
            wiki.mergeInto({
              pageId: record.page.pageId,
              targetPageId: target.page.pageId,
              expectedVersion,
              expectedHead: head,
              ...writer(`merge wiki page ${record.resource.path} into ${target.resource.path}`)
            })
          )
          return [{ page: await run(wiki.read(record.page.pageId)), before: expectedVersion }]
        }
      })
      return withHostReceipt(
        {
          result: `Archived ${record.resource.path}; its path now redirects to ${target.resource.path}.`,
          preview: "Wiki page merged",
          data: {
            page: writtenPageData({
              ...target.page,
              path: target.resource.path,
              lifecycle: pageLifecycle(target.page)
            }),
            merged_from: record.resource.path,
            changed: true
          }
        },
        receipt
      )
    }
  }),

  defineServerTool({
    name: "wiki_move_page",
    summary: "Moves or renames a memory page.",
    discovery: { group: "wiki_admin" },
    description:
      "Move one active Wiki page and rewrite exact links to it while preserving identity and content. Read it first. Asks by default.",
    parameters: params({
      path: ActiveWikiPathSchema,
      new_path: strField(
        "New relative POSIX .md path. Page identity, title, aliases, metadata, and body stay unchanged.",
        4,
        4_096
      )
    }),
    metadata: wikiWriteMeta({
      display_name: "Move Wiki Page",
      approval_preview: "Move one Memory page and update links to it.",
      default_approval: "ask",
      destructive: true
    }),
    execute: async (input, ctx, effects) => {
      let rewritten = { links: 0, pages: 0 }
      const { record, page, changed, receipt } = await changePage({ wiki, runs }, ctx, effects, {
        input,
        path: input.path,
        save: async ({ head, record, writer, run }) => {
          if (record.resource.path === input.new_path) return keptPage(record)
          const expectedVersion = requireObserved(ctx.run, record)
          const renamed = await run(
            wiki.rename({
              pageId: record.page.pageId,
              newPath: input.new_path,
              newTitle: record.page.title,
              expectedVersion,
              expectedHead: head,
              ...writer(`move wiki page ${record.resource.path} to ${input.new_path}`)
            })
          )
          rewritten = { links: renamed.linkCount, pages: renamed.pageCount }
          return { page: await run(wiki.read(record.page.pageId)), before: expectedVersion }
        }
      })
      if (!changed)
        return {
          result: `${record.resource.path} is already at the requested path.`,
          preview: "Wiki page unchanged",
          data: { page: pageData(record), changed: false }
        }
      return withHostReceipt(
        {
          result: `Moved ${record.resource.path} to ${page.path}.`,
          preview: "Wiki page moved",
          data: {
            page: writtenPageData(page),
            changed: true,
            rewritten_links: rewritten.links,
            rewritten_pages: rewritten.pages
          }
        },
        receipt
      )
    }
  })
]

export const wikiOperationTools = Effect.gen(function* () {
  return makeWikiOperationTools({
    wiki: yield* Wiki,
    runs: yield* RunQueries,
    embeddings: yield* WikiEmbeddingIndex,
    sessions: yield* SessionQueries
  })
})
