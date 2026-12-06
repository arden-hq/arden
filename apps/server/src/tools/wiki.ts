import type { ToolContext, ToolExecutionError } from "@arden-hq/loop"
import { RUN_ORIGIN } from "@arden-hq/protocol/runs"
import { WIKI_PAGE_LIFECYCLE } from "@arden-hq/protocol/wiki"
import { countOf } from "@arden-hq/std/count"
import { clipLine, cutText } from "@arden-hq/std/text"
import { Array as Arr, Effect, Option, Schema } from "effect"

import {
  CORE_CONDENSE_ADVICE,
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
import { GLOBAL_WIKI_LOCATION_AUTHORITY } from "../wiki/authority.js"
import {
  directorySections,
  markedProducer,
  renderCollection,
  wikiCollections
} from "../wiki/collections.js"
import { WIKI_ERROR_REASON, WIKI_OPERATION, type WikiError } from "../wiki/errors.js"
import { MAX_CLAIM_CHARS, claimKey, type RetractionChange } from "../wiki/forgotten.js"
import { outsideEditNotice } from "../wiki/outside-edits.js"
import { loadPageAges, PAGE_AGE_RULE } from "../wiki/page-age.js"
import { WikiReportContentSchema } from "../wiki/page-change.js"
import { ObservationPeriodSchema, nameKeys, normal, reviseWikiPage } from "../wiki/page.js"
import { Wiki } from "../wiki/service.js"
import { activeRunPages, type PageRecord } from "../wiki/snapshot.js"
import { resolveAutomation } from "./automation-records.js"
import { boundedDiff } from "./bounded-diff.js"
import { chatLinkOf } from "./call-receipt.js"
import { bodyFields } from "./code-mode-result.js"
import { defineServerTool, type ServerTool } from "./define.js"
import type { ServerRunContext } from "./run-context.js"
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
  readTextPage,
  runEffect,
  strField
} from "./tool-kit.js"
import {
  MAX_WIKI_CONTENT_CHARS,
  WIKI_PAGE_BUDGET_CHARS,
  WikiPathSchema,
  changePages,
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
import {
  agentOrigin,
  memoryLocation,
  readRunCause,
  readWikiRun,
  writeIdentity
} from "./wiki-identity.js"
import {
  MAX_PAGE_SOURCES,
  directoryReceipt,
  memorySource,
  pageData,
  pageReceipt,
  reportProvenanceLines,
  requireObserved,
  writtenPageData
} from "./wiki-records.js"
import { assertCleanWikiSources, sanitizeWikiProse, type WikiProseLookups } from "./wiki-prose.js"

const README = "README.md"
type ListingEntry = {
  readonly kind: "directory" | "page"
  readonly path: string
  readonly title?: string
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
    else entries.push({ kind: "page", path, title: record.page.title })
  }
  return [
    ...[...directories].sort().map((path): ListingEntry => ({ kind: "directory", path })),
    ...entries.sort((left, right) => left.path.localeCompare(right.path))
  ]
}

const formatListingEntry = (entry: ListingEntry): string =>
  entry.kind === "directory" ? `[directory] ${entry.path}` : `[page] ${entry.path} — ${entry.title}`

const boundedBody = (body: string, offset: number, limit: number) => {
  const page = readTextPage(body, { offset, limit })
  const sliced = page.content
  const truncatedByChars = sliced.length > MAX_WIKI_CONTENT_CHARS
  return {
    content: truncatedByChars
      ? cutText(sliced, MAX_WIKI_CONTENT_CHARS, {
          suffix: `\n[truncated at ${MAX_WIKI_CONTENT_CHARS} characters]`
        })
      : [sliced, page.notice].filter(Boolean).join("\n\n"),
    text: sliced,
    totalLines: page.total,
    truncated: truncatedByChars || page.hasMore
  }
}

const nonEmptyBody = (description: string) =>
  Schema.String.check(Schema.isPattern(/\S/u), Schema.isMaxLength(MAX_WIKI_CONTENT_CHARS)).annotate(
    {
      description
    }
  )

const PageEditSchema = Schema.Struct({
  path: WikiPathSchema,
  body: opt(nonEmptyBody("Complete replacement Markdown body. Omit to preserve the body.")),
  observation_period: opt(
    enc(
      ObservationPeriodSchema,
      "Evidence-backed correction of the stored observation interval. Omit to preserve it. Producer and source attribution cannot be changed."
    )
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
    input.aliases !== undefined ||
    input.observation_period !== undefined
      ? undefined
      : "Provide body, aliases or observation_period"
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
      const entries = listingEntries(activeRunPages(snapshot.pages), directory)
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
    discovery: "always_loaded",
    description:
      "Read the current body of one wiki page by exact path, paginated by line. A moved or merged path reads the page that replaced it. This read is what wiki_edit_page, wiki_move_page, wiki_archive_page, wiki_merge_page and wiki_restore_page require first. " +
      "After the body it lists any observation period, producer and original source references, the Core Memory size limit when one applies, and a README's child pages. " +
      `It also says when the page last changed. ${PAGE_AGE_RULE}`,
    parameters: params({
      path: WikiPathSchema,
      offset: defaultInt("One-based first line to return. Defaults to 1.", 1, { min: 1 }),
      limit: defaultInt("Maximum lines to return, from 1 to 4000. Defaults to 500.", 500, {
        min: 1,
        max: 4_000
      })
    }),
    metadata: wikiReadMeta("Read Wiki Page", "Read one Memory page."),
    execute: async (input, ctx) => {
      const snapshot = await loadSnapshot(wiki, ctx.signal)
      const record = requirePage(snapshot, input.path, readablePage)
      if (wikiReads !== undefined && ctx.run.authority.actor.kind === ACTOR.person) {
        await runEffect(
          wikiReads.recordRead(record.page.pageId).pipe(Effect.catchCause(() => Effect.void)),
          ctx.signal
        )
      }
      if (snapshot.head !== null) ctx.run.observations.observeHead(snapshot.head)
      ctx.run.observations.observe(record.page.pageId, record.resource.versionId)
      const { content, text, totalLines, truncated } = boundedBody(
        record.page.body,
        input.offset,
        input.limit
      )
      ctx.run.codeMode.scriptFields(ctx.toolCallId, () => bodyFields(text))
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
      const children = isReadme
        ? listingEntries(activeRunPages(snapshot.pages), directory).filter(
            (entry) => entry.path !== input.path
          )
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
      const status = [
        ...(record.resource.path === input.path ||
        nameKeys(record.resource.path).includes(normal(input.path))
          ? []
          : [`${input.path} now redirects here, to ${record.resource.path}.`]),
        ...(lastChanged === undefined ? [] : [lastChanged]),
        ...(outside === undefined ? [] : [outsideEditNotice(outside)]),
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
          body: record.page.body
        })
      ]
      return {
        result: `${content}\n\n---\n${status.join("\n")}`,
        preview: record.page.title,
        host: { source_refs },
        data: {
          source_refs,
          page: pageData(record),
          offset: input.offset,
          limit: input.limit,
          total_lines: totalLines,
          content_truncated: truncated,
          chars,
          over_budget: overBudget
        }
      }
    }
  }),

  defineServerTool({
    name: "wiki_create_page",
    summary: "Adds a memory page.",
    discovery: { group: "wiki_upkeep" },
    description:
      "Create a new wiki page at an exact relative POSIX .md path inside an existing wiki directory. " +
      `Read the root and target directory README, search for an existing owner, and supply useful content. Keep knowledge pages concise (target ${WIKI_PAGE_BUDGET_CHARS} chars; hard cap 28,000 chars). Do not create empty placeholders. Fails if the path or page name already exists, unless that page already has exactly this title and body; then nothing changes. ${STANDING_LIMIT_NOTE}`,
    parameters: params({
      path: strField(
        "Relative POSIX .md path inside an existing wiki directory, or a root profile page named in the tool description.",
        4,
        4_096
      ),
      title: strField("Human-readable page title.", 1, 4_096),
      body: nonEmptyBody(
        "Required Markdown body with useful content, not an empty or title-only placeholder."
      )
    }),
    metadata: wikiWriteMeta({
      display_name: "Create Wiki Page",
      approval_preview: "Create a new Memory page.",
      scopes: ["memory_capture"],
      destructive: false
    }),
    execute: async (input, ctx, effects) => {
      const snapshot = await loadSnapshot(wiki, ctx.signal)
      const body = await sanitizeWikiProse({
        body: input.body,
        snapshot,
        sessions,
        spaces,
        work,
        automations,
        signal: ctx.signal
      })
      const existing = snapshot.pages.find((record) => record.resource.path === input.path)
      if (existing !== undefined) {
        if (
          existing.page.lifecycle === WIKI_PAGE_LIFECYCLE.active &&
          existing.page.title === input.title &&
          existing.page.body === body
        ) {
          ctx.run.observations.observe(existing.page.pageId, existing.resource.versionId)
          effects.unchanged()
          return {
            result: `${input.path} already has the requested content.`,
            preview: "Wiki page unchanged",
            data: { page: pageData(existing), changed: false }
          }
        }
        throw toolRefusal(
          `A Memory page already exists at '${input.path}' with different content. Read the existing page, choose another path, or edit that page instead.`,
          "Memory path already exists"
        )
      }
      const identity = await writeIdentity(runs, { ...ctx.run, signal: ctx.signal })
      const created = await applyTool(
        effects,
        wiki.create({
          path: input.path,
          title: input.title,
          body,
          authority: identity.authority,
          commit: {
            actor: identity.actor,
            origin: identity.origin,
            reason: `create wiki page ${input.path}`
          }
        }),
        ctx.signal,
        wikiFailure
      )
      ctx.run.observations.observe(created.pageId, created.version)
      return {
        result: `Created ${created.path}.`,
        preview: "Wiki page created",
        data: { page: writtenPageData(created), changed: true },
        host: pageReceipt({ ctx, page: created, beforeVersion: "absent" })
      }
    }
  }),

  defineServerTool({
    name: "wiki_edit_page",
    summary: "Changes a memory page.",
    discovery: { group: "wiki_upkeep" },
    description:
      "Replace the Markdown body, aliases and/or observation_period of one existing wiki page, or of up to 12 pages saved together as edits. " +
      "The page title, identity, producer attribution, source references and other metadata stay unchanged. Read each page first to base the edit on its " +
      "current content; the edit fails if the wiki changed since that read. " +
      `Aim for ${WIKI_PAGE_BUDGET_CHARS} characters. Condense repetition before splitting; ` +
      `create another page only for a distinct subject or useful reading scope, with a contextual link. ${STANDING_LIMIT_NOTE}`,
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
          const fields = [input.body, input.aliases, input.observation_period]
          if (input.edits !== undefined)
            return input.path === undefined && fields.every((field) => field === undefined)
              ? undefined
              : "Give edits, or path and its fields, not both"
          if (input.path === undefined) return "Give path, or edits"
          return fields.some((field) => field !== undefined)
            ? undefined
            : "Provide body, aliases or observation_period"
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

export const wikiReportTools = Effect.gen(function* () {
  const wiki = yield* Wiki
  const runs = yield* RunQueries
  const automations = yield* AutomationCatalog
  const sessions = Option.getOrUndefined(yield* Effect.serviceOption(SessionQueries))
  const spaces = Option.getOrUndefined(yield* Effect.serviceOption(SpaceStore))
  const work = Option.getOrUndefined(yield* Effect.serviceOption(WorkStore))
  return [
    defineServerTool({
      name: "wiki_create_directory",
      summary: "Adds a folder to memory.",
      discovery: { group: "wiki_admin" },
      description:
        "Create one managed Wiki directory with a complete README contract, or bind an empty directory to a personal Automation for managed reports by supplying automation_ref. " +
        "The parent must already exist for nested paths. If <path>.md owns the name and is safe to move, it becomes <path>/README.md with the same page identity and history. " +
        "When automation_ref is given, works only in a chat with the user, requires a nonempty ## Records section, and enables wiki_publish_report for that Automation. " +
        "Repeating the same contract changes nothing. Asks by default, except in Memory runs.",
      parameters: params({
        path: strField(
          "Relative POSIX directory path without a trailing slash, such as 'people', 'projects/research', or 'sources/activity'.",
          1,
          4_096
        ),
        body: strField(
          "Complete Markdown contract containing exact ## Purpose, ## Producers, ## Consumers, ## Boundaries, and ## Retention headings with nonempty sections. Add ## Records when binding an automation_ref.",
          1,
          MAX_WIKI_CONTENT_CHARS
        ),
        automation_ref: optDesc(
          Schema.NonEmptyString,
          "Optional exact automation_ref from automation_create or automation_list to bind this directory for managed wiki_publish_report outputs."
        ),
        retention_days: optDesc(
          Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 3_650 })),
          "Optional explicit frontmatter retention window in days for automation-published dated records in this folder."
        ),
        max_pages: optDesc(
          Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 10_000 })),
          "Optional explicit frontmatter maximum count of automation-published dated records to keep in this folder."
        ),
        dedup_per_day: optDesc(
          Schema.Boolean,
          "Optional explicit opt-in to recoverably compact strictly superseded same-day automation snapshots in this folder."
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
        const retentionMeta: Record<string, unknown> = {
          ...(input.retention_days === undefined ? {} : { retention_days: input.retention_days }),
          ...(input.max_pages === undefined ? {} : { max_pages: input.max_pages }),
          ...(input.dedup_per_day === undefined ? {} : { dedup_per_day: input.dedup_per_day })
        }
        const metadata = Object.keys(retentionMeta).length > 0 ? retentionMeta : undefined
        if (input.automation_ref !== undefined) {
          if (
            (await readWikiRun(runs, { ...ctx.run, signal: ctx.signal })).context.origin.kind !==
            RUN_ORIGIN.chat
          )
            throw toolRefusal(
              "Configure report destinations in the user's setup conversation",
              "Report setup requires a user Chat"
            )
          if (!directorySections(input.body).get("Records"))
            throw toolRefusal(
              "The contract needs a nonempty ## Records section",
              "Missing record conventions"
            )
          const cause = await readRunCause(runs, { ...ctx.run, signal: ctx.signal })
          const automation = await resolveAutomation(automations, input.automation_ref, ctx.signal)
          const result = await applyTool(
            effects,
            wiki.createDirectory({
              path: input.path,
              body: input.body,
              producerAutomationId: automation.task_id,
              ...(metadata === undefined ? {} : { metadata }),
              authority: GLOBAL_WIKI_LOCATION_AUTHORITY,
              commit: {
                actor: "Agent",
                origin: agentOrigin(ctx.run.sessionId, cause),
                reason: `Configure reports for ${automation.name}`
              }
            }),
            ctx.signal,
            wikiFailure
          )
          return {
            result:
              `Report destination: ${input.path}. Contract: ${result.page.path}. ` +
              `Use wiki_publish_report from ${automation.name}; include period, original source references and meaningful subject links.`,
            preview: result.changed
              ? "Report destination configured"
              : "Report destination unchanged",
            data: {
              directory: input.path,
              page: writtenPageData(result.page),
              changed: result.changed
            },
            ...(result.changed ? { host: directoryReceipt(ctx, result.page) } : {})
          }
        }
        const identity = await writeIdentity(runs, { ...ctx.run, signal: ctx.signal })
        const created = await runWiki(
          wiki.createDirectory({
            path: input.path,
            body: input.body,
            ...(metadata === undefined ? {} : { metadata }),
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
      name: "wiki_publish_report",
      summary: "Publishes a memory report.",
      discovery: { group: "wiki_admin" },
      description:
        "Publish a report in this Automation's configured Memory destination: the rolling page each run replaces, or a dated page when the directory keeps a history. " +
        "Adds stable identity, revisions, source metadata, search and change events. Identical retries are unchanged; " +
        "read an existing report before revising it. Works only in a run of the Automation bound to that directory; filenames do not grant authority.",
      parameters: Schema.toStandardSchemaV1(
        WikiReportContentSchema.mapFields((fields) => ({
          path: fields.path.annotate({
            description:
              "Exact .md path directly inside this Automation's configured report directory; follow its Records convention."
          }),
          title: fields.title.annotate({
            description: "Short human-readable title including the report date or period."
          }),
          body: fields.body.annotate({
            description:
              "Useful Markdown summary with meaningful subject wikilinks, clickable Markdown links ([Title](arden:...) or [Title](https://...)), uncertainty and coverage gaps. Never write bare arden: text, raw UUIDs, message numbers, or internal IDs in prose. Never invent activity or copy raw logs."
          }),
          period: fields.period.pipe(
            Schema.annotateEncoded({
              description:
                "Actual observation interval as ISO timestamps with explicit offsets. The server stores one UTC interval; do not include publication time or duplicate timezone conversions."
            })
          ),
          sources: fields.sources.annotate({
            description:
              "One to thirty exact original source references (URLs, arden: links, or friendly item refs from the supplied evidence). Never fabricate references or pass raw UUIDs."
          })
        }))
      ),
      metadata: wikiWriteMeta({
        display_name: "Publish Memory Report",
        approval_preview: "Publish this Automation's sourced Memory report.",
        default_approval: "ask",
        scopes: ["reports"],
        unattended_scope: "reports",
        destructive: false
      }),
      execute: async (input, ctx, effects) => {
        const {
          context: { origin }
        } = await readWikiRun(runs, { ...ctx.run, signal: ctx.signal })
        const cause = await readRunCause(runs, { ...ctx.run, signal: ctx.signal })
        if (origin.kind !== RUN_ORIGIN.automation || cause.automationId === undefined)
          throw toolRefusal(
            "Only an Automation run can publish its managed report",
            "No report producer"
          )
        const snapshot = await loadSnapshot(wiki, ctx.signal)
        assertCleanWikiSources(input.sources)
        const body = await sanitizeWikiProse({
          body: input.body,
          snapshot,
          sessions,
          spaces,
          work,
          automations,
          signal: ctx.signal
        })
        const existing = snapshot.pages.find((page) => page.resource.path === input.path)
        const result = await applyTool(
          effects,
          wiki.publishReport({
            ...input,
            body,
            producerAutomationId: cause.automationId,
            producerChainDepth: cause.wakeDepth,
            runId: ctx.run.runId,
            expectedVersion:
              existing === undefined
                ? undefined
                : ctx.run.observations.observed(existing.page.pageId)
          }),
          ctx.signal,
          wikiFailure
        )
        ctx.run.observations.observe(result.page.pageId, result.page.version)
        return {
          result: `${result.changed ? "Published" : "Unchanged"} report: ${result.page.path}`,
          preview: result.changed ? "Memory report published" : "Memory report unchanged",
          data: { page: writtenPageData(result.page), changed: result.changed },
          ...(result.changed
            ? {
                host: pageReceipt({
                  ctx,
                  page: result.page,
                  beforeVersion: existing?.resource.versionId ?? "absent"
                })
              }
            : {})
        }
      }
    })
  ] satisfies ReadonlyArray<ServerTool>
})
