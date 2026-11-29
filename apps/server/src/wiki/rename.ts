import { PATH_SEGMENT, type ManagedFileRepositoryShape } from "@arden-hq/revisions/effect"
import { WIKI_PAGE_LIFECYCLE, type WikiRenamePlan } from "@arden-hq/protocol/wiki"
import { Effect } from "effect"
import { posix } from "node:path"

import type { WikiLocationAuthority } from "./authority.js"
import { createPage, movePage, updatePage } from "./commit-write-types.js"
import { mapRev, wikiError, type WikiError } from "./errors.js"
import { ownerInApp, type WikiCommitIdentity } from "./origin.js"
import { pageIn, writerOf, type WikiChanges, type WikiPlan } from "./page-change.js"
import {
  formatRedirectPage,
  isReadme,
  namesTakenAt,
  pageWikiLinks,
  parseValidPage,
  reviseWikiPage,
  rewriteWikiLinkTargets,
  takesName
} from "./page.js"
import {
  nameTakenBy,
  pageNameIndex,
  resolveWikiLinkTarget,
  type PageRecord,
  type Snapshot
} from "./snapshot.js"

export const OWNER_RENAME: WikiCommitIdentity = ownerInApp("rename wiki page", "desktop.rename")

interface WikiRenameInput {
  readonly pageId: string
  readonly newPath: string
  readonly newTitle: string
  readonly expectedVersion: string
  readonly expectedHead: string
  readonly authority: WikiLocationAuthority
  readonly commit: WikiCommitIdentity
}

export interface WikiRenameMethods {
  readonly planRename: (input: WikiRenameInput) => Effect.Effect<WikiRenamePlan, WikiError>
  readonly rename: (input: WikiRenameInput) => Effect.Effect<WikiRenamePlan, WikiError>
}

const linkTarget = (path: string, keepExtension: boolean): string => {
  if (keepExtension) return path
  if (isReadme(path)) {
    const dir = posix.dirname(path)
    return dir === PATH_SEGMENT.current ? posix.basename(path, ".md") : dir
  }
  return path.endsWith(".md") ? path.slice(0, -3) : path
}

const renamePlan = Effect.fn("WikiRename.plan")(function* (
  repository: ManagedFileRepositoryShape,
  snapshot: Snapshot,
  input: WikiRenameInput
): Effect.fn.Return<WikiPlan<WikiRenamePlan>, WikiError> {
  const source = yield* pageIn("rename", snapshot, input.pageId)
  const { pageId } = source.page
  const err = (reason: WikiError["reason"], msg: string) =>
    wikiError("rename", reason, msg, { pageId })
  if (source.page.lifecycle !== WIKI_PAGE_LIFECYCLE.active)
    return yield* err("invalid", "Only active Memory pages can be renamed")
  if (input.newPath.toLowerCase() === source.resource.path.toLowerCase())
    return yield* err("invalid", "A Memory rename requires a different path")
  if (takesName(namesTakenAt([input.newPath]), source.resource.path))
    return yield* err(
      "blocked",
      "The new Memory path conflicts with the redirect kept at the old path"
    )
  if (nameTakenBy(snapshot, input.newPath, pageId) !== undefined)
    return yield* err("blocked", "Another Memory page already owns the new path or link name")
  if (isReadme(source.resource.path)) {
    const prefix = `${posix.dirname(source.resource.path)}/`
    if (
      snapshot.wholeSet.some(
        (r) =>
          r.page.pageId !== pageId &&
          r.page.lifecycle === WIKI_PAGE_LIFECYCLE.active &&
          r.resource.path.startsWith(prefix)
      )
    )
      return yield* err("blocked", "Move child pages before renaming this folder page")
  }
  const pages = snapshot.wholeSet
  const byId = new Map(pages.map((r) => [r.page.pageId, r] as const))
  const names = pageNameIndex(pages)
  const rewrites: Array<{ record: PageRecord; content: string }> = []
  let movedBody = source.page.body
  let linkCount = 0
  let pageCount = 0

  for (const record of pages) {
    if (record.page.lifecycle !== WIKI_PAGE_LIFECYCLE.active) continue
    const replacements = new Map()
    for (const token of pageWikiLinks(record)) {
      if (
        token.page !== null &&
        resolveWikiLinkTarget(byId, names, record.page.pageId, token) === pageId
      )
        replacements.set(token, linkTarget(input.newPath, token.page.toLowerCase().endsWith(".md")))
    }
    if (replacements.size === 0) continue
    const body = yield* Effect.try({
      try: () => rewriteWikiLinkTargets(record.page.body, replacements),
      catch: (cause) =>
        wikiError("rename", "invalid", "Could not rewrite Memory links", {
          pageId: record.page.pageId,
          cause
        })
    })
    linkCount += replacements.size
    pageCount += 1
    if (record.page.pageId === pageId) movedBody = body
    else
      rewrites.push({
        record,
        content: yield* reviseWikiPage(record.page, { body }).pipe(
          Effect.mapError((cause) =>
            wikiError("rename", "invalid", "Could not preserve Memory page content", {
              pageId: record.page.pageId,
              cause
            })
          )
        )
      })
  }

  const redirectId = `wiki-redirect:${source.resource.versionId}`
  const resources = yield* mapRev(
    repository.listResources({ at: snapshot.head, includeArchived: true }),
    "rename",
    pageId
  )
  if (resources.some((r) => r.resourceId.toLowerCase() === redirectId.toLowerCase()))
    return yield* err("blocked", "A redirect already owns the previous Memory path")

  const movedContent = yield* reviseWikiPage(source.page, {
    title: input.newTitle,
    body: movedBody
  }).pipe(
    Effect.mapError((cause) =>
      wikiError("rename", "invalid", "Could not preserve the renamed Memory page", {
        pageId,
        cause
      })
    )
  )
  const redirectContent = formatRedirectPage({
    pageId: redirectId,
    title: source.page.title,
    redirectTo: pageId
  })
  yield* Effect.forEach(
    [
      [pageId, movedContent],
      [redirectId, redirectContent],
      ...rewrites.map(({ record, content }) => [record.page.pageId, content] as const)
    ] as const,
    ([id, content]) =>
      parseValidPage("rename", content, id, "The Memory rename would create an invalid page"),
    { discard: true }
  )
  return {
    writes: [
      movePage(source.resource, input.newPath, movedContent),
      createPage(redirectId, source.resource.path, redirectContent),
      ...rewrites.map(({ record, content }) => updatePage(record.resource, content))
    ],
    value: {
      oldPath: source.resource.path,
      newPath: input.newPath,
      oldTitle: source.page.title,
      newTitle: input.newTitle,
      linkCount,
      pageCount
    }
  }
})

export const makeWikiRenameMethods = (
  repository: ManagedFileRepositoryShape,
  changes: WikiChanges
): WikiRenameMethods => {
  const writer = (i: WikiRenameInput) => writerOf("rename", i, i.expectedHead, [i])
  const plan = (i: WikiRenameInput) => (s: Snapshot) => renamePlan(repository, s, i)
  return {
    planRename: (i) => changes.preview(writer(i), plan(i)),
    rename: (i) => changes.change(writer(i), plan(i)).pipe(Effect.map(({ value }) => value))
  }
}
