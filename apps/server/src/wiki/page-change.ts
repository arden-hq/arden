import {
  PATH_SEGMENT,
  RESOURCE_STATE,
  isDotSegment,
  type CommitResult,
  type ManagedFileRepositoryShape
} from "@arden-hq/revisions/effect"
import {
  WIKI_PAGE_LIFECYCLE,
  WIKI_REPORT_FIELDS,
  type WikiArchiveResponse,
  type WikiPage
} from "@arden-hq/protocol/wiki"
import { Array as Arr, Effect, Schema, Semaphore } from "effect"
import { randomUUID } from "node:crypto"
import { posix } from "node:path"

import type { PersistedSpace, SpaceStore, SpaceStoreError } from "../persistence/spaces/store.js"
import {
  GLOBAL_WIKI_LOCATION_AUTHORITY,
  authorityOwnsBoundaryPage,
  requireWikiWritePaths,
  resolveWikiWriteBoundary,
  type WikiLocationAuthority
} from "./authority.js"
import {
  DIRECTORY_CONTRACT_HEADINGS,
  PAGE_KIND,
  RECORD_PRODUCER,
  directorySections,
  markedProducer,
  pageKind,
  recordFolders
} from "./collections.js"
import { archiveWithRedirects, commitWiki, requireCommitRules } from "./commit.js"
import {
  createPage,
  mergePage,
  movePage,
  newPage,
  publishReport as publishReportWrite,
  updatePage,
  type WikiCommitPoint,
  type WikiWrite,
  type WikiWriter
} from "./commit-write-types.js"
import { WIKI_ERROR_REASON, WikiError, mapRev, wikiError, type WikiOperation } from "./errors.js"
import type { WikiListingMethods } from "./listing.js"
import { automationOrigin, type WikiCommitIdentity } from "./origin.js"
import {
  ObservationPeriodSchema,
  canonicalWikiPath,
  decodeUtf8,
  formatActivePage,
  formatObservationPeriod,
  formatWikiPage,
  isReadme,
  normal,
  parseValidPage,
  replacementContent,
  reviseWikiPage
} from "./page.js"
import {
  directoryReadme,
  loadSnapshot,
  nameTakenBy,
  notFound,
  type PageRecord,
  type Snapshot
} from "./snapshot.js"
import { spaceOwnsPath, spaceOwnsWikiPath } from "./space-index.js"
import {
  SPACE_PAGE_ENSURED,
  ensureWikiSpacePage,
  logNoSpacePage,
  restoreWikiSpace,
  type SpaceRestore,
  type WikiSpacePageInput
} from "./space-page.js"

export interface WikiChangeWriter extends WikiCommitIdentity, WikiWriter {
  readonly operation: WikiOperation
  readonly read?: {
    readonly head: string
    readonly versions: ReadonlyArray<readonly [pageId: string, version: string]>
  }
}

export interface WikiPlan<A> {
  readonly writes: ReadonlyArray<WikiWrite>
  readonly value: A
  readonly reason?: string
}

type WikiPlanner<A, E = never> = (snapshot: Snapshot) => Effect.Effect<WikiPlan<A>, WikiError | E>

export interface WikiChanges {
  readonly change: <A, E = never>(
    writer: WikiChangeWriter,
    planner: WikiPlanner<A, E>
  ) => Effect.Effect<
    { readonly value: A; readonly commit: CommitResult | undefined },
    WikiError | E
  >
  readonly preview: <A>(
    writer: WikiChangeWriter,
    planner: WikiPlanner<A>
  ) => Effect.Effect<A, WikiError>
  readonly check: (
    writer: WikiChangeWriter,
    writes: ReadonlyArray<WikiWrite>
  ) => Effect.Effect<void, WikiError>
  readonly saved: (operation: WikiOperation, pageId: string) => Effect.Effect<WikiPage, WikiError>
}

export const writerOf = (
  operation: WikiOperation,
  input: { readonly authority: WikiWriter["authority"]; readonly commit: WikiCommitIdentity },
  head?: string,
  pages: ReadonlyArray<{ readonly pageId: string; readonly expectedVersion: string }> = []
): WikiChangeWriter => ({
  ...input.commit,
  authority: input.authority,
  operation,
  ...(head === undefined
    ? {}
    : { read: { head, versions: pages.map((p) => [p.pageId, p.expectedVersion] as const) } })
})

export const pageIn = (
  operation: WikiOperation,
  snapshot: Snapshot,
  pageId: string
): Effect.Effect<PageRecord, WikiError> => {
  const record = snapshot.wholeSet.find((c) => c.page.pageId === pageId)
  return record === undefined ? Effect.fail(notFound(operation, pageId)) : Effect.succeed(record)
}

const requireRead = Effect.fn("Wiki.requireRead")(function* (
  writer: WikiChangeWriter,
  snapshot: Snapshot
) {
  const { read } = writer
  if (read === undefined) return
  for (const [pageId, version] of read.versions) {
    const record = yield* pageIn(writer.operation, snapshot, pageId)
    if (record.resource.versionId !== version)
      return yield* wikiError(writer.operation, "conflict", "Memory page changed", { pageId })
  }
  if (snapshot.head !== read.head) {
    const only = read.versions.length === 1 ? read.versions[0]?.[0] : undefined
    return yield* wikiError(
      writer.operation,
      "conflict",
      "Memory page changed",
      only === undefined ? {} : { pageId: only }
    )
  }
})

const withCurrent = (repository: ManagedFileRepositoryShape, cause: WikiError) => {
  const { pageId } = cause
  if (cause.reason !== WIKI_ERROR_REASON.conflict || pageId === undefined)
    return Effect.succeed(cause)
  const told = { ...cause, message: cause.message }
  return Effect.gen(function* () {
    const currentHead = yield* repository.currentRevision
    const resource = yield* repository.get(pageId, { at: currentHead })
    if (resource === null) return new WikiError({ ...told, currentHead })
    const currentContent = decodeUtf8(yield* repository.readVersion(resource))
    return currentContent === undefined
      ? cause
      : new WikiError({ ...told, currentHead, currentVersion: resource.versionId, currentContent })
  }).pipe(Effect.orElseSucceed(() => cause))
}

const errorPage = (
  writer: WikiChangeWriter,
  writes: ReadonlyArray<WikiWrite>
): string | undefined => {
  const named =
    writer.read === undefined
      ? writes.map((w) => w.operation.resourceId)
      : writer.read.versions.map(([id]) => id)
  return named.length === 1 ? named[0] : undefined
}

export const makeWikiChanges = (
  point: WikiCommitPoint,
  read: WikiListingMethods["read"]
): WikiChanges => {
  const withConflictDetail = <A, E>(effect: Effect.Effect<A, WikiError | E>) =>
    effect.pipe(
      Effect.catch((cause): Effect.Effect<never, WikiError | E> =>
        cause instanceof WikiError
          ? withCurrent(point.repository, cause).pipe(Effect.flatMap(Effect.fail))
          : Effect.fail(cause)
      )
    )
  const plan = Effect.fn("Wiki.plan")(function* <A, E>(
    writer: WikiChangeWriter,
    planner: WikiPlanner<A, E>
  ) {
    const snapshot = yield* loadSnapshot(point.repository, writer.operation)
    yield* requireRead(writer, snapshot)
    return { snapshot, plan: yield* planner(snapshot) }
  })
  const check: WikiChanges["check"] = (writer, writes) =>
    mapRev(requireCommitRules(point, writer, writes), writer.operation, errorPage(writer, writes))
  return {
    change: (writer, planner) =>
      withConflictDetail(
        Effect.gen(function* () {
          const { snapshot, plan: planned } = yield* plan(writer, planner)
          const page = errorPage(writer, planned.writes)
          if (planned.writes.length === 0) {
            if (writer.read !== undefined) {
              const latest = yield* mapRev(point.repository.currentRevision, writer.operation, page)
              if (latest !== snapshot.head)
                return yield* wikiError(
                  writer.operation,
                  "conflict",
                  `Memory changed during the ${writer.operation}`,
                  page === undefined ? {} : { pageId: page }
                )
            }
            return { value: planned.value, commit: undefined }
          }
          const commit = yield* mapRev(
            commitWiki(
              point,
              {
                ...writer,
                ...(planned.reason === undefined ? {} : { reason: planned.reason }),
                expectedRevision: writer.read?.head ?? snapshot.head
              },
              planned.writes
            ),
            writer.operation,
            page
          )
          return { value: planned.value, commit }
        })
      ),
    preview: (writer, planner) =>
      withConflictDetail(
        plan(writer, planner).pipe(
          Effect.tap(({ plan: p }) => check(writer, p.writes)),
          Effect.map(({ plan: p }) => p.value)
        )
      ),
    check,
    saved: (operation, pageId) =>
      read(pageId).pipe(
        Effect.mapError((cause) => new WikiError({ ...cause, message: cause.message, operation }))
      )
  }
}

const DIRECTORY_CONTRACT_HEADING = "## Directory contract"

export const directoryContract = (value: string): string | undefined =>
  value.length > 40_000 || DIRECTORY_CONTRACT_HEADINGS.some((h) => !directorySections(value).get(h))
    ? undefined
    : `${value.trimEnd()}\n`

export const directoryTitle = (directory: string): string =>
  `${directory
    .slice(directory.lastIndexOf("/") + 1)
    .split(/[-_]/)
    .filter((p) => p.length > 0)
    .map((p) => `${p[0]?.toUpperCase() ?? ""}${p.slice(1)}`)
    .join(" ")} README`

const directoryPath = (value: string): string | undefined =>
  value.length === 0 ||
  value.length > 4_096 ||
  value.startsWith("/") ||
  value.endsWith("/") ||
  value.includes("\\") ||
  value.includes("\u0000") ||
  value.split("/").some((p) => p.length === 0 || isDotSegment(p))
    ? undefined
    : value

const hasDirectoryContract = (body: string, contract: string): boolean => {
  const n = body.trimEnd()
  const req = contract.trimEnd()
  return n === req || n.endsWith(`${DIRECTORY_CONTRACT_HEADING}\n\n${req}`)
}

export const WikiReportContentSchema = Schema.Struct({
  path: Schema.NonEmptyString.check(Schema.isMaxLength(4_096)),
  title: Schema.NonEmptyString.check(Schema.isMaxLength(4_096)),
  body: Schema.NonEmptyString.check(Schema.isMaxLength(40_000)),
  period: ObservationPeriodSchema,
  sources: Schema.Array(Schema.NonEmptyString.check(Schema.isMaxLength(2_000))).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(30)
  )
})

interface WikiWriteAuth {
  readonly authority: WikiLocationAuthority
  readonly commit: WikiCommitIdentity
}

type WikiArchiveInput = WikiWriteAuth & {
  readonly pageId: string
  readonly expectedVersion: string
  readonly expectedHead: string
}

interface WikiCreatePageEntry {
  readonly path: string
  readonly title: string
  readonly body: string
  readonly summary?: string
  readonly aliases?: ReadonlyArray<string>
}

export interface WikiMutationMethods {
  readonly create: (
    input: WikiWriteAuth &
      WikiCreatePageEntry & {
        readonly autoCreateDirectories?: boolean
      }
  ) => Effect.Effect<WikiPage, WikiError>
  readonly createMany: (
    input: WikiWriteAuth & {
      readonly pages: Arr.NonEmptyReadonlyArray<WikiCreatePageEntry>
      readonly autoCreateDirectories?: boolean
    }
  ) => Effect.Effect<Arr.NonEmptyArray<WikiPage>, WikiError>
  readonly createDirectory: (
    input: WikiWriteAuth & {
      readonly path: string
      readonly body: string
      readonly producerAutomationId?: string
      readonly metadata?: Readonly<Record<string, unknown>>
    }
  ) => Effect.Effect<
    { readonly page: WikiPage; readonly changed: boolean; readonly adopted: boolean },
    WikiError
  >
  readonly ensureSpacePage: (
    input: WikiSpacePageInput
  ) => Effect.Effect<
    { readonly space: PersistedSpace; readonly created: WikiPage | undefined } | undefined,
    WikiError
  >
  readonly ensureSpacePages: () => Effect.Effect<
    {
      readonly active: number
      readonly kept: number
      readonly rebound: number
      readonly made: number
      readonly failed: number
    },
    WikiError
  >
  readonly restoreSpace: (
    spaceId: string
  ) => Effect.Effect<SpaceRestore | null, WikiError | SpaceStoreError>
  readonly publishReport: (
    input: Schema.Schema.Type<typeof WikiReportContentSchema> & {
      readonly producerAutomationId: string
      readonly runId: string
      readonly producerChainDepth?: number
      readonly expectedVersion: string | undefined
    }
  ) => Effect.Effect<{ readonly page: WikiPage; readonly changed: boolean }, WikiError>
  readonly update: (
    input: WikiWriteAuth & {
      readonly edits: Arr.NonEmptyReadonlyArray<{
        readonly pageId: string
        readonly content: string
        readonly expectedVersion: string
      }>
      readonly expectedHead: string
    }
  ) => Effect.Effect<Arr.NonEmptyArray<WikiPage>, WikiError>
  readonly archive: (input: WikiArchiveInput) => Effect.Effect<WikiArchiveResponse, WikiError>
  readonly mergeInto: (
    input: WikiArchiveInput & { readonly targetPageId: string }
  ) => Effect.Effect<WikiPage, WikiError>
}

export const makeWikiMutationMethods = (
  changes: WikiChanges,
  spaces: SpaceStore["Service"]
): WikiMutationMethods => {
  const err = (
    reason: WikiError["reason"],
    msg: string,
    extra?: { readonly pageId?: string; readonly cause?: unknown }
  ) => wikiError("create", reason, msg, extra)

  const autoDirectoryBody = (directory: string): string => {
    const label = directory
      .slice(directory.lastIndexOf("/") + 1)
      .split(/[-_]/)
      .filter((part) => part.length > 0)
      .map((part) => `${part[0]?.toUpperCase() ?? ""}${part.slice(1)}`)
      .join(" ")
    return [
      `# ${label}`,
      "",
      "## Purpose",
      "",
      `Dedicated per-topic Memory notes under ${directory}/.`,
      "",
      "## Producers",
      "",
      "Users and agents maintaining Memory.",
      "",
      "## Consumers",
      "",
      "Future chats and Spaces reading relevant Memory notes.",
      "",
      "## Boundaries",
      "",
      "Keep one focused page per distinct subject; link related pages instead of duplicating facts.",
      "",
      "## Retention",
      "",
      "Keep current state updated in place; merge duplicates and archive obsolete pages.",
      ""
    ].join("\n")
  }

  const autoDirectoryAllowed = (directory: string): boolean => {
    const low = directory.toLowerCase()
    return (
      low !== "sources" &&
      !low.startsWith("sources/") &&
      low !== "imported" &&
      !low.startsWith("imported/")
    )
  }

  const ancestorDirectories = (path: string): ReadonlyArray<string> => {
    const dir = posix.dirname(path)
    if (dir === "." || dir === "") return []
    const parts = dir.split("/").filter((part) => part.length > 0)
    return parts.map((_, index) => parts.slice(0, index + 1).join("/"))
  }

  const pageMetadata = (entry: WikiCreatePageEntry): WikiPage["metadata"] => {
    const trimmed = entry.summary?.trim()
    return trimmed ? { summary: trimmed } : {}
  }

  const createMany: WikiMutationMethods["createMany"] = Effect.fn("Wiki.createMany")(
    function* (input) {
      const planned = yield* Effect.forEach(input.pages, (entry) => {
        const pageId = randomUUID()
        const content = formatActivePage({
          pageId,
          title: entry.title,
          body: entry.body,
          ...(entry.aliases === undefined ? {} : { aliases: entry.aliases }),
          metadata: pageMetadata(entry)
        })
        return parseValidPage("create", content, pageId).pipe(
          Effect.as({ pageId, path: entry.path, content })
        )
      })
      if (new Set(planned.map((entry) => normal(entry.path))).size !== planned.length)
        return yield* err("invalid", "A batch create names one page path twice")
      yield* changes.change(
        writerOf("create", input),
        Effect.fn("Wiki.planCreateMany")(function* (snapshot) {
          const writes: Array<WikiWrite> = []
          if (input.autoCreateDirectories === true) {
            const boundary = yield* resolveWikiWriteBoundary(
              spaces,
              input.authority,
              snapshot,
              "create"
            )
            const folders = recordFolders(snapshot.wholeSet)
            const createdDirs = new Set<string>()
            for (const entry of planned) {
              for (const dir of ancestorDirectories(entry.path)) {
                const key = dir.toLowerCase()
                if (createdDirs.has(key)) continue
                if (directoryReadme(snapshot.wholeSet, dir) !== undefined) continue
                if (!autoDirectoryAllowed(dir)) continue
                const readmePath = `${dir}/README.md`
                if (pageKind(folders, readmePath).kind !== PAGE_KIND.knowledge) continue
                const sameNamePage = `${dir}.md`.toLowerCase()
                if (
                  snapshot.wholeSet.some(
                    (record) =>
                      record.resource.state === RESOURCE_STATE.active &&
                      record.page.lifecycle === WIKI_PAGE_LIFECYCLE.active &&
                      record.resource.path.toLowerCase() === sameNamePage
                  ) ||
                  planned.some((other) => other.path.toLowerCase() === sameNamePage)
                )
                  return yield* err(
                    "conflict",
                    `Cannot auto-create folder ${dir}/ because ${dir}.md already exists; use wiki_create_directory to open it as a folder.`
                  )
                if (boundary !== undefined && !spaceOwnsPath(boundary.pagePath, readmePath))
                  continue
                if (boundary === undefined) {
                  const owned = yield* spaceOwnsWikiPath(spaces, readmePath).pipe(
                    Effect.mapError((cause) =>
                      err("storage", "Could not validate Space Memory ownership", { cause })
                    )
                  )
                  if (owned) continue
                }
                const readmeId = randomUUID()
                const readmeContent = formatActivePage({
                  pageId: readmeId,
                  title: directoryTitle(dir),
                  body: autoDirectoryBody(dir)
                })
                writes.push(createPage(readmeId, readmePath, readmeContent))
                createdDirs.add(key)
              }
            }
          }
          for (const entry of planned) writes.push(newPage(entry.pageId, entry.path, entry.content))
          return { writes, value: undefined }
        })
      )
      const saved = yield* Effect.forEach(planned, (entry) => changes.saved("create", entry.pageId))
      if (!Arr.isArrayNonEmpty(saved)) return yield* err("storage", "No Memory pages were created")
      return saved
    }
  )

  const create: WikiMutationMethods["create"] = Effect.fn("Wiki.create")(function* (input) {
    const [created] = yield* createMany({
      authority: input.authority,
      commit: input.commit,
      pages: [input],
      ...(input.autoCreateDirectories === undefined
        ? {}
        : { autoCreateDirectories: input.autoCreateDirectories })
    })
    return created
  })

  const createDirectory: WikiMutationMethods["createDirectory"] = Effect.fn("Wiki.createDirectory")(
    function* (input) {
      const { producerAutomationId } = input
      const directory = directoryPath(input.path)
      if (directory === undefined)
        return yield* err(
          "invalid",
          "Memory folders must use a relative POSIX path without a trailing slash"
        )
      const contract = directoryContract(input.body)
      if (contract === undefined)
        return yield* err(
          "invalid",
          `Memory folder contracts require exact headings: ${DIRECTORY_CONTRACT_HEADINGS.map((h) => `## ${h}`).join(", ")}`
        )
      const readmePath = `${directory}/README.md`
      const { value: created } = yield* changes.change(
        writerOf("create", input),
        Effect.fn("Wiki.planDirectory")(function* (snapshot) {
          const boundary = yield* resolveWikiWriteBoundary(
            spaces,
            input.authority,
            snapshot,
            "create"
          )
          if (boundary === undefined) {
            const owned = yield* spaceOwnsWikiPath(spaces, readmePath).pipe(
              Effect.mapError((cause) =>
                err("storage", "Could not validate Space Memory ownership", { cause })
              )
            )
            if (owned)
              return yield* err(
                "blocked",
                "Only the owning Space run may create or adopt folders inside a Space Memory boundary"
              )
          }
          yield* requireWikiWritePaths(boundary, "create", [readmePath])
          const placed = pageKind(recordFolders(snapshot.wholeSet), readmePath)
          if (
            placed.kind === PAGE_KIND.record &&
            placed.folder.producer.kind === RECORD_PRODUCER.automation
          )
            return yield* err("blocked", "Report destinations cannot contain nested folders")
          const parent = posix.dirname(directory)
          if (
            parent !== PATH_SEGMENT.current &&
            directoryReadme(snapshot.wholeSet, parent) === undefined
          )
            return yield* err("blocked", `Parent Memory folder does not exist: ${parent}`)
          const current = snapshot.wholeSet.find(
            (r) => r.resource.path.toLowerCase() === readmePath.toLowerCase()
          )
          if (current !== undefined) {
            if (
              current.page.lifecycle !== WIKI_PAGE_LIFECYCLE.active ||
              !hasDirectoryContract(current.page.body, contract)
            )
              return yield* err(
                "conflict",
                `Memory folder already exists with a different contract: ${directory}`,
                { pageId: current.page.pageId }
              )
            const boundProducer = markedProducer(current.page)
            if (producerAutomationId !== undefined && boundProducer !== producerAutomationId) {
              const occupied = snapshot.wholeSet.some(
                (r) =>
                  r.resource.path.toLowerCase().startsWith(`${directory.toLowerCase()}/`) &&
                  r.page.pageId !== current.page.pageId
              )
              if (boundProducer !== undefined || occupied)
                return yield* err(
                  "blocked",
                  "Only an empty, unowned folder can become a report destination"
                )
              return {
                writes: [
                  updatePage(
                    current.resource,
                    formatWikiPage({
                      ...current.page,
                      metadata: {
                        ...current.page.metadata,
                        [WIKI_REPORT_FIELDS.automationId]: producerAutomationId
                      }
                    })
                  )
                ],
                reason: "Bind report destination",
                value: { pageId: current.page.pageId, changed: true, adopted: false }
              }
            }
            return {
              writes: [],
              value: {
                pageId: current.page.pageId,
                changed: false,
                adopted: current.page.body.trimEnd() !== contract.trimEnd()
              }
            }
          }
          const occupant = snapshot.wholeSet.find(
            (r) =>
              r.resource.path.toLowerCase() === `${directory}.md`.toLowerCase() &&
              r.page.lifecycle === WIKI_PAGE_LIFECYCLE.active
          )
          if (occupant !== undefined && producerAutomationId !== undefined)
            return yield* err(
              "blocked",
              "An existing subject page cannot become a report destination"
            )
          if (occupant !== undefined)
            yield* requireWikiWritePaths(boundary, "create", [occupant.resource.path])
          const ownsLeafBoundary =
            occupant !== undefined &&
            authorityOwnsBoundaryPage(boundary, occupant.page.pageId, occupant.resource.path)
          const nameOwner = nameTakenBy(snapshot, readmePath, occupant?.page.pageId)
          if (nameOwner !== undefined)
            return yield* err(
              "conflict",
              `Memory folder name already belongs to another page: ${directory}`,
              { pageId: nameOwner.page.pageId }
            )
          if (occupant !== undefined && !ownsLeafBoundary) {
            const content = yield* reviseWikiPage(occupant.page, {
              body: `${occupant.page.body.trimEnd()}\n\n${DIRECTORY_CONTRACT_HEADING}\n\n${contract}`
            }).pipe(
              Effect.mapError((cause) =>
                err("invalid", cause.message, { pageId: occupant.page.pageId, cause })
              )
            )
            return {
              writes: [movePage(occupant.resource, readmePath, content)],
              value: { pageId: occupant.page.pageId, changed: true, adopted: true }
            }
          }
          const pageId = randomUUID()
          const content = formatActivePage({
            pageId,
            title: directoryTitle(directory),
            metadata: {
              ...input.metadata,
              ...(producerAutomationId === undefined
                ? {}
                : { [WIKI_REPORT_FIELDS.automationId]: producerAutomationId })
            },
            body: contract
          })
          yield* parseValidPage("create", content, pageId)
          return {
            writes: [createPage(pageId, readmePath, content)],
            value: { pageId, changed: true, adopted: false }
          }
        })
      )
      return {
        page: yield* changes.saved("create", created.pageId),
        changed: created.changed,
        adopted: created.adopted
      }
    }
  )

  const spacePages = Semaphore.makeUnsafe(1)
  const ensureOne = (input: WikiSpacePageInput) =>
    ensureWikiSpacePage(changes, spaces, input).pipe(spacePages.withPermits(1))

  const ensureSpacePage = Effect.fn("Wiki.ensureSpacePage")(function* (input: WikiSpacePageInput) {
    const ensured = yield* ensureOne(input)
    if (ensured === undefined) return undefined
    const created =
      ensured.kind !== SPACE_PAGE_ENSURED.created
        ? undefined
        : yield* changes.saved("create", ensured.created.pageId)
    return { space: ensured.space, created }
  })

  const ensureSpacePages = Effect.fn("Wiki.ensureSpacePages")(function* () {
    const active = yield* spaces
      .list()
      .pipe(Effect.mapError((cause) => err("storage", "Could not list the Spaces", { cause })))
    const counts = { active: active.length, kept: 0, rebound: 0, made: 0, failed: 0 }
    for (const space of active) {
      const ensured = yield* ensureOne({ spaceId: space.space_id }).pipe(
        Effect.catch((error) => logNoSpacePage(space.space_id, error).pipe(Effect.as(null)))
      )
      if (ensured === null) counts.failed += 1
      else if (ensured === undefined) counts.active -= 1
      else if (ensured.kind === SPACE_PAGE_ENSURED.created) counts.made += 1
      else counts[ensured.kind] += 1
    }
    return counts
  })

  const publishReport: WikiMutationMethods["publishReport"] = Effect.fn(
    "Wiki.publishReportAndNotify"
  )(function* (input) {
    const decoded = yield* Schema.decodeUnknownEffect(WikiReportContentSchema)(input).pipe(
      Effect.mapError((cause) => err("invalid", "Invalid report content", { cause }))
    )
    const content = {
      ...decoded,
      period: formatObservationPeriod(decoded.period),
      sources: decoded.sources.map((s) =>
        /^https?:\/\//iu.test(s.trim()) ? s.replace(/\s+/gu, "") : s
      )
    }
    const directory = posix.dirname(content.path)
    if (
      canonicalWikiPath(content.path) === undefined ||
      !content.path.endsWith(".md") ||
      directory === PATH_SEGMENT.current ||
      isReadme(content.path)
    )
      return yield* err("invalid", "Publish one .md report inside a configured destination")
    const { value: result } = yield* changes.change(
      {
        operation: "create",
        actor: `Automation ${input.producerAutomationId}`,
        origin: automationOrigin(input.producerAutomationId, input.producerChainDepth),
        authority: GLOBAL_WIKI_LOCATION_AUTHORITY,
        reason: `Publish report ${content.path}`
      },
      Effect.fn("Wiki.planReport")(function* (snapshot) {
        const destination = recordFolders(snapshot.pages).get(normal(directory))?.producer
        if (
          destination?.kind !== RECORD_PRODUCER.automation ||
          destination.automationId !== input.producerAutomationId
        )
          return yield* err("blocked", "This Automation does not own the report destination")
        const spaceOwned = yield* spaceOwnsWikiPath(spaces, content.path).pipe(
          Effect.mapError((cause) => err("storage", "Could not check Space ownership", { cause }))
        )
        if (spaceOwned) return yield* err("blocked", "Reports cannot claim a Space-owned path")
        const current = nameTakenBy(snapshot, content.path)
        if (
          current !== undefined &&
          (current.resource.path !== content.path ||
            current.page.lifecycle !== WIKI_PAGE_LIFECYCLE.active ||
            markedProducer(current.page) !== input.producerAutomationId)
        )
          return yield* err("blocked", "The report path belongs to another record")
        if (
          current !== undefined &&
          current.page.title === content.title &&
          current.page.body === content.body &&
          current.page.metadata[WIKI_REPORT_FIELDS.period] === content.period &&
          JSON.stringify(current.page.metadata[WIKI_REPORT_FIELDS.sources]) ===
            JSON.stringify(content.sources)
        )
          return { writes: [], value: { pageId: current.page.pageId, changed: false } }
        if (current !== undefined && current.resource.versionId !== input.expectedVersion)
          return yield* wikiError(
            "update",
            "conflict",
            "Read the current report before replacing it"
          )
        const pageId = current?.page.pageId ?? randomUUID()
        const formatted = formatActivePage({
          pageId,
          title: content.title,
          aliases: current?.page.aliases ?? [],
          metadata: {
            ...current?.page.metadata,
            [WIKI_REPORT_FIELDS.automationId]: input.producerAutomationId,
            [WIKI_REPORT_FIELDS.runId]: input.runId,
            [WIKI_REPORT_FIELDS.period]: content.period,
            [WIKI_REPORT_FIELDS.sources]: [...content.sources]
          },
          body: content.body
        })
        yield* parseValidPage("create", formatted, pageId)
        return {
          writes: [
            publishReportWrite(
              current?.resource ?? { resourceId: pageId, path: content.path },
              formatted
            )
          ],
          value: { pageId, changed: true }
        }
      })
    )
    return { page: yield* changes.saved("create", result.pageId), changed: result.changed }
  })

  return {
    create,
    createMany,
    createDirectory,
    ensureSpacePage,
    ensureSpacePages,
    restoreSpace: (spaceId) =>
      restoreWikiSpace(changes, spaces, spaceId).pipe(spacePages.withPermits(1)),
    publishReport,
    update: (input) =>
      new Set(input.edits.map((e) => e.pageId)).size !== input.edits.length
        ? wikiError("update", "invalid", "An update names a page twice")
        : changes
            .change(writerOf("update", input, input.expectedHead, input.edits), (snapshot) =>
              Effect.forEach(input.edits, (edit) =>
                replacementContent("update", edit.pageId, edit.content).pipe(
                  Effect.map((content) =>
                    content ===
                    snapshot.wholeSet.find((r) => r.page.pageId === edit.pageId)?.page.content
                      ? []
                      : [
                          updatePage(
                            { resourceId: edit.pageId, versionId: edit.expectedVersion },
                            content
                          )
                        ]
                  )
                )
              ).pipe(Effect.map((writes) => ({ writes: writes.flat(), value: undefined })))
            )
            .pipe(
              Effect.andThen(
                Effect.forEach(input.edits, (edit) => changes.saved("update", edit.pageId), {
                  concurrency: 8
                })
              )
            ),
    archive: (input) =>
      changes
        .change(writerOf("archive", input, input.expectedHead, [input]), (snapshot) =>
          pageIn("archive", snapshot, input.pageId).pipe(
            Effect.map((current) => ({
              writes: archiveWithRedirects(snapshot.wholeSet, [current.resource]),
              value: undefined
            }))
          )
        )
        .pipe(
          Effect.flatMap(({ commit }) => {
            const archived = commit?.commit.changes.find(
              (c) => c.after?.resourceId === input.pageId
            )?.after
            return commit === undefined || archived?.state !== RESOURCE_STATE.archived
              ? wikiError("archive", "corrupt", "Archive commit did not contain the page", {
                  pageId: input.pageId
                })
              : Effect.succeed({
                  pageId: input.pageId,
                  path: archived.path,
                  resourceState: "archived" as const,
                  version: archived.versionId,
                  repositoryHead: commit.commit.commitId
                })
          })
        ),
    mergeInto: (input) =>
      changes
        .change(
          writerOf("merge", input, input.expectedHead, [input]),
          Effect.fn("Wiki.planMerge")(function* (snapshot) {
            const current = yield* pageIn("merge", snapshot, input.pageId)
            const target = snapshot.wholeSet.find(
              (r) =>
                r.page.pageId === input.targetPageId &&
                r.page.lifecycle === WIKI_PAGE_LIFECYCLE.active
            )
            if (target === undefined || target.page.pageId === input.pageId)
              return yield* wikiError(
                "merge",
                "invalid",
                "A page merges only into another active Memory page",
                {
                  pageId: input.pageId
                }
              )
            return {
              writes: [
                mergePage(current.resource, {
                  pageId: current.page.pageId,
                  title: current.page.title,
                  redirectTo: target.page.pageId
                })
              ],
              value: target.page.pageId
            }
          })
        )
        .pipe(Effect.flatMap(({ value }) => changes.saved("merge", value)))
  }
}
