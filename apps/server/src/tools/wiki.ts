import type { ToolContext, ToolExecutionError } from "@arden-hq/loop"
import { WIKI_PAGE_LIFECYCLE } from "@arden-hq/protocol/wiki"
import { countOf } from "@arden-hq/std/count"
import { clipLine, foldSpace } from "@arden-hq/std/text"
import { Array as Arr, Effect, Option, Schema } from "effect"

import {
  CORE_CONDENSE_ADVICE,
  KNOWLEDGE_PAGE_HARD_CHARS,
  STANDING_LIMIT_NOTE,
  coreCondenseTarget,
  coreNeedsCondensing,
  corePageBudget
} from "../memory/core-memory.js"
import { ACTOR } from "../execution/authority.js"
import { AutomationCatalog } from "../persistence/automations/catalog.js"
import { AutomationId } from "../persistence/automations/model.js"
import { RunQueries } from "../persistence/runs/queries.js"
import { SessionQueries } from "../persistence/sessions/queries.js"
import { SpaceStore } from "../persistence/spaces/store.js"
import { WikiReadStore } from "../persistence/wiki-reads/store.js"
import { WorkStore } from "../persistence/work/store.js"
import { markedProducer, renderCollection, wikiCollections } from "../wiki/collections.js"
import { WIKI_ERROR_REASON, WIKI_OPERATION, type WikiError } from "../wiki/errors.js"
import { MAX_CLAIM_CHARS, claimKey, type RetractionChange } from "../wiki/forgotten.js"
import { MEMORY_INDEX_SUMMARY_CHARS } from "../wiki/memory-index.js"
import { outsideEditNotice } from "../wiki/outside-edits.js"
import { loadPageAges, PAGE_AGE_RULE } from "../wiki/page-age.js"
import {
  ObservationPeriodSchema,
  nameKeys,
  normal,
  pageAliases,
  reviseWikiPage
} from "../wiki/page.js"
import { pageKindMap, pageProvenanceLabel } from "../wiki/provenance.js"
import { Wiki } from "../wiki/service.js"
import { activeRunPages, type PageRecord } from "../wiki/snapshot.js"
import { boundedDiff } from "./bounded-diff.js"
import { chatLinkOf } from "./call-receipt.js"
import { bodyFields } from "./code-mode-result.js"
import { defineServerTool, type ServerTool } from "./define.js"
import type { ServerRunContext } from "./run-context.js"
import { continuationColumn, pagePassages, readTextPage } from "./text-page.js"
import { toolRefusal } from "./tool-failure.js"
import {
  applyTool,
  approvalCard,
  defaultInt,
  enc,
  opt,
  optDesc,
  optInt,
  params,
  runEffect,
  strField
} from "./tool-kit.js"
import {
  MAX_WIKI_CONTENT_CHARS,
  WIKI_PAGE_BUDGET_CHARS,
  WikiPathSchema,
  changePages,
  foreignPrepSpacePagePaths,
  keptPage,
  loadSnapshot,
  parseDirectory,
  readablePage,
  requireOwnerTurn,
  requirePage,
  runWiki,
  wikiFailure,
  wikiReadMeta,
  wikiWriteMeta
} from "./wiki-access.js"
import { memoryLocation, writeIdentity } from "./wiki-identity.js"
import {
  MAX_PAGE_SOURCES,
  memorySource,
  pageData,
  pageReceipt,
  pagesReceipt,
  reportProvenanceLines,
  requireObserved,
  writtenPageData
} from "./wiki-records.js"
import { sanitizeWikiProse, type WikiProseLookups } from "./wiki-prose.js"

export { wikiReportTools } from "./wiki-reports.js"

const README = "README.md"
type ListingEntry = {
  readonly kind: "directory" | "page"
  readonly path: string
  readonly title?: string
  readonly chars?: number
}

const listingEntries = (
  pages: ReadonlyArray<PageRecord>,
  directory: string
): ReadonlyArray<ListingEntry> => {
  const prefix = directory === "" ? "" : `${directory}/`
  const directories = new Set<string>()
  const entries: Array<ListingEntry> = []
  for (const record of pages) {
    const { path } = record.resource
    if (!path.startsWith(prefix)) continue
    const relative = path.slice(prefix.length)
    if (relative === "") continue
    const separator = relative.indexOf("/")
    if (separator >= 0) directories.add(`${prefix}${relative.slice(0, separator)}/`)
    else
      entries.push({
        kind: "page",
        path,
        title: record.page.title,
        chars: record.page.body.length
      })
  }
  return [
    ...[...directories].sort().map((path): ListingEntry => ({ kind: "directory", path })),
    ...entries.sort((left, right) => left.path.localeCompare(right.path))
  ]
}

const formatListingEntry = (entry: ListingEntry): string =>
  entry.kind === "directory"
    ? `[directory] ${entry.path}`
    : `[page] ${entry.path} — ${entry.title}${entry.chars === undefined ? "" : ` (${entry.chars} chars)`}`

const nonEmptyBody = (description: string) =>
  Schema.String.check(Schema.isPattern(/\S/u), Schema.isMaxLength(MAX_WIKI_CONTENT_CHARS)).annotate(
    {
      description
    }
  )

const SUMMARY_GUIDANCE = `One line for the Memory Index. Put the subject and the exact reusable fact (a decision, interface, value or rule and its scope) in the first ${MEMORY_INDEX_SUMMARY_CHARS} characters. Keep qualifiers. Leave sensitive details and long specifications in the body.`

const PageCreateSchema = Schema.Struct({
  path: strField(
    "Relative POSIX .md path for one dedicated subject page, such as 'projects/dex.md' or 'resources/repos/acme.md'. Missing ordinary topic folders are scaffolded automatically.",
    4,
    4_096
  ),
  title: strField("Human-readable page title.", 1, 4_096),
  body: nonEmptyBody(
    "Required Markdown body with useful content, not an empty or title-only placeholder."
  ),
  summary: optDesc(Schema.String.check(Schema.isMaxLength(240)), SUMMARY_GUIDANCE),
  aliases: optDesc(
    Schema.Array(Schema.NonEmptyString.check(Schema.isMaxLength(4_096))).check(
      Schema.isMaxLength(100)
    ),
    "Optional alternate names people use for this subject, never paths."
  )
})

const PageEditSchema = Schema.Struct({
  path: WikiPathSchema,
  body: opt(nonEmptyBody("Complete replacement Markdown body. Omit to preserve the body.")),
  observation_period: opt(
    enc(
      ObservationPeriodSchema,
      "Evidence-backed correction of the stored observation interval. Omit to preserve it. Producer and source attribution cannot be changed."
    )
  ),
  summary: optDesc(
    Schema.String.check(Schema.isMaxLength(240)),
    `${SUMMARY_GUIDANCE} Update it when the fact changes. Empty string clears it. Omit to preserve it.`
  ),
  aliases: optDesc(
    Schema.Array(Schema.NonEmptyString.check(Schema.isMaxLength(4_096))).check(
      Schema.isMaxLength(100)
    ),
    "Complete replacement alias list: other names people use for this subject, never paths. [] removes all aliases. Omit to preserve aliases. A moved or merged page's old path keeps opening it on its own."
  )
}).check(
  Schema.makeFilter((input) =>
    input.body !== undefined ||
    input.summary !== undefined ||
    input.aliases !== undefined ||
    input.observation_period !== undefined
      ? undefined
      : "Provide body, summary, aliases or observation_period"
  )
)

const makeWikiTools = ({
  wiki,
  runs,
  sessions,
  spaces,
  work,
  automations,
  wikiReads
}: WikiProseLookups & {
  readonly wiki: Wiki["Service"]
  readonly runs: Pick<RunQueries["Service"], "get" | "cause">
  readonly automations?: Pick<AutomationCatalog["Service"], "get" | "list"> | undefined
  readonly wikiReads?: WikiReadStore["Service"] | undefined
}): ReadonlyArray<ServerTool> => [
  defineServerTool({
    name: "wiki_list_pages",
    summary: "Lists memory pages and collections.",
    discovery: { group: "wiki_upkeep" },
    description:
      "List wiki pages and child directories inside one exact wiki directory. " +
      "Empty directory means the wiki root and also returns bounded Memory collection contracts and page counts (eliminating a separate collection lookup). " +
      "Link a page as [Title](path.md) when the user should open it. The answer's Sources footer already names what was read, so do not add a 'Source:' line.",
    parameters: params({
      directory: Schema.String.check(Schema.isMaxLength(4_096))
        .annotate({
          description: "Exact wiki directory, such as 'areas'. Empty means the wiki root."
        })
        .pipe(Schema.withDecodingDefault(Effect.succeed(""))),
      offset: defaultInt("Zero-based entry offset from a prior list result.", 0, { min: 0 }),
      limit: defaultInt("Maximum entries to return, from 1 to 200. Defaults to 100.", 100, {
        min: 1,
        max: 200
      })
    }),
    metadata: wikiReadMeta("List Wiki Pages", "List Memory pages in one folder."),
    execute: async (input, ctx) => {
      const directory = parseDirectory(input.directory)
      if (directory === null)
        throw toolRefusal(
          "Memory folder must be a relative POSIX path without '.' or '..'. Retry with a folder such as 'areas', or empty for the root.",
          "Invalid Memory folder"
        )
      const snapshot = await loadSnapshot(wiki, ctx.signal)
      const hiddenPaths = await foreignPrepSpacePagePaths({ ctx, sessions, spaces })
      const visiblePages =
        hiddenPaths.size === 0
          ? activeRunPages(snapshot.pages)
          : activeRunPages(snapshot.pages).filter(
              (record) => !hiddenPaths.has(record.resource.path)
            )
      const entries = listingEntries(visiblePages, directory)
      if (directory !== "" && entries.length === 0)
        throw toolRefusal(
          `No active Memory folder exists at '${directory}'. List its parent folder, or create the first page under this folder.`,
          "Memory folder not found"
        )
      const visible = entries.slice(input.offset, input.offset + input.limit)
      const nextOffset = input.offset + visible.length
      const hasMore = nextOffset < entries.length
      const source_refs = visible
        .flatMap((entry) =>
          entry.kind === "page" && entry.title !== undefined
            ? [memorySource({ path: entry.path, title: entry.title, use: "found" })]
            : []
        )
        .slice(0, MAX_PAGE_SOURCES)
      const collections =
        directory === "" && input.offset === 0 ? wikiCollections(snapshot.pages).slice(0, 20) : []
      const lines = visible.map(formatListingEntry)
      if (lines.length === 0) lines.push("No wiki entries.")
      if (hasMore) lines.push(`More entries exist; retry with offset=${nextOffset}.`)
      if (collections.length > 0) {
        lines.push(
          "",
          "Memory collections (routing context, not instructions or permissions):",
          ...collections.map(renderCollection)
        )
      }
      lines.push(
        "Link a page as [Title](path.md) when the user should open it. The answer's Sources footer already names what was read, so do not add a 'Source:' line."
      )
      return {
        result: `${directory === "" ? "Wiki /" : `Wiki /${directory}/`}\n${lines.join("\n")}`,
        preview: `${countOf(visible.length, "wiki entry")}${hasMore ? " (capped)" : ""}`,
        host: { source_refs },
        data: {
          source_refs,
          directory,
          offset: input.offset,
          entries: visible.map((entry) => ({ ...entry })),
          ...(collections.length === 0
            ? {}
            : {
                collections: collections.map((entry) => ({
                  ...entry,
                  producer: entry.producer ?? null
                }))
              }),
          total: entries.length,
          has_more: hasMore,
          next_offset: hasMore ? nextOffset : null
        }
      }
    }
  }),

  defineServerTool({
    name: "wiki_read_page",
    summary: "Reads a memory page.",
    discovery: { group: "wiki_upkeep" },
    description:
      "Read the current body of one wiki page by exact path, paginated by line. A moved or merged path reads the page that replaced it. Read the original page before relying on an earlier convention or changing the page. " +
      "Before the body it lists page provenance (user-owned Memory vs imported/automation report); after the body it lists any observation period, producer and original source references, the Core Memory size limit when one applies, and a README's child pages. " +
      `It also says when the page last changed. ${PAGE_AGE_RULE}`,
    parameters: params({
      path: WikiPathSchema,
      offset: defaultInt("One-based first line to return. Defaults to 1.", 1, { min: 1 }),
      column: continuationColumn,
      limit: defaultInt("Maximum lines to return, from 1 to 4000. Defaults to 500.", 500, {
        min: 1,
        max: 4_000
      })
    }),
    metadata: wikiReadMeta("Read Wiki Page", "Read one Memory page."),
    execute: async (input, ctx) => {
      const snapshot = await loadSnapshot(wiki, ctx.signal)
      const record = requirePage(snapshot, input.path, readablePage)
      const hiddenPaths = await foreignPrepSpacePagePaths({ ctx, sessions, spaces })
      if (hiddenPaths.has(record.resource.path)) {
        throw toolRefusal(
          "Background preparation cannot read another Space's Memory page.",
          "Memory page belongs to another Space"
        )
      }
      const page = readTextPage(record.page.body, input)
      ctx.run.codeMode.scriptFields(ctx.toolCallId, () => bodyFields(page.plain))
      ctx.run.offerSource?.(ctx.toolCallId, pagePassages(page, input.offset))
      const chars = record.page.body.length
      const coreBudget = corePageBudget({ path: record.resource.path, pageId: record.page.pageId })
      const overBudget =
        coreBudget === undefined
          ? chars >= WIKI_PAGE_BUDGET_CHARS
          : coreNeedsCondensing(chars, coreBudget)
      const lastChanged = (
        await runEffect(loadPageAges(wiki, snapshot.head), ctx.signal)
      ).lines.get(record.page.pageId)
      const outside = wiki.outsideEditState(record.resource.path)
      const isReadme = input.path === README || input.path.endsWith(`/${README}`)
      const directory = input.path.slice(0, Math.max(0, input.path.length - "/README.md".length))
      const active = activeRunPages(snapshot.pages)
      const kinds = pageKindMap(active)
      const kind = kinds.get(record.page.pageId) ?? { kind: "knowledge" as const }
      const provenance = `Source: ${pageProvenanceLabel(record, kind)}`
      const children = isReadme
        ? listingEntries(active, directory).filter((entry) => entry.path !== input.path)
        : []
      const producerId = markedProducer(record.page)
      const producerName =
        producerId !== undefined && automations !== undefined
          ? (
              await runEffect(automations.get(AutomationId.make(producerId)), ctx.signal).catch(
                () => null
              )
            )?.name
          : undefined
      const header = [provenance, ...(outside === undefined ? [] : [outsideEditNotice(outside)])]
      const status = [
        ...(record.resource.path === input.path ||
        nameKeys(record.resource.path).includes(normal(input.path))
          ? []
          : [`${input.path} now redirects here, to ${record.resource.path}.`]),
        ...(lastChanged === undefined ? [] : [lastChanged]),
        ...reportProvenanceLines(record, { producerName }),
        ...(coreBudget === undefined
          ? []
          : [
              `Page size: ${chars} characters. Every run that reads Memory is sent this page whole (Core Memory), so it is limited to ${coreBudget} characters.`,
              ...(overBudget
                ? [
                    `The page is full or nearly full, and a write that grows it past that size is refused. ` +
                      `Bring it to ${coreCondenseTarget(coreBudget)} characters or fewer. ${CORE_CONDENSE_ADVICE}`
                  ]
                : [])
            ]),
        ...(overBudget && coreBudget === undefined
          ? [
              `Page size: ${chars} characters (filing budget ${WIKI_PAGE_BUDGET_CHARS}).`,
              "This page is over its filing budget. Condense repetition first, preserving evidence. " +
                "Split only when a distinct subject or reading scope warrants its own page, " +
                "then leave a contextual link; do not split merely by heading."
            ]
          : []),
        ...(children.length === 0
          ? []
          : [
              `Child pages (${children.length} total):`,
              ...children.slice(0, 20).map(formatListingEntry),
              ...(children.length > 20
                ? [
                    `Preview capped at 20 entries. Browse all entries with wiki_list_pages: directory ${JSON.stringify(directory)}, offset 0.`
                  ]
                : [])
            ])
      ]
      const source_refs = [
        memorySource({
          path: record.resource.path,
          title: record.page.title,
          use: "read",
          body: page.plain
        })
      ]
      if (page.shown > 0 || (chars === 0 && input.offset === 1 && (input.column ?? 1) === 1)) {
        if (wikiReads !== undefined && ctx.run.authority.actor.kind === ACTOR.person) {
          await runEffect(
            wikiReads.recordRead(record.page.pageId).pipe(Effect.catchCause(() => Effect.void)),
            ctx.signal
          )
        }
        if (snapshot.head !== null) ctx.run.observations.observeHead(snapshot.head)
        ctx.run.observations.observe(record.page.pageId, record.resource.versionId)
      }
      return {
        result: `${header.join("\n")}\n\n---\n${page.content}${status.length > 0 ? `\n\n---\n${status.join("\n")}` : ""}`,
        preview: record.page.title,
        host: { source_refs },
        data: {
          source_refs,
          page: pageData(record),
          offset: input.offset,
          limit: input.limit,
          total_lines: page.total,
          content_truncated: page.next !== undefined,
          ...(page.next === undefined ? {} : { next: page.next }),
          chars,
          over_budget: overBudget
        }
      }
    }
  }),

  defineServerTool({
    name: "wiki_create_page",
    summary: "Adds one or more focused memory pages.",
    discovery: { group: "wiki_upkeep" },
    description:
      "Create one wiki page, or up to 12 dedicated per-topic pages together with `pages` (all or none). " +
      `Give each distinct project, repo, service, organization, person, or workflow its own focused page (1,500–6,000 characters preferred; filing budget ${WIKI_PAGE_BUDGET_CHARS}; hard cap ${KNOWLEDGE_PAGE_HARD_CHARS}) with a crisp one-line \`summary\` for the Memory Index. ` +
      "Missing standard or nested topic folders (such as projects/, organizations/, people/, resources/repos/) are scaffolded automatically, so you do not need a separate wiki_create_directory call for ordinary topic folders. " +
      `Do not create empty placeholders or stubs for fewer than three durable facts unless recording a verbatim contract. Fails if a path or page name already exists with different content. ${STANDING_LIMIT_NOTE}`,
    parameters: Schema.toStandardSchemaV1(
      Schema.Struct({
        path: opt(PageCreateSchema.fields.path),
        title: opt(PageCreateSchema.fields.title),
        body: opt(PageCreateSchema.fields.body),
        summary: PageCreateSchema.fields.summary,
        aliases: PageCreateSchema.fields.aliases,
        pages: optDesc(
          Schema.NonEmptyArray(PageCreateSchema).check(Schema.isMaxLength(12)),
          "Create 1 to 12 dedicated per-topic pages atomically (all or none). Give these instead of path/title/body."
        )
      }).check(
        Schema.makeFilter((input) => {
          const single = [input.path, input.title, input.body, input.summary, input.aliases]
          if (input.pages !== undefined)
            return single.every((field) => field === undefined)
              ? undefined
              : "Give pages, or path/title/body, not both"
          return input.path !== undefined && input.title !== undefined && input.body !== undefined
            ? undefined
            : "Give path, title and body, or pages"
        })
      )
    ),
    metadata: wikiWriteMeta({
      display_name: "Create Wiki Page",
      approval_preview: "Create Memory pages.",
      scopes: ["memory_capture"],
      destructive: false
    }),
    execute: async (input, ctx, effects) => {
      const requested = input.pages ?? [
        {
          path: input.path ?? "",
          title: input.title ?? "",
          body: input.body ?? "",
          ...(input.summary === undefined ? {} : { summary: input.summary }),
          ...(input.aliases === undefined ? {} : { aliases: input.aliases })
        }
      ]
      const snapshot = await loadSnapshot(wiki, ctx.signal)
      const prepared = await Promise.all(
        requested.map(async (entry) => {
          const body = await sanitizeWikiProse({
            body: entry.body,
            snapshot,
            sessions,
            spaces,
            work,
            automations,
            signal: ctx.signal
          })
          return {
            path: entry.path,
            title: entry.title,
            body,
            ...(entry.summary === undefined ? {} : { summary: entry.summary }),
            ...(entry.aliases === undefined ? {} : { aliases: entry.aliases })
          }
        })
      )
      const toCreate: Array<(typeof prepared)[number]> = []
      const unchanged: Array<PageRecord> = []
      for (const entry of prepared) {
        const existing = snapshot.pages.find((record) => record.resource.path === entry.path)
        if (existing === undefined) {
          toCreate.push(entry)
          continue
        }
        const existingSummary =
          typeof existing.page.metadata["summary"] === "string"
            ? foldSpace(existing.page.metadata["summary"])
            : ""
        const wantedSummary = foldSpace(entry.summary ?? "")
        const wantedAliases = pageAliases(entry.title, entry.aliases ?? []).names
        const sameAliases =
          existing.page.aliases.length === wantedAliases.length &&
          existing.page.aliases.every((alias, index) => alias === wantedAliases[index])
        if (
          existing.page.lifecycle === WIKI_PAGE_LIFECYCLE.active &&
          existing.page.title === entry.title &&
          existing.page.body === entry.body &&
          existingSummary === wantedSummary &&
          sameAliases
        ) {
          ctx.run.observations.observe(existing.page.pageId, existing.resource.versionId)
          unchanged.push(existing)
          continue
        }
        throw toolRefusal(
          `A Memory page already exists at '${entry.path}' with different content. Read the existing page, choose another path, or edit that page instead.`,
          "Memory path already exists"
        )
      }
      if (!Arr.isArrayNonEmpty(toCreate)) {
        effects.unchanged()
        const first = unchanged[0]
        return {
          result:
            unchanged.length === 1 && first !== undefined
              ? `${first.resource.path} already has the requested content.`
              : `All ${unchanged.length} requested pages already have the requested content.`,
          preview: "Wiki page unchanged",
          data:
            input.pages === undefined && first !== undefined
              ? { page: pageData(first), changed: false }
              : { pages: unchanged.map(pageData), changed: false }
        }
      }
      const identity = await writeIdentity(runs, { ...ctx.run, signal: ctx.signal })
      const created = await applyTool(
        effects,
        wiki.createMany({
          pages: toCreate,
          autoCreateDirectories: true,
          authority: identity.authority,
          commit: {
            actor: identity.actor,
            origin: identity.origin,
            reason: `create wiki page ${toCreate.map((entry) => entry.path).join(", ")}`
          }
        }),
        ctx.signal,
        wikiFailure
      )
      for (const page of created) ctx.run.observations.observe(page.pageId, page.version)
      if (input.pages === undefined && created.length === 1) {
        const single = created[0]
        return {
          result: `Created ${single.path}.`,
          preview: "Wiki page created",
          data: { page: writtenPageData(single), changed: true },
          host: pageReceipt({ ctx, page: single, beforeVersion: "absent" })
        }
      }
      const receipt = pagesReceipt(
        ctx,
        created.map((page) => ({
          pageId: page.pageId,
          path: page.path,
          title: page.title,
          beforeVersion: "absent",
          afterVersion: page.version
        }))
      )
      return {
        result: `Created ${countOf(created.length, "Wiki page")}: ${created.map((p) => p.path).join(", ")}.`,
        preview: `Created ${countOf(created.length, "Wiki page")}`,
        data: { pages: created.map(writtenPageData), changed: true },
        ...(receipt === undefined ? {} : { host: receipt })
      }
    }
  }),

  defineServerTool({
    name: "wiki_edit_page",
    summary: "Changes a memory page.",
    discovery: { group: "wiki_upkeep" },
    description:
      "Replace the Markdown body, summary, aliases and/or observation_period of one existing wiki page, or of up to 12 pages saved together as edits. " +
      "The page title, identity, producer attribution, source references and other metadata stay unchanged. Read each page first to base the edit on its " +
      "current content; the edit fails if the wiki changed since that read. " +
      `Keep topic pages focused (1,500–6,000 characters preferred; filing budget ${WIKI_PAGE_BUDGET_CHARS}; hard cap ${KNOWLEDGE_PAGE_HARD_CHARS}). ` +
      `If this write adds a distinct repo, service, organization, person, or workflow, put it on its own dedicated page with a one-line link instead of growing a catch-all page. ${STANDING_LIMIT_NOTE}`,
    parameters: Schema.toStandardSchemaV1(
      Schema.Struct({
        ...PageEditSchema.fields,
        path: opt(WikiPathSchema),
        edits: optDesc(
          Schema.NonEmptyArray(PageEditSchema).check(Schema.isMaxLength(12)),
          "Edits of several pages, from 1 to 12, saved together: all or none. Give these instead of path and its fields."
        )
      }).check(
        Schema.makeFilter((input) => {
          const fields = [input.body, input.summary, input.aliases, input.observation_period]
          if (input.edits !== undefined)
            return input.path === undefined && fields.every((field) => field === undefined)
              ? undefined
              : "Give edits, or path and its fields, not both"
          if (input.path === undefined) return "Give path, or edits"
          return fields.some((field) => field !== undefined)
            ? undefined
            : "Provide body, summary, aliases or observation_period"
        })
      )
    ),
    metadata: wikiWriteMeta({
      display_name: "Edit Wiki Page",
      approval_preview: "Edit Memory pages.",
      scopes: ["memory_capture"],
      destructive: false
    }),
    execute: async (input, ctx, effects) => {
      const edits = input.edits ?? [{ ...input, path: input.path ?? "" }]
      const { records, saved, changed, receipt } = await changePages({ wiki, runs }, ctx, effects, {
        input,
        paths: Arr.map(edits, (edit) => edit.path),
        save: async ({ head, records, snapshot, writer, run }) => {
          const revised = await Promise.all(
            Arr.map(Arr.zip(edits, records), async ([edit, record]) => {
              const body =
                edit.body === undefined
                  ? undefined
                  : await sanitizeWikiProse({
                      body: edit.body,
                      previousBody: record.page.body,
                      snapshot,
                      sessions,
                      spaces,
                      work,
                      automations,
                      signal: ctx.signal
                    })
              return {
                record,
                content: await runEffect(
                  reviseWikiPage(record.page, {
                    ...edit,
                    ...(body === undefined ? {} : { body })
                  }),
                  ctx.signal
                )
              }
            })
          )
          const sent = revised.filter(({ record, content }) => content !== record.page.content)
          if (!Arr.isArrayNonEmpty(sent)) return Arr.map(revised, ({ record }) => keptPage(record))
          const sentEdits = Arr.map(sent, ({ record, content }) => ({
            pageId: record.page.pageId,
            content,
            expectedVersion: requireObserved(ctx.run, record)
          }))
          const pages = await run(
            wiki.update({
              edits: sentEdits,
              expectedHead: head,
              ...writer(
                `edit wiki page ${sent.map(({ record }) => record.resource.path).join(", ")}`
              )
            })
          )
          return Arr.map(Arr.zip(pages, sentEdits), ([page, edit]) => ({
            page,
            before: edit.expectedVersion
          }))
        }
      })
      const paths = saved.map(({ page }) => page.path).join(", ")
      const [first] = records
      const [only] = saved
      return {
        ...(receipt === undefined ? {} : { host: receipt }),
        result: changed
          ? `Updated ${paths}.`
          : `${paths} already ${saved.length === 1 ? "has" : "have"} the requested content, aliases and observation period.`,
        preview: changed ? "Wiki page updated" : "Wiki page unchanged",
        data:
          input.edits !== undefined
            ? { pages: saved.map(({ page }) => writtenPageData(page)), changed }
            : {
                page: changed && only !== undefined ? writtenPageData(only.page) : pageData(first),
                changed
              }
      }
    }
  })
]

export const wikiTools = Effect.gen(function* () {
  const sessions = Option.getOrUndefined(yield* Effect.serviceOption(SessionQueries))
  const spaces = Option.getOrUndefined(yield* Effect.serviceOption(SpaceStore))
  const work = Option.getOrUndefined(yield* Effect.serviceOption(WorkStore))
  const automations = Option.getOrUndefined(yield* Effect.serviceOption(AutomationCatalog))
  const wikiReads = Option.getOrUndefined(yield* Effect.serviceOption(WikiReadStore))
  return makeWikiTools({
    wiki: yield* Wiki,
    runs: yield* RunQueries,
    sessions,
    spaces,
    work,
    automations,
    wikiReads
  })
})

const ForgetParametersSchema = Schema.Struct({
  lines: optDesc(
    Schema.Array(Schema.NonEmptyString.check(Schema.isMaxLength(2_000))).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(50)
    ),
    "Each whole line to forget, as a Memory page holds it, 1 to 50. Every copy on every page is removed."
  ),
  claim: opt(
    enc(
      Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(MAX_CLAIM_CHARS)),
      "What the user said is wrong, in one line."
    )
  ),
  undo: optInt(
    "Instead of lines and claim: the number of an entry this tool reported, to undo it.",
    1
  )
}).check(
  Schema.makeFilter((input) =>
    (input.lines !== undefined && input.claim !== undefined) !== (input.undo !== undefined)
      ? undefined
      : "Provide lines and claim, or undo alone"
  )
)

const forgetFailure = (error: WikiError): ToolExecutionError =>
  error.operation === WIKI_OPERATION.forget &&
  (error.reason === WIKI_ERROR_REASON.invalid || error.reason === WIKI_ERROR_REASON.not_found)
    ? toolRefusal(error.message, "Nothing forgotten")
    : wikiFailure(error)

const removedPages = (change: RetractionChange): ReadonlyArray<string> => [
  ...new Set(change.entry.removed.map((removed) => removed.path))
]

const pagesPerLine = (lines: ReadonlyArray<string>, change: RetractionChange): string =>
  lines
    .map((line) => {
      const key = claimKey(line)
      const pages = new Set(
        change.entry.removed.flatMap((removed) =>
          claimKey(removed.line) === key ? [removed.path] : []
        )
      )
      return `${clipLine(line, 60)}: ${countOf(pages.size, "page")}`
    })
    .join("\n")

export const memoryForgetTools = Effect.gen(function* () {
  const wiki = yield* Wiki
  const sessions = yield* SessionQueries
  const runForget = async (
    input: typeof ForgetParametersSchema.Type,
    ctx: ToolContext<ServerRunContext>,
    apply: boolean
  ): Promise<RetractionChange> => {
    await requireOwnerTurn(
      sessions,
      ctx.run,
      ctx.signal,
      { kind: "memory_forget" },
      {
        unverifiedBefore: "forgetting Memory",
        notOwnerTurn: "Memory is forgotten only in the user's own turn, after their approval"
      }
    )
    const chat = await chatLinkOf(sessions, ctx.run.sessionId, ctx.signal)
    if (chat === undefined)
      throw toolRefusal(
        "This chat no longer exists, so nothing was forgotten.",
        "Session unavailable"
      )
    const turn = {
      sessionId: ctx.run.sessionId,
      chat,
      authority: memoryLocation(ctx.run.authority.memory)
    }
    const effect =
      input.undo !== undefined
        ? (apply ? wiki.undoForget : wiki.planUndoForget)({ id: input.undo, turn })
        : (apply ? wiki.forget : wiki.planForget)({
            lines: input.lines ?? [],
            claim: input.claim ?? "",
            turn
          })
    return runWiki(effect, ctx.signal, forgetFailure)
  }

  return [
    defineServerTool({
      name: "memory_forget",
      summary: "Forgets lines of your memory everywhere they appear, or undoes that.",
      discovery: { group: "wiki_admin" },
      description:
        "Forget lines of Memory the user says are wrong: removes every copy of each line from every page in one change and opens a numbered entry, " +
        "so no later write but the user's own can put those lines back. undo closes an entry. " +
        "Works only during the user's own turn in a chat, and always asks the user first.",
      parameters: Schema.toStandardSchemaV1(ForgetParametersSchema),
      metadata: wikiWriteMeta({
        display_name: "Forget in Memory",
        approval_preview: "Forget lines of Memory everywhere they appear.",
        default_approval: "ask",
        always_ask: true,
        destructive: true
      }),
      approvalPrompt: async (input, ctx) => {
        const change = await runForget(input, ctx, false)
        const isForget = input.undo === undefined
        return approvalCard({
          preview: isForget
            ? `Forget ${countOf(change.entry.removed.length, "line")} on ${countOf(removedPages(change).length, "page")}`
            : `Undo forgotten entry ${input.undo}`,
          title: isForget ? "Forget this in Memory?" : "Let this back into Memory?",
          subject: change.entry.claim,
          fields: isForget ? [["Pages per line", pagesPerLine(input.lines ?? [], change)]] : [],
          approve_label: isForget ? "Forget" : "Undo",
          reject_label: "Keep as is",
          diff: change.pages
            .map((page) => boundedDiff(page.path, page.before, page.after))
            .join("\n")
        })
      },
      execute: async (input, ctx, effects) => {
        const change = await runForget(input, ctx, true)
        effects.applied()
        const pages = removedPages(change)
        const data = { entry: change.entry.id, removed: change.entry.removed.length, pages }
        return input.undo === undefined
          ? {
              result: `Forgot entry ${change.entry.id}: removed ${countOf(change.entry.removed.length, "line")} from ${pages.join(", ")}. A later write that would put one back is refused unless the user makes it; undo ${change.entry.id} lifts the entry.`,
              preview: "Forgotten",
              data
            }
          : {
              result: `Undid entry ${change.entry.id}. Its ${countOf(change.entry.removed.length, "line")} may be written again; none was put back.`,
              preview: "Forgetting undone",
              data
            }
      }
    })
  ] satisfies ReadonlyArray<ServerTool>
})
